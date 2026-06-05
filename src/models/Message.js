const mongoose = require('mongoose');

const AttachmentSchema = new mongoose.Schema(
  {
    url:      { type: String, required: true, maxlength: 2048 },
    key:      { type: String, maxlength: 512  },  // storage key for future deletion
    name:     { type: String, maxlength: 255  },  // original filename
    size:     { type: Number },                    // bytes
    mimeType: { type: String, maxlength: 127  },
  },
  { _id: false }
);

const ReadReceiptSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    readAt: { type: Date,   default: Date.now },
  },
  { _id: false }
);

const ReactionSchema = new mongoose.Schema(
  {
    emoji:     { type: String, required: true, maxlength: 20 },
    userId:    { type: String, required: true },
    reactedAt: { type: Date,   default: Date.now },
  },
  { _id: false }
);

const EditHistorySchema = new mongoose.Schema(
  {
    text:     { type: String, required: true },
    editedAt: { type: Date,   default: Date.now },
  },
  { _id: false }
);

const ForwardedFromSchema = new mongoose.Schema(
  {
    messageId:      { type: mongoose.Schema.Types.ObjectId, required: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, required: true },
    senderId:       { type: String, required: true },
  },
  { _id: false }
);

const LinkPreviewSchema = new mongoose.Schema(
  {
    url:         { type: String, required: true, maxlength: 2048 },
    title:       { type: String, maxlength: 500  },
    description: { type: String, maxlength: 1000 },
    imageUrl:    { type: String, maxlength: 2048 },
  },
  { _id: false }
);

// Snapshot of the message being replied to — captured at send time so the
// preview remains accurate even if the original is later edited or deleted.
const ReplyToSchema = new mongoose.Schema(
  {
    messageId: { type: mongoose.Schema.Types.ObjectId, required: true },
    senderId:  { type: String, required: true },
    text:      { type: String, default: '', maxlength: 200 },
  },
  { _id: false }
);

/**
 * Message
 * A single text message within a tenant's conversation.
 *
 * tenantId is stored on every message for defence-in-depth:
 * even if a conversationId were somehow guessed, the tenantId
 * check ensures cross-tenant data access is impossible.
 */
const MessageSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: true,
      index: true,
    },

    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
    },

    senderId: {
      type: String,
      required: true,
    },

    text: {
      type: String,
      required: false,
      default: '',
      maxlength: 5000,
      trim: true,
    },

    attachments: {
      type: [AttachmentSchema],
      default: [],
    },

    readBy: {
      type: [ReadReceiptSchema],
      default: [],
    },

    deleted: {
      type: Boolean,
      default: false,
    },

    // Ordered list of previous text values, oldest first.
    // Populated by applyEdit() before each overwrite.
    edits: {
      type: [EditHistorySchema],
      default: [],
    },

    // One entry per (userId, emoji) pair — enforced by toggleReaction().
    reactions: {
      type: [ReactionSchema],
      default: [],
    },

    replyTo: {
      type: ReplyToSchema,
      default: undefined,
    },

    mentions: {
      type: [String],
      default: [],
    },

    forwardedFrom: {
      type: ForwardedFromSchema,
      default: undefined,
    },

    linkPreviews: {
      type: [LinkPreviewSchema],
      default: [],
    },
  },
  { timestamps: true }
);

// Paginated message history within a tenant's conversation
MessageSchema.index({ tenantId: 1, conversationId: 1, createdAt: -1 });

// ─── Instance Methods ─────────────────────────────────────────────────────────

MessageSchema.methods.applyEdit = async function (newText) {
  this.edits.push({ text: this.text, editedAt: new Date() });
  this.text = newText;
  return this.save();
};

// Toggle a reaction: adds if (userId, emoji) not present, removes if it is.
// Returns 'add' or 'remove'.
MessageSchema.methods.toggleReaction = async function (userId, emoji) {
  const uid = String(userId);
  const idx = this.reactions.findIndex((r) => r.userId === uid && r.emoji === emoji);
  let action;
  if (idx >= 0) {
    this.reactions.splice(idx, 1);
    action = 'remove';
  } else {
    this.reactions.push({ emoji, userId: uid, reactedAt: new Date() });
    action = 'add';
  }
  await this.save();
  return action;
};

MessageSchema.methods.markRead = async function (userId) {
  const uid = String(userId);
  if (this.readBy.some((r) => r.userId === uid)) return this;
  this.readBy.push({ userId: uid, readAt: new Date() });
  return this.save();
};

// ─── Static Methods ───────────────────────────────────────────────────────────

/**
 * getPaginated
 * Cursor-based paginated message history for a conversation.
 * Always scoped to a specific tenant.
 */
MessageSchema.statics.getPaginated = async function (tenantId, conversationId, opts = {}) {
  const limit  = Math.min(parseInt(opts.limit, 10) || 30, 100);
  const filter = { tenantId, conversationId, deleted: false };

  if (opts.before) {
    filter.createdAt = { $lt: new Date(opts.before) };
  }

  const messages = await this.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  messages.reverse(); // chronological order for rendering

  const nextCursor =
    messages.length === limit
      ? messages[0].createdAt.toISOString()
      : null;

  return { messages, nextCursor };
};

/**
 * markConversationRead
 * Bulk-marks all unread messages in a conversation as read by a user.
 * Scoped to tenant for complete isolation.
 */
MessageSchema.statics.markConversationRead = async function (tenantId, conversationId, userId) {
  const uid = String(userId);

  const unread = await this.find({
    tenantId,
    conversationId,
    senderId:        { $ne: uid },
    'readBy.userId': { $ne: uid },
    deleted: false,
  });

  if (!unread.length) return [];

  const now = new Date();
  const ids = unread.map((m) => m._id);

  await this.updateMany(
    { _id: { $in: ids } },
    { $push: { readBy: { userId: uid, readAt: now } } }
  );

  return ids.map(String);
};

module.exports = mongoose.model('Message', MessageSchema);
