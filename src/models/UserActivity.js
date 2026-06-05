const mongoose = require('mongoose');

/**
 * UserActivity
 * Tracks the last-seen timestamp for each user within a tenant.
 * Used to compute Monthly Active Users (MAU) — a count of distinct users
 * whose lastSeen timestamp falls within a rolling 30-day window.
 *
 * Updated (upserted) on every socket connection via trackConnection().
 * One document per (tenantId, userId) pair — not one per session.
 */
const UserActivitySchema = new mongoose.Schema({
  tenantId: { type: String, required: true },
  userId:   { type: String, required: true },
  lastSeen: { type: Date,   default: Date.now },
});

// One record per user per tenant — upserted on each connection
UserActivitySchema.index({ tenantId: 1, userId: 1 }, { unique: true });

// Range query for MAU: all users active within the last 30 days
UserActivitySchema.index({ tenantId: 1, lastSeen: 1 });

/**
 * trackConnection (static)
 * Upserts the lastSeen timestamp for this user.
 * Safe to call on every connect without risk of duplicate documents.
 */
UserActivitySchema.statics.trackConnection = function (tenantId, userId) {
  return this.findOneAndUpdate(
    { tenantId, userId },
    { lastSeen: new Date() },
    { upsert: true, new: true }
  );
};

module.exports = mongoose.model('UserActivity', UserActivitySchema);
