const express      = require('express');
const Conversation = require('../models/Conversation');
const presence     = require('../store/presence');
const statusStore  = require('../store/status');
const { getIO }    = require('../socket');
const { validate } = require('../middleware/validate');
const { CODES }    = require('../errors');

const router = express.Router();

/**
 * GET /v1/users/presence?userIds=id1,id2,id3
 * Returns online/offline state and manual status for a comma-separated list
 * of user IDs. Equivalent to Stream Chat's queryUsers() with { presence: true }.
 *
 * Query params:
 *   userIds — comma-separated user IDs (max 100)
 *
 * Response:
 *   { presenceMap: { [userId]: boolean }, statusMap: { [userId]: string } }
 */
router.get('/presence', async (req, res) => {
  const raw = req.query.userIds;

  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return res.status(400).json({
      error: 'userIds query parameter is required.',
      code:  CODES.VALIDATION_ERROR,
    });
  }

  const userIds = raw.split(',').map((s) => s.trim()).filter(Boolean);

  if (userIds.length === 0) {
    return res.status(400).json({
      error: 'userIds must contain at least one ID.',
      code:  CODES.VALIDATION_ERROR,
    });
  }

  if (userIds.length > 100) {
    return res.status(400).json({
      error: 'userIds must not exceed 100 IDs.',
      code:  CODES.VALIDATION_ERROR,
    });
  }

  try {
    const [presenceMap, statusMap] = await Promise.all([
      presence.getPresenceMap(req.tenant.apiKey, userIds),
      statusStore.getStatusMap(req.tenant.apiKey, userIds),
    ]);
    res.json({ presenceMap, statusMap });
  } catch (err) {
    req.log.error({ err }, 'GET /users/presence failed');
    res.status(500).json({ error: 'Failed to fetch presence.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * PUT /v1/users/me/status
 * Set the current user's manual status. Persists across reconnects.
 * Broadcasts user:status:changed to all conversation partners.
 *
 * Body: { status: 'online' | 'busy' | 'away' }
 *
 * Response: { status }
 */
router.put('/me/status', validate({
  status: { type: 'string', required: true, notBlank: true, maxLength: 20 },
}), async (req, res) => {
  const { status } = req.body;

  if (!statusStore.VALID_STATUSES.includes(status)) {
    return res.status(400).json({
      error: `status must be one of: ${statusStore.VALID_STATUSES.join(', ')}.`,
      code:  CODES.VALIDATION_ERROR,
    });
  }

  const tenantId = req.tenant.apiKey;
  const userId   = String(req.user.id);

  try {
    await statusStore.setStatus(tenantId, userId, status);

    // Broadcast to all conversation partners' personal rooms
    const io = getIO();
    if (io) {
      Conversation.find({ tenantId, participants: userId }, 'participants').lean()
        .then((convs) => {
          const partners = [...new Set(
            convs.flatMap((c) => c.participants).filter((p) => p !== userId)
          )];
          partners.forEach((pid) => {
            io.to(`${tenantId}::user::${pid}`).emit('user:status:changed', { userId, status });
          });
        })
        .catch((e) => req.log.error({ err: e }, 'user:status:changed broadcast failed'));
    }

    res.json({ status });
  } catch (err) {
    req.log.error({ err }, 'PUT /users/me/status failed');
    res.status(500).json({ error: 'Failed to update status.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
