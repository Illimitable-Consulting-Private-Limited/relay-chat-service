const mongoose = require('mongoose');

/**
 * UserConversationState
 * Tracks the delivery watermark (lastDeliveredAt) for each user/conversation pair.
 * Used to replay missed messages when a user reconnects after a disconnect.
 *
 * lastDeliveredAt is advanced by:
 *   - server: after emitting messages:catchup on conversation:join
 *   - server: when processing a message:ack event from the client
 *
 * On first-ever join there is no record; the server creates one with lastDeliveredAt=now
 * so future catchups only cover messages sent after initial connection.
 */
const UserConversationStateSchema = new mongoose.Schema({
  tenantId:        { type: String,                          required: true },
  userId:          { type: String,                          required: true },
  conversationId:  { type: mongoose.Schema.Types.ObjectId, required: true },
  lastDeliveredAt: { type: Date,                            required: true },
  unreadMentions:  { type: Number,                          default: 0    },

  // Denormalised unread message count, maintained incrementally so the
  // real-time `unread:update` push doesn't require an O(recipients)
  // countDocuments fan-out on every message. It is a cache, not the source of
  // truth: GET /v1/conversations/unread recomputes from the messages
  // collection, and mark-read reconciles this field to the true value — so any
  // transient drift self-heals on the next read.
  unreadCount:     { type: Number,                          default: 0    },
});

// Primary key — lookups and upserts hit this index directly
UserConversationStateSchema.index(
  { tenantId: 1, userId: 1, conversationId: 1 },
  { unique: true }
);

UserConversationStateSchema.statics.updateDelivered = function (
  tenantId, userId, conversationId, timestamp
) {
  return this.findOneAndUpdate(
    { tenantId, userId, conversationId },
    { $set: { lastDeliveredAt: timestamp } },
    { upsert: true }
  );
};

UserConversationStateSchema.statics.incrementMentions = function (
  tenantId, userId, conversationId
) {
  return this.updateOne(
    { tenantId, userId, conversationId },
    { $inc: { unreadMentions: 1 } }
  );
};

UserConversationStateSchema.statics.resetMentions = function (
  tenantId, userId, conversationId
) {
  return this.updateOne(
    { tenantId, userId, conversationId },
    { $set: { unreadMentions: 0 } }
  );
};

// ─── Unread count maintenance ─────────────────────────────────────────────────

/**
 * incrementUnread
 * Adds 1 to the unread count for each recipient of a new/forwarded message, in
 * a single bulk write. Recipients who have never joined the conversation have
 * no state row yet, so we upsert one — seeding lastDeliveredAt to insertWatermark
 * (typically "now") so the freshly-created row doesn't trigger a spurious
 * missed-message catchup on their first join.
 */
UserConversationStateSchema.statics.incrementUnread = function (
  tenantId, recipientIds, conversationId, insertWatermark
) {
  if (!recipientIds.length) return Promise.resolve();
  const ops = recipientIds.map((userId) => ({
    updateOne: {
      filter: { tenantId, userId, conversationId },
      update: {
        $inc:         { unreadCount: 1 },
        $setOnInsert: { lastDeliveredAt: insertWatermark },
      },
      upsert: true,
    },
  }));
  return this.bulkWrite(ops, { ordered: false });
};

/**
 * decrementUnread
 * Subtracts 1 from the unread count for recipients who had NOT yet read a
 * now-deleted message. The `unreadCount > 0` guard clamps at zero so the
 * counter can never go negative.
 */
UserConversationStateSchema.statics.decrementUnread = function (
  tenantId, recipientIds, conversationId
) {
  if (!recipientIds.length) return Promise.resolve();
  const ops = recipientIds.map((userId) => ({
    updateOne: {
      filter: { tenantId, userId, conversationId, unreadCount: { $gt: 0 } },
      update: { $inc: { unreadCount: -1 } },
    },
  }));
  return this.bulkWrite(ops, { ordered: false });
};

/**
 * setUnread
 * Sets the exact unread count — used by mark-read to reconcile the cached
 * value to ground truth (usually 0). Upserts so a read on a conversation with
 * no prior state row still records the watermark.
 */
UserConversationStateSchema.statics.setUnread = function (
  tenantId, userId, conversationId, value
) {
  return this.updateOne(
    { tenantId, userId, conversationId },
    { $set: { unreadCount: value }, $setOnInsert: { lastDeliveredAt: new Date() } },
    { upsert: true }
  );
};

/**
 * getUnreadCounts
 * Returns { [userId]: unreadCount } for the given users in one conversation,
 * clamped at zero. Used to source the value for real-time unread:update pushes.
 */
UserConversationStateSchema.statics.getUnreadCounts = async function (
  tenantId, userIds, conversationId
) {
  if (!userIds.length) return {};
  const rows = await this.find(
    { tenantId, userId: { $in: userIds }, conversationId },
    { userId: 1, unreadCount: 1 }
  ).lean();
  const map = {};
  for (const r of rows) map[r.userId] = Math.max(0, r.unreadCount || 0);
  return map;
};

module.exports = mongoose.model('UserConversationState', UserConversationStateSchema);
