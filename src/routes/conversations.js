const express               = require('express');
const Conversation          = require('../models/Conversation');
const Message               = require('../models/Message');
const UserConversationState = require('../models/UserConversationState');
const Block                 = require('../models/Block');
const presence              = require('../store/presence');
const statusStore           = require('../store/status');
const { validate, validateObjectId } = require('../middleware/validate');
const { CODES } = require('../errors');

const router = express.Router();

/**
 * All routes here already have req.tenant and req.user set by
 * the authenticateHttp middleware mounted in server.js.
 * Every query is scoped to req.tenant.apiKey (tenantId) to ensure
 * complete isolation between applications using Relay.
 */

/**
 * GET /v1/conversations
 * Lists conversations the current user participates in, sorted by most
 * recently active. Supports cursor-based pagination.
 *
 * Query params:
 *   limit  — conversations per page (default 20, max 50)
 *   before — cursor ISO timestamp returned as nextCursor from a prior call
 *
 * Response:
 *   { conversations: [...], nextCursor: string | null }
 *   nextCursor is null when the end of the list has been reached.
 */
router.get('/', validate({}, {
  limit:  { type: 'numeric', min: 1, max: 50 },
  before: { type: 'isoDate' },
}), async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);

    const filter = {
      tenantId:     req.tenant.apiKey,
      participants: req.user.id,
    };
    if (req.query.before) {
      filter.updatedAt = { $lt: new Date(req.query.before) };
    }

    const conversations = await Conversation.find(filter)
      .sort({ updatedAt: -1 })
      .limit(limit + 1);

    const hasMore      = conversations.length > limit;
    const page         = hasMore ? conversations.slice(0, limit) : conversations;
    const nextCursor   = hasMore
      ? page[page.length - 1].updatedAt.toISOString()
      : null;

    const participantIds = [...new Set(
      page.flatMap((c) => c.participants).filter((p) => p !== req.user.id)
    )];
    const [presenceMap, statusMap] = participantIds.length
      ? await Promise.all([
          presence.getPresenceMap(req.tenant.apiKey, participantIds),
          statusStore.getStatusMap(req.tenant.apiKey, participantIds),
        ])
      : [{}, {}];

    res.json({ conversations: page, nextCursor, presenceMap, statusMap });
  } catch (err) {
    req.log.error({ err }, 'GET /conversations failed');
    res.status(500).json({ error: 'Failed to fetch conversations.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * POST /v1/conversations
 * Finds or creates a 1-on-1 conversation between the current user
 * and a recipient, scoped to this tenant.
 *
 * Body: { recipientId: string }
 */
router.post('/', validate({ recipientId: { type: 'string', required: true, notBlank: true, maxLength: 256 } }), async (req, res) => {
  const { recipientId } = req.body;

  if (String(recipientId) === String(req.user.id)) {
    return res.status(400).json({ error: 'Cannot create a conversation with yourself.', code: CODES.INVALID_REQUEST });
  }

  try {
    // Prevent DM creation when either user has blocked the other
    const blocked = await Block.exists({
      tenantId: req.tenant.apiKey,
      $or: [
        { blockerId: String(req.user.id), blockedId: String(recipientId) },
        { blockerId: String(recipientId), blockedId: String(req.user.id) },
      ],
    });
    if (blocked) {
      return res.status(403).json({ error: 'Cannot create conversation with this user.', code: CODES.FORBIDDEN });
    }

    const { conversation, created } = await Conversation.findOrCreate(
      req.tenant.apiKey,
      req.user.id,
      recipientId
    );
    res.status(created ? 201 : 200).json({ conversation });
  } catch (err) {
    req.log.error({ err }, 'POST /conversations failed');
    res.status(500).json({ error: 'Failed to create conversation.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/conversations/unread
 * Returns per-conversation unread message counts for the current user.
 * A message is unread if the user is not the sender and hasn't read it.
 * Must be defined before /:id to prevent "unread" being matched as an ObjectId.
 */
router.get('/unread', async (req, res) => {
  const tenantId = req.tenant.apiKey;
  const userId   = String(req.user.id);

  try {
    const convs = await Conversation.find({
      tenantId,
      participants: userId,
    }).select('_id').lean();

    const convIds = convs.map((c) => c._id);

    const [results, mentionStates] = await Promise.all([
      Message.aggregate([
        {
          $match: {
            tenantId,
            conversationId:  { $in: convIds },
            senderId:        { $ne: userId },
            'readBy.userId': { $ne: userId },
            deleted:         false,
          },
        },
        {
          $group: {
            _id:   '$conversationId',
            count: { $sum: 1 },
          },
        },
      ]),
      UserConversationState.find(
        { tenantId, userId, conversationId: { $in: convIds }, unreadMentions: { $gt: 0 } },
        { conversationId: 1, unreadMentions: 1 }
      ).lean(),
    ]);

    const unread = {};
    let total = 0;
    for (const r of results) {
      unread[String(r._id)] = r.count;
      total += r.count;
    }

    const mentions = {};
    let totalMentions = 0;
    for (const s of mentionStates) {
      mentions[String(s.conversationId)] = s.unreadMentions;
      totalMentions += s.unreadMentions;
    }

    res.json({ unread, total, mentions, totalMentions });
  } catch (err) {
    req.log.error({ err }, 'GET /conversations/unread failed');
    res.status(500).json({ error: 'Failed to fetch unread counts.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/conversations/:id
 * Returns a single conversation.
 * Validates tenant ownership AND participant membership.
 */
router.get('/:id', validateObjectId(), async (req, res) => {
  try {
    const conversation = await Conversation.findOne({
      _id:          req.params.id,
      tenantId:     req.tenant.apiKey,
      participants: req.user.id,
    });

    if (!conversation) {
      return res.status(404).json({ error: 'Conversation not found.', code: CODES.NOT_FOUND });
    }

    res.json({ conversation });
  } catch (err) {
    req.log.error({ err }, 'GET /conversations/:id failed');
    res.status(500).json({ error: 'Failed to fetch conversation.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
