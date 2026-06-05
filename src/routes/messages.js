const express      = require('express');
const Conversation = require('../models/Conversation');
const Message      = require('../models/Message');
const { validate, validateObjectId } = require('../middleware/validate');
const { CODES } = require('../errors');

const router = express.Router({ mergeParams: true });

/**
 * GET /v1/conversations/:id/messages
 * Paginated message history for a conversation.
 *
 * Every query is double-scoped:
 *   1. tenantId  — ensures the conversation belongs to this tenant
 *   2. participants includes req.user.id — ensures the user is a member
 *
 * Query params:
 *   limit  — messages per page (default 30, max 100)
 *   before — cursor ISO timestamp returned as nextCursor from a prior call
 *
 * Response:
 *   { messages: [...], nextCursor: string | null }
 *   nextCursor is null when the start of history has been reached.
 */
router.get('/:id/messages', validateObjectId(), validate({}, {
  limit:  { type: 'numeric', min: 1, max: 100 },
  before: { type: 'isoDate' },
}), async (req, res) => {
  try {
    // Verify conversation belongs to this tenant AND this user is a member
    const conversation = await Conversation.findOne({
      _id:          req.params.id,
      tenantId:     req.tenant.apiKey,
      participants: req.user.id,
    });

    if (!conversation) {
      return res.status(404).json({ error: 'Conversation not found.', code: CODES.NOT_FOUND });
    }

    const { messages, nextCursor } = await Message.getPaginated(
      req.tenant.apiKey,
      conversation._id,
      {
        limit:  req.query.limit,
        before: req.query.before,
      }
    );

    res.json({ messages, nextCursor });
  } catch (err) {
    req.log.error({ err }, 'GET /conversations/:id/messages failed');
    res.status(500).json({ error: 'Failed to fetch messages.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
