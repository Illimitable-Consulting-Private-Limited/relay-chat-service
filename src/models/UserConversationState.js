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

module.exports = mongoose.model('UserConversationState', UserConversationStateSchema);
