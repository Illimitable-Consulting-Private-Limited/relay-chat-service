const { authenticateSocket } = require('../middleware/auth');
const {
  checkMessageRate,
  checkTypingRate,
  getConnectionCount,
  incrementConnections,
  decrementConnections,
} = require('../middleware/rateLimiter');
const { sanitizeText, validatePayload } = require('../middleware/validate');
const logger   = require('../logger');
const presence = require('../store/presence');
const typing   = require('../store/typing');
const config   = require('../config');
const { CODES } = require('../errors');
const { enqueueWebhook } = require('../webhooks');
const Conversation          = require('../models/Conversation');
const Message               = require('../models/Message');
const UserConversationState = require('../models/UserConversationState');
const UserActivity          = require('../models/UserActivity');
const Block                 = require('../models/Block');
const { fetchLinkPreviews } = require('../utils/linkPreview');

const CATCHUP_LIMIT = 50;

// Heartbeat interval must be less than PRESENCE_TTL_S in store/presence.js (75 s).
// Every 30 s we refresh the sorted-set score so a live socket never expires.
const HEARTBEAT_INTERVAL_MS = 30_000;

const ID_SCHEMA  = { conversationId: { type: 'string', required: true, notBlank: true, maxLength: 24 } };
const MSG_SCHEMA = {
  conversationId: { type: 'string', required: true, notBlank: true, maxLength: 24 },
  text:           { type: 'string', maxLength: 5000 },  // optional when attachments are present
};
const ACK_SCHEMA = {
  conversationId: { type: 'string', required: true, notBlank: true, maxLength: 24 },
  messageId:      { type: 'string', required: true, notBlank: true, maxLength: 24 },
};

// ─── Socket room naming ───────────────────────────────────────────────────────
function roomName(tenantId, conversationId) {
  return `${tenantId}::${conversationId}`;
}

// ─── IO reference (for broadcasting from REST routes) ────────────────────────
let _io = null;

function getIO() { return _io; }

// ─── Safe async handler wrapper ───────────────────────────────────────────────
// Catches any uncaught throw inside a socket event handler, logs it, and
// emits a generic error event back to the client so the handler's failure
// doesn't silently drop functionality or leave the client hanging.
function wrapHandler(log, socket, event, fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (err) {
      log.error({ err, event }, 'Unhandled socket event error');
      socket.emit('error', { event, code: CODES.INTERNAL_ERROR, message: 'Internal error.' });
    }
  };
}

// ─── Main Init ────────────────────────────────────────────────────────────────

async function initSocket(io) {
  _io = io;

  await typing.init((tenantId, conversationId, userId) => {
    io.to(roomName(tenantId, conversationId)).emit('typing:update', {
      conversationId, userId, isTyping: false,
    });
  });

  io.use(authenticateSocket);

  // Origin validation — runs after auth so socket.tenant is populated.
  // Non-browser clients (native mobile, server-side) send no Origin header
  // and are always allowed. Browser clients must connect from an origin that
  // is either in the global CORS_ORIGINS env var or the tenant's own
  // allowedOrigins list. This closes the gap where origin A (registered for
  // tenant A) could otherwise be used to connect as tenant B.
  io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (!origin) return next();                              // non-browser client
    if (config.corsOrigins.includes(origin)) return next(); // global allowlist

    const allowed = socket.tenant.allowedOrigins ?? [];
    if (allowed.includes(origin)) return next();

    return next(new Error(CODES.ORIGIN_NOT_ALLOWED));
  });

  io.use((socket, next) => {
    const tenantId = socket.tenant.apiKey;
    if (getConnectionCount(tenantId) >= config.rateLimit.maxConnectionsPerTenant) {
      return next(new Error(CODES.CONNECTION_LIMIT));
    }
    next();
  });

  io.on('connection', async (socket) => {
    const tenantId = socket.tenant.apiKey;
    const userId   = String(socket.user.id);

    // Per-connection child logger — every log line from this socket carries
    // tenantId, userId, and socketId without any extra ceremony in the handlers.
    const log = logger.child({ tenantId, userId, socketId: socket.id });

    // Check before adding so we know if this is the first socket for this user.
    const wasOnline = await presence.isOnline(tenantId, userId);
    incrementConnections(tenantId);
    await presence.addSocket(tenantId, userId, socket.id);

    // Personal room — delivers user-scoped events (unread:update) to all of this
    // user's connections across processes via the Redis adapter.
    await socket.join(`${tenantId}::user::${userId}`);

    // Tenant room — used by DELETE /v1/tenants/:id to disconnect all sockets gracefully.
    await socket.join(`${tenantId}::tenant`);

    // Notify all conversation partners the moment this user first comes online.
    if (!wasOnline) {
      Conversation.find({ tenantId, participants: userId }, 'participants').lean()
        .then((convs) => {
          const partners = [...new Set(convs.flatMap((c) => c.participants).filter((p) => p !== userId))];
          partners.forEach((pid) => {
            io.to(`${tenantId}::user::${pid}`).emit('user:presence:changed', { userId, online: true });
          });
        })
        .catch((e) => log.warn({ err: e }, 'user:presence:changed (online) notify failed'));
    }

    // Track MAU — upserts lastSeen; one document per (tenantId, userId) pair.
    UserActivity.trackConnection(tenantId, userId)
      .catch((e) => log.warn({ err: e }, 'MAU track failed'));

    const heartbeat = setInterval(() => {
      presence.refreshSocket(tenantId, userId, socket.id)
        .catch((e) => log.warn({ err: e }, 'Presence heartbeat refresh failed'));
    }, HEARTBEAT_INTERVAL_MS);

    const typingConversations = new Set();
    // Track rooms joined by this socket so disconnect can broadcast even after
    // Socket.io clears socket.rooms during its internal cleanup phase.
    const joinedRooms = new Set();

    // ── conversation:join ──────────────────────────────────────────────────
    socket.on('conversation:join', wrapHandler(log, socket, 'conversation:join', async (payload) => {
      const { valid, error } = validatePayload(payload, ID_SCHEMA);
      if (!valid) return socket.emit('error', { event: 'conversation:join', code: CODES.INVALID_PAYLOAD, message: error });
      const { conversationId } = payload;

      const conversation = await Conversation.findOne({
        _id:          conversationId,
        tenantId,
        participants: userId,
      });

      if (!conversation) {
        return socket.emit('error', {
          event:   'conversation:join',
          code:    CODES.NOT_FOUND,
          message: 'Conversation not found or access denied.',
        });
      }

      const room = roomName(tenantId, conversationId);
      await socket.join(room);
      joinedRooms.add(room);

      const others      = conversation.participants.filter((p) => p !== userId);
      const presenceMap = await presence.getPresenceMap(tenantId, others);

      socket.emit('presence:snapshot', { presenceMap });
      socket.to(room).emit('presence:update', { userId, online: true });

      // ── Missed message catchup ─────────────────────────────────────────
      const state = await UserConversationState.findOne({ tenantId, userId, conversationId });

      if (state) {
        const candidates = await Message.find({
          tenantId,
          conversationId,
          createdAt: { $gt: state.lastDeliveredAt },
          deleted:   false,
        }).sort({ createdAt: 1 }).limit(CATCHUP_LIMIT + 1).lean();

        const hasMore = candidates.length > CATCHUP_LIMIT;
        const missed  = hasMore ? candidates.slice(0, CATCHUP_LIMIT) : candidates;

        if (missed.length > 0) {
          socket.emit('messages:catchup', { conversationId, messages: missed, hasMore });
          UserConversationState.updateDelivered(
            tenantId, userId, conversationId,
            missed[missed.length - 1].createdAt
          ).catch((e) => log.error({ err: e }, 'Catchup watermark update failed'));
        }
      } else {
        UserConversationState.updateDelivered(tenantId, userId, conversationId, new Date())
          .catch((e) => log.error({ err: e }, 'Initial watermark set failed'));
      }
    }));

    // ── conversation:leave ─────────────────────────────────────────────────
    socket.on('conversation:leave', (payload) => {
      const { valid } = validatePayload(payload, ID_SCHEMA);
      if (!valid) return;
      socket.leave(roomName(tenantId, payload.conversationId));
    });

    // ── message:send ───────────────────────────────────────────────────────
    socket.on('message:send', wrapHandler(log, socket, 'message:send', async (payload) => {
      const { valid, error } = validatePayload(payload, MSG_SCHEMA);
      if (!valid) return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: error });

      const { conversationId } = payload;
      const text = payload.text ? sanitizeText(payload.text.trim()) : '';

      // Validate and normalise optional attachments
      const attachments = [];
      if (payload.attachments !== undefined) {
        if (!Array.isArray(payload.attachments) || payload.attachments.length > 10) {
          return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'attachments must be an array of at most 10 items.' });
        }
        for (const a of payload.attachments) {
          if (!a || typeof a !== 'object' || typeof a.url !== 'string' || !a.url) {
            return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'Each attachment must have a url string.' });
          }
          if (a.url.length > 2048) {
            return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'Attachment url must not exceed 2048 characters.' });
          }
          attachments.push({
            url:      a.url,
            key:      typeof a.key      === 'string' ? a.key.slice(0, 512)      : undefined,
            name:     typeof a.name     === 'string' ? a.name.slice(0, 255)     : undefined,
            size:     typeof a.size     === 'number' ? a.size                   : undefined,
            mimeType: typeof a.mimeType === 'string' ? a.mimeType.slice(0, 127) : undefined,
          });
        }
      }

      if (!text && !attachments.length) {
        return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'Provide text, attachments, or both.' });
      }

      // Parse optional replyTo
      let replyTo;
      if (payload.replyTo !== undefined) {
        const rt = payload.replyTo;
        if (!rt || typeof rt !== 'object' || typeof rt.messageId !== 'string' || !/^[a-f0-9]{24}$/.test(rt.messageId)) {
          return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'replyTo.messageId must be a valid message ID.' });
        }
        replyTo = { messageId: rt.messageId };
      }

      // Parse optional mentions — explicit array, not text-parsed (user IDs may not be alphanumeric)
      let mentions = [];
      if (payload.mentions !== undefined) {
        if (!Array.isArray(payload.mentions) || payload.mentions.length > 20) {
          return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'mentions must be an array of at most 20 user IDs.' });
        }
        for (const m of payload.mentions) {
          if (typeof m !== 'string' || !m) {
            return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'Each mention must be a non-empty string.' });
          }
        }
        mentions = [...new Set(payload.mentions.map(String))].filter((m) => m !== userId);
      }

      const msgRate = checkMessageRate(tenantId, userId);
      if (!msgRate.allowed) {
        return socket.emit('error', {
          event:      'message:send',
          code:       CODES.RATE_LIMITED,
          message:    'Message rate limit exceeded.',
          retryAfter: msgRate.retryAfter,
        });
      }

      const conversation = await Conversation.findOne({
        _id:          conversationId,
        tenantId,
        participants: userId,
      });

      if (!conversation) {
        return socket.emit('error', {
          event:   'message:send',
          code:    CODES.NOT_FOUND,
          message: 'Conversation not found or access denied.',
        });
      }

      // Block check (DMs only): silently drop if the sender is blocked by any recipient.
      // No error is returned — the blocker should not leak their block status.
      if (conversation.type === 'dm') {
        const dmRecipients = conversation.participants.filter((p) => p !== userId);
        const blocked = await Block.exists({ tenantId, blockerId: { $in: dmRecipients }, blockedId: userId });
        if (blocked) return;
      }

      // Resolve replyTo snapshot — captured at send time so the preview
      // survives future edits or deletion of the original message.
      let replyToData;
      if (replyTo) {
        const original = await Message.findOne(
          { _id: replyTo.messageId, tenantId, conversationId, deleted: false },
          { senderId: 1, text: 1 }
        ).lean();
        if (!original) {
          return socket.emit('error', { event: 'message:send', code: CODES.NOT_FOUND, message: 'Reply-to message not found.' });
        }
        replyToData = {
          messageId: original._id,
          senderId:  original.senderId,
          text:      (original.text || '').slice(0, 200),
        };
      }

      // Validate mentions are actual participants of this conversation
      if (mentions.length > 0) {
        const participantSet = new Set(conversation.participants.map(String));
        const invalid = mentions.filter((m) => !participantSet.has(m));
        if (invalid.length > 0) {
          return socket.emit('error', { event: 'message:send', code: CODES.INVALID_PAYLOAD, message: 'mentions contains users not in this conversation.' });
        }
      }

      const message = await Message.create({
        tenantId,
        conversationId,
        senderId: userId,
        text,
        attachments,
        ...(replyToData ? { replyTo: replyToData } : {}),
        ...(mentions.length ? { mentions } : {}),
      });

      const lastText = text || (attachments.length ? '📎 Attachment' : '');
      Conversation.findByIdAndUpdate(conversationId, {
        lastMessage: { text: lastText, sentAt: message.createdAt, sentBy: userId },
      }).catch((err) => log.error({ err }, 'lastMessage update failed'));

      io.to(roomName(tenantId, conversationId)).emit('message:new', {
        message: message.toObject(),
      });

      // Bump each recipient's cached unread count in a single bulk write, then
      // push the new value to their devices. O(1) writes regardless of group
      // size — replaces the previous one-countDocuments-per-recipient fan-out.
      const recipients = conversation.participants.filter((p) => p !== userId);
      await UserConversationState.incrementUnread(tenantId, recipients, conversationId, new Date());
      const unreadCounts = await UserConversationState.getUnreadCounts(tenantId, recipients, conversationId);
      for (const pid of recipients) {
        io.to(`${tenantId}::user::${pid}`).emit('unread:update', { conversationId, count: unreadCounts[pid] ?? 0 });
      }

      // Emit mention:received to each mentioned user's personal room and track count
      for (const mid of mentions) {
        io.to(`${tenantId}::user::${mid}`).emit('mention:received', {
          conversationId,
          messageId:  String(message._id),
          fromUserId: userId,
        });
        UserConversationState.incrementMentions(tenantId, mid, conversationId)
          .catch((e) => log.error({ err: e }, 'incrementMentions failed'));
      }

      if (typingConversations.has(conversationId)) {
        typingConversations.delete(conversationId);
        await typing.stop(tenantId, conversationId, userId);
        socket.to(roomName(tenantId, conversationId)).emit('typing:update', {
          conversationId, userId, isTyping: false,
        });
      }

      // Webhook — fire-and-forget, does not block the socket handler
      const presenceMap = await presence.getPresenceMap(tenantId, recipients);
      enqueueWebhook(tenantId, 'message.new', {
        message:    message.toObject(),
        sender:     { userId, online: true },
        recipients: recipients.map((pid) => ({ userId: pid, online: !!presenceMap[pid] })),
      }).catch((err) => log.error({ err }, 'Webhook enqueue failed'));

      // Link preview — async, does not block delivery; emits message:updated when done
      if (text) {
        fetchLinkPreviews(text).then(async (previews) => {
          if (!previews.length) return;
          await Message.findByIdAndUpdate(message._id, { $set: { linkPreviews: previews } });
          io.to(roomName(tenantId, conversationId)).emit('message:updated', {
            message: { ...message.toObject(), linkPreviews: previews },
          });
        }).catch((err) => log.error({ err }, 'Link preview fetch failed'));
      }
    }));

    // ── message:read ───────────────────────────────────────────────────────
    socket.on('message:read', wrapHandler(log, socket, 'message:read', async (payload) => {
      const { valid } = validatePayload(payload, ID_SCHEMA);
      if (!valid) return;
      const { conversationId } = payload;

      const markedIds = await Message.markConversationRead(tenantId, conversationId, userId);
      if (!markedIds.length) return;

      UserConversationState.resetMentions(tenantId, userId, conversationId)
        .catch((e) => log.error({ err: e }, 'resetMentions failed'));

      socket.to(roomName(tenantId, conversationId)).emit('message:read', {
        conversationId,
        userId,
        messageIds: markedIds,
        readAt:     new Date().toISOString(),
      });

      // Reconcile the cached unread count to ground truth. This is the anchor
      // that heals any drift in the incrementally-maintained counter: it's
      // normally 0, but recomputing covers the race where a new message lands
      // between markConversationRead and here.
      const remaining = await Message.countDocuments({
        tenantId,
        conversationId,
        senderId:        { $ne: userId },
        'readBy.userId': { $ne: userId },
        deleted:         false,
      });
      await UserConversationState.setUnread(tenantId, userId, conversationId, remaining);
      io.to(`${tenantId}::user::${userId}`).emit('unread:update', { conversationId, count: remaining });
    }));

    // ── message:ack ────────────────────────────────────────────────────────
    socket.on('message:ack', wrapHandler(log, socket, 'message:ack', async (payload) => {
      const { valid, error } = validatePayload(payload, ACK_SCHEMA);
      if (!valid) return socket.emit('error', { event: 'message:ack', code: CODES.INVALID_PAYLOAD, message: error });

      const { conversationId, messageId } = payload;
      const msg = await Message.findOne(
        { _id: messageId, tenantId, conversationId, deleted: false },
        { createdAt: 1 }
      ).lean();

      if (!msg) return;

      await UserConversationState.updateDelivered(tenantId, userId, conversationId, msg.createdAt);
    }));

    // ── typing:start ───────────────────────────────────────────────────────
    socket.on('typing:start', wrapHandler(log, socket, 'typing:start', async (payload) => {
      const { valid } = validatePayload(payload, ID_SCHEMA);
      if (!valid) return;

      const { conversationId } = payload;
      const typingRate = checkTypingRate(tenantId, userId);
      if (!typingRate.allowed) return;

      typingConversations.add(conversationId);
      await typing.start(tenantId, conversationId, userId);
      socket.to(roomName(tenantId, conversationId)).emit('typing:update', {
        conversationId, userId, isTyping: true,
      });
    }));

    // ── typing:stop ────────────────────────────────────────────────────────
    socket.on('typing:stop', wrapHandler(log, socket, 'typing:stop', async (payload) => {
      const { valid } = validatePayload(payload, ID_SCHEMA);
      if (!valid) return;

      const { conversationId } = payload;
      typingConversations.delete(conversationId);
      await typing.stop(tenantId, conversationId, userId);
      socket.to(roomName(tenantId, conversationId)).emit('typing:update', {
        conversationId, userId, isTyping: false,
      });
    }));

    // ── disconnect ─────────────────────────────────────────────────────────
    socket.on('disconnect', async () => {
      clearInterval(heartbeat);
      try {
        decrementConnections(tenantId);
        await presence.removeSocket(tenantId, userId, socket.id);

        for (const conversationId of typingConversations) {
          await typing.stop(tenantId, conversationId, userId);
          io.to(roomName(tenantId, conversationId)).emit('typing:update', {
            conversationId, userId, isTyping: false,
          });
        }
        typingConversations.clear();

        await typing.cleanup(tenantId, userId);

        const online = await presence.isOnline(tenantId, userId);
        if (!online) {
          joinedRooms.forEach((room) => {
            io.to(room).emit('presence:update', { userId, online: false });
          });

          // Notify all conversation partners the moment this user fully goes offline.
          Conversation.find({ tenantId, participants: userId }, 'participants').lean()
            .then((convs) => {
              const partners = [...new Set(convs.flatMap((c) => c.participants).filter((p) => p !== userId))];
              partners.forEach((pid) => {
                io.to(`${tenantId}::user::${pid}`).emit('user:presence:changed', { userId, online: false });
              });
            })
            .catch((e) => log.warn({ err: e }, 'user:presence:changed (offline) notify failed'));
        }
      } catch (err) {
        log.error({ err }, 'Disconnect cleanup error');
      }
    });
  });
}

module.exports = { initSocket, getIO, roomName };
