const mongoose = require('mongoose');

const BlockSchema = new mongoose.Schema(
  {
    tenantId:  { type: String, required: true },
    blockerId: { type: String, required: true },
    blockedId: { type: String, required: true },
  },
  { timestamps: true }
);

// Primary key — also enforces one block per (tenant, blocker, blocked) pair
BlockSchema.index({ tenantId: 1, blockerId: 1, blockedId: 1 }, { unique: true });

// For list queries: all blocks by a given user
BlockSchema.index({ tenantId: 1, blockerId: 1 });

module.exports = mongoose.model('Block', BlockSchema);
