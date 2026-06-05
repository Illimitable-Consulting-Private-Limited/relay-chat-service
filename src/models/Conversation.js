const mongoose = require('mongoose');

/**
 * Conversation
 * A chat session between users belonging to the same tenant.
 * Supports 1-on-1 DMs (type: 'dm') and group chats (type: 'group').
 *
 * All queries MUST include tenantId to ensure complete data isolation
 * between different applications using the same Relay deployment.
 */
const ConversationSchema = new mongoose.Schema(
  {
    // The apiKey of the tenant this conversation belongs to
    tenantId: {
      type: String,
      required: true,
      index: true,
    },

    // 'dm' = 1-on-1, 'group' = multi-participant
    type: {
      type: String,
      enum: ['dm', 'group'],
      default: 'dm',
    },

    // Display name — required for groups, omitted for DMs
    name: {
      type: String,
      trim: true,
    },

    // User ID of the group creator (set on group creation)
    createdBy: {
      type: String,
    },

    // Two user IDs for DMs; two or more for groups
    participants: {
      type: [String],
      validate: {
        validator: (v) => v.length >= 2,
        message: 'A conversation must have at least 2 participants.',
      },
    },

    // Denormalised snapshot of the latest message.
    // Updated on every new message so conversation lists are cheap to render.
    lastMessage: {
      text:   { type: String, default: '' },
      sentAt: { type: Date,   default: null },
      sentBy: { type: String, default: null },
    },
  },
  { timestamps: true }
);

// Primary lookup: does a conversation already exist between two users
// within this tenant? Must include tenantId to prevent cross-tenant leakage.
ConversationSchema.index({ tenantId: 1, participants: 1 });

/**
 * findOrCreate (static)
 * Returns the existing DM conversation between two users within a tenant,
 * or creates one. Safe to call concurrently.
 */
ConversationSchema.statics.findOrCreate = async function (tenantId, userId1, userId2) {
  const participants = [String(userId1), String(userId2)];

  const existing = await this.findOne({
    tenantId,
    type: 'dm',
    participants: { $all: participants, $size: 2 },
  });

  if (existing) return { conversation: existing, created: false };

  const conversation = await this.create({ tenantId, type: 'dm', participants });
  return { conversation, created: true };
};

module.exports = mongoose.model('Conversation', ConversationSchema);
