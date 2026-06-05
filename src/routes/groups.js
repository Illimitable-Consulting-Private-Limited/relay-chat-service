const express      = require('express');
const Conversation = require('../models/Conversation');
const { getIO, roomName } = require('../socket');
const { sanitizeText, validate, validateObjectId } = require('../middleware/validate');
const presence   = require('../store/presence');
const { enqueueWebhook } = require('../webhooks');
const { CODES } = require('../errors');

const router = express.Router();

/**
 * All routes here already have req.tenant and req.user set by
 * the authenticateHttp middleware mounted in server.js.
 */

/**
 * POST /v1/groups
 * Create a new group conversation.
 *
 * Body: { name: string, memberIds: string[] }
 *   name      — display name for the group
 *   memberIds — other user IDs to add (current user is always included)
 *
 * At least one memberIds entry is required (so min 2 participants total).
 */
router.post('/', validate({
  name:      { type: 'string', required: true, notBlank: true, maxLength: 200 },
  memberIds: { type: 'array',  required: true, minItems: 1, maxItems: 100, itemType: 'string', maxItemLength: 256 },
}), async (req, res) => {
  const { name, memberIds } = req.body;
  const userId = String(req.user.id);

  const participants = [...new Set([userId, ...memberIds.map(String)])];

  if (participants.length < 2) {
    return res.status(400).json({ error: 'A group must have at least 2 participants.', code: CODES.INVALID_REQUEST });
  }

  try {
    const group = await Conversation.create({
      tenantId:     req.tenant.apiKey,
      type:         'group',
      name:         sanitizeText(name.trim()),
      createdBy:    userId,
      participants,
    });

    res.status(201).json({ group });
  } catch (err) {
    req.log.error({ err }, 'POST /groups failed');
    res.status(500).json({ error: 'Failed to create group.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/groups/:id
 * Returns a single group conversation.
 * Validates tenant ownership AND participant membership.
 */
router.get('/:id', validateObjectId(), async (req, res) => {
  try {
    const group = await Conversation.findOne({
      _id:          req.params.id,
      tenantId:     req.tenant.apiKey,
      type:         'group',
      participants: req.user.id,
    });

    if (!group) {
      return res.status(404).json({ error: 'Group not found.', code: CODES.NOT_FOUND });
    }

    res.json({ group });
  } catch (err) {
    req.log.error({ err }, 'GET /groups/:id failed');
    res.status(500).json({ error: 'Failed to fetch group.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * PATCH /v1/groups/:id/members
 * Add or remove members from a group.
 *
 * Body: { add?: string[], remove?: string[] }
 *   add    — user IDs to add
 *   remove — user IDs to remove (any member can remove themselves;
 *             only the group creator can remove others)
 *
 * Returns the updated group.
 */
router.patch('/:id/members', validateObjectId(), validate({
  add:    { type: 'array', maxItems: 100, itemType: 'string', maxItemLength: 256 },
  remove: { type: 'array', maxItems: 100, itemType: 'string', maxItemLength: 256 },
}), async (req, res) => {
  const { add = [], remove = [] } = req.body;
  const userId = String(req.user.id);

  if (add.length === 0 && remove.length === 0) {
    return res.status(400).json({ error: 'Provide at least one user to add or remove.', code: CODES.INVALID_REQUEST });
  }

  try {
    const group = await Conversation.findOne({
      _id:          req.params.id,
      tenantId:     req.tenant.apiKey,
      type:         'group',
      participants: userId,
    });

    if (!group) {
      return res.status(404).json({ error: 'Group not found.', code: CODES.NOT_FOUND });
    }

    const toRemove = remove.map(String);
    if (toRemove.length > 0) {
      const removingOthers = toRemove.some((id) => id !== userId);
      if (removingOthers && String(group.createdBy) !== userId) {
        return res.status(403).json({
          error: 'Only the group creator can remove other members.',
          code:  CODES.FORBIDDEN,
        });
      }
    }

    let participants = group.participants.map(String);

    if (toRemove.length > 0) {
      participants = participants.filter((p) => !toRemove.includes(p));
    }

    if (add.length > 0) {
      const toAdd = add.map(String).filter((id) => !participants.includes(id));
      participants = [...participants, ...toAdd];
    }

    if (participants.length < 2) {
      return res.status(400).json({ error: 'A group must retain at least 2 participants.', code: CODES.INVALID_REQUEST });
    }

    group.participants = participants;
    await group.save();

    const io = getIO();
    if (io) {
      io.to(roomName(req.tenant.apiKey, group._id)).emit('group:member:updated', {
        groupId:  String(group._id),
        added:    add.map(String),
        removed:  toRemove,
        members:  group.participants,
      });
    }

    // Webhook — fire-and-forget
    const tenantId    = req.tenant.apiKey;
    const allAffected = [...new Set([userId, ...add.map(String), ...toRemove])];
    const presenceMap = await presence.getPresenceMap(tenantId, allAffected);
    const addedBy     = { userId, online: !!presenceMap[userId] };

    if (add.length > 0) {
      enqueueWebhook(tenantId, 'member.added', {
        groupId: String(group._id),
        addedBy,
        added:   add.map((id) => ({ userId: id, online: !!presenceMap[id] })),
        members: group.participants,
      }).catch((err) => req.log.error({ err }, 'Webhook enqueue failed'));
    }
    if (toRemove.length > 0) {
      enqueueWebhook(tenantId, 'member.removed', {
        groupId:   String(group._id),
        removedBy: addedBy,
        removed:   toRemove.map((id) => ({ userId: id, online: !!presenceMap[id] })),
        members:   group.participants,
      }).catch((err) => req.log.error({ err }, 'Webhook enqueue failed'));
    }

    res.json({ group, added: add.map(String), removed: toRemove });
  } catch (err) {
    req.log.error({ err }, 'PATCH /groups/:id/members failed');
    res.status(500).json({ error: 'Failed to update group members.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
