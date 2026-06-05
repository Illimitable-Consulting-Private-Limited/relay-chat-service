const express = require('express');
const Block   = require('../models/Block');
const { validate } = require('../middleware/validate');
const { CODES }    = require('../errors');

const router = express.Router();

/**
 * GET /v1/blocks
 * Returns the list of users the current user has blocked.
 */
router.get('/', async (req, res) => {
  const tenantId = req.tenant.apiKey;
  const userId   = String(req.user.id);

  try {
    const blocks = await Block.find({ tenantId, blockerId: userId })
      .select('blockedId createdAt')
      .sort({ createdAt: -1 })
      .lean();

    res.json({ blocks: blocks.map((b) => ({ userId: b.blockedId, blockedAt: b.createdAt })) });
  } catch (err) {
    req.log.error({ err }, 'GET /blocks failed');
    res.status(500).json({ error: 'Failed to fetch blocks.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * POST /v1/blocks
 * Block a user. Idempotent — blocking an already-blocked user returns 200.
 * Body: { userId: string }
 */
router.post('/', validate({ userId: { type: 'string', required: true, notBlank: true, maxLength: 256 } }), async (req, res) => {
  const tenantId  = req.tenant.apiKey;
  const blockerId = String(req.user.id);
  const blockedId = String(req.body.userId);

  if (blockerId === blockedId) {
    return res.status(400).json({ error: 'Cannot block yourself.', code: CODES.INVALID_REQUEST });
  }

  try {
    await Block.findOneAndUpdate(
      { tenantId, blockerId, blockedId },
      { tenantId, blockerId, blockedId },
      { upsert: true, setDefaultsOnInsert: true }
    );
    res.json({ blocked: true, userId: blockedId });
  } catch (err) {
    req.log.error({ err }, 'POST /blocks failed');
    res.status(500).json({ error: 'Failed to block user.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * DELETE /v1/blocks/:userId
 * Unblock a user. Idempotent — unblocking a non-blocked user returns 200.
 */
router.delete('/:userId', async (req, res) => {
  const tenantId  = req.tenant.apiKey;
  const blockerId = String(req.user.id);
  const blockedId = String(req.params.userId);

  try {
    await Block.deleteOne({ tenantId, blockerId, blockedId });
    res.json({ blocked: false, userId: blockedId });
  } catch (err) {
    req.log.error({ err }, 'DELETE /blocks/:userId failed');
    res.status(500).json({ error: 'Failed to unblock user.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
