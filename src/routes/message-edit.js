const express      = require('express');
const Message      = require('../models/Message');
const Conversation = require('../models/Conversation');
const UserConversationState = require('../models/UserConversationState');
const { getIO, roomName } = require('../socket');
const { sanitizeText, validate, validateObjectId } = require('../middleware/validate');
const presence   = require('../store/presence');
const { enqueueWebhook } = require('../webhooks');
const { CODES } = require('../errors');
const Block = require('../models/Block');

const router = express.Router();

/**
 * PUT /v1/messages/:id
 * Edit the text of a message the current user sent.
 * Only the original sender may edit; deleted messages cannot be edited.
 *
 * Body: { text: string }
 *
 * The previous text is pushed onto the message's edits array before
 * the new text is written, preserving full edit history.
 *
 * Broadcasts a message:updated event to all sockets in the conversation room.
 */
router.put('/:id', validateObjectId(), validate({
  text: { type: 'string', required: true, notBlank: true, maxLength: 5000 },
}), async (req, res) => {
  const userId = String(req.user.id);
  const text   = sanitizeText(req.body.text.trim());

  if (!text) {
    return res.status(400).json({ error: 'text must not be blank after sanitization.', code: CODES.VALIDATION_ERROR });
  }

  try {
    const message = await Message.findOne({
      _id:      req.params.id,
      tenantId: req.tenant.apiKey,
      senderId: userId,
      deleted:  false,
    });

    if (!message) {
      return res.status(404).json({ error: 'Message not found or access denied.', code: CODES.NOT_FOUND });
    }

    await message.applyEdit(text);

    const io = getIO();
    if (io) {
      io.to(roomName(req.tenant.apiKey, message.conversationId)).emit('message:updated', {
        message: message.toObject(),
      });
    }

    const presenceMap = await presence.getPresenceMap(req.tenant.apiKey, [userId]);
    enqueueWebhook(req.tenant.apiKey, 'message.updated', {
      message: message.toObject(),
      sender:  { userId, online: !!presenceMap[userId] },
    }).catch((err) => req.log.error({ err }, 'Webhook enqueue failed'));

    res.json({ message: message.toObject() });
  } catch (err) {
    req.log.error({ err }, 'PUT /messages/:id failed');
    res.status(500).json({ error: 'Failed to edit message.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * DELETE /v1/messages/:id
 * Hard-deletes a message the current user sent.
 * Only the original sender may delete. The record is permanently removed.
 *
 * Broadcasts message:deleted to all sockets in the conversation room so clients
 * can remove the message from their UI immediately.
 */
router.delete('/:id', validateObjectId(), async (req, res) => {
  const userId   = String(req.user.id);
  const tenantId = req.tenant.apiKey;

  try {
    const message = await Message.findOne({
      _id:      req.params.id,
      tenantId,
      senderId: userId,
    });

    if (!message) {
      return res.status(404).json({ error: 'Message not found or access denied.', code: CODES.NOT_FOUND });
    }

    const conversationId = message.conversationId;
    // Snapshot who had NOT yet read this message before we delete it — those are
    // the users whose cached unread count must drop by one.
    const readerIds = new Set((message.readBy || []).map((r) => r.userId));

    await Message.deleteOne({ _id: message._id });

    // Keep conversation.lastMessage consistent
    const newLast = await Message.findOne({ tenantId, conversationId })
      .sort({ createdAt: -1 })
      .lean();
    await Conversation.findByIdAndUpdate(conversationId, {
      lastMessage: newLast
        ? { text: newLast.text, sentAt: newLast.createdAt, sentBy: newLast.senderId }
        : null,
    });

    const io = getIO();
    if (io) {
      io.to(roomName(tenantId, conversationId)).emit('message:deleted', {
        conversationId: String(conversationId),
        messageId:      String(message._id),
      });

      // Deleting an unread message lowers recipients' unread counts. Only the
      // sender can delete, so every other participant who hadn't read it was
      // carrying it as unread.
      const conv = await Conversation.findById(conversationId).select('participants').lean();
      const affected = (conv?.participants || []).filter((p) => p !== userId && !readerIds.has(p));
      if (affected.length) {
        await UserConversationState.decrementUnread(tenantId, affected, conversationId);
        const unreadCounts = await UserConversationState.getUnreadCounts(tenantId, affected, conversationId);
        for (const pid of affected) {
          io.to(`${tenantId}::user::${pid}`).emit('unread:update', { conversationId: String(conversationId), count: unreadCounts[pid] ?? 0 });
        }
      }
    }

    res.json({ deleted: true, messageId: String(message._id) });
  } catch (err) {
    req.log.error({ err }, 'DELETE /messages/:id failed');
    res.status(500).json({ error: 'Failed to delete message.', code: CODES.INTERNAL_ERROR });
  }
});

// Groups raw reactions array into { emoji, count, userIds }[] for broadcast payloads.
function groupReactions(reactions) {
  const map = {};
  for (const r of reactions) {
    if (!map[r.emoji]) map[r.emoji] = { emoji: r.emoji, count: 0, userIds: [] };
    map[r.emoji].count++;
    map[r.emoji].userIds.push(r.userId);
  }
  return Object.values(map);
}

/**
 * POST /v1/messages/:id/reactions
 * Toggle a reaction on a message. Any conversation participant may react.
 * If the caller already has this emoji on the message it is removed; otherwise added.
 * Deleted messages cannot be reacted to.
 *
 * Body: { emoji: string }
 *
 * Broadcasts message:reaction to the conversation room with the updated grouped counts.
 */
router.post('/:id/reactions', validateObjectId(), validate({
  emoji: { type: 'string', required: true, notBlank: true, maxLength: 20 },
}), async (req, res) => {
  const userId   = String(req.user.id);
  const tenantId = req.tenant.apiKey;
  const emoji    = sanitizeText(req.body.emoji.trim());

  if (!emoji) {
    return res.status(400).json({ error: 'emoji must not be blank.', code: CODES.VALIDATION_ERROR });
  }

  try {
    const message = await Message.findOne({
      _id:     req.params.id,
      tenantId,
      deleted: false,
    });

    if (!message) {
      return res.status(404).json({ error: 'Message not found.', code: CODES.NOT_FOUND });
    }

    // Verify caller is a participant in the conversation
    const conv = await Conversation.findOne({
      _id:          message.conversationId,
      tenantId,
      participants: userId,
    });

    if (!conv) {
      return res.status(404).json({ error: 'Message not found or access denied.', code: CODES.NOT_FOUND });
    }

    const action  = await message.toggleReaction(userId, emoji);
    const grouped = groupReactions(message.reactions);

    const io = getIO();
    if (io) {
      io.to(roomName(tenantId, message.conversationId)).emit('message:reaction', {
        conversationId: String(message.conversationId),
        messageId:      String(message._id),
        emoji,
        userId,
        action,
        reactions:      grouped,
      });
    }

    res.json({ message: message.toObject() });
  } catch (err) {
    req.log.error({ err }, 'POST /messages/:id/reactions failed');
    res.status(500).json({ error: 'Failed to update reaction.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * POST /v1/messages/:id/forward
 * Copies an existing message (text + attachments) into another conversation.
 * The forwardedFrom field records the origin so clients can render a distinct
 * forwarded-message bubble.
 *
 * Body: { toConversationId: string }
 *
 * Authorization:
 *   - Caller must be a participant in the source conversation
 *   - Caller must be a participant in the target conversation
 *   - Blocked users cannot forward into a DM where they are blocked
 */
router.post('/:id/forward', validateObjectId(), validate({
  toConversationId: { type: 'string', required: true, notBlank: true, maxLength: 24 },
}), async (req, res) => {
  const userId   = String(req.user.id);
  const tenantId = req.tenant.apiKey;

  try {
    // Load source message — caller must be in that conversation
    const source = await Message.findOne({ _id: req.params.id, tenantId, deleted: false }).lean();
    if (!source) {
      return res.status(404).json({ error: 'Message not found.', code: CODES.NOT_FOUND });
    }

    const sourceConv = await Conversation.findOne({
      _id: source.conversationId, tenantId, participants: userId,
    });
    if (!sourceConv) {
      return res.status(404).json({ error: 'Message not found or access denied.', code: CODES.NOT_FOUND });
    }

    // Load target conversation — caller must be a participant
    const targetConv = await Conversation.findOne({
      _id: req.body.toConversationId, tenantId, participants: userId,
    });
    if (!targetConv) {
      return res.status(404).json({ error: 'Target conversation not found or access denied.', code: CODES.NOT_FOUND });
    }

    // Block check: refuse if blocked by any recipient in a DM target
    if (targetConv.type === 'dm') {
      const recipients = targetConv.participants.filter((p) => p !== userId);
      const blocked = await Block.exists({ tenantId, blockerId: { $in: recipients }, blockedId: userId });
      if (blocked) {
        return res.status(403).json({ error: 'You cannot forward to this conversation.', code: CODES.FORBIDDEN });
      }
    }

    const message = await Message.create({
      tenantId,
      conversationId: targetConv._id,
      senderId:       userId,
      text:           source.text || '',
      attachments:    source.attachments || [],
      forwardedFrom: {
        messageId:      source._id,
        conversationId: source.conversationId,
        senderId:       source.senderId,
      },
    });

    const lastText = message.text || (message.attachments.length ? '📎 Attachment' : '');
    Conversation.findByIdAndUpdate(targetConv._id, {
      lastMessage: { text: lastText, sentAt: message.createdAt, sentBy: userId },
    }).catch((err) => req.log.error({ err }, 'lastMessage update failed'));

    const io = getIO();
    if (io) {
      io.to(roomName(tenantId, targetConv._id)).emit('message:new', {
        message: message.toObject(),
      });

      const recipients = targetConv.participants.filter((p) => p !== userId);
      const convId     = String(targetConv._id);
      await UserConversationState.incrementUnread(tenantId, recipients, targetConv._id, new Date());
      const unreadCounts = await UserConversationState.getUnreadCounts(tenantId, recipients, targetConv._id);
      for (const pid of recipients) {
        io.to(`${tenantId}::user::${pid}`).emit('unread:update', { conversationId: convId, count: unreadCounts[pid] ?? 0 });
      }
    }

    res.status(201).json({ message: message.toObject() });
  } catch (err) {
    req.log.error({ err }, 'POST /messages/:id/forward failed');
    res.status(500).json({ error: 'Failed to forward message.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
