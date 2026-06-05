const redis  = require('../redis');
const logger = require('../logger');

const TYPING_TTL_S = 5;
const KEY_PREFIX   = 'relay:typing:';

// ─── Key convention ───────────────────────────────────────────────────────────
// relay:typing:{tenantId}:{conversationId}:{userId}
//
// tenantId is a Relay-generated hex string (no colons).
// conversationId is a MongoDB ObjectId hex string (no colons).
// userId may contain colons — we join the remainder back when parsing.

function typingKey(tenantId, conversationId, userId) {
  return `${KEY_PREFIX}${tenantId}:${conversationId}:${userId}`;
}

// Inverse: parse a raw expired key back into its components.
// Safe because tenantId and conversationId are guaranteed colon-free.
function parseTypingKey(raw) {
  if (!raw.startsWith(KEY_PREFIX)) return null;
  const rest  = raw.slice(KEY_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length < 3) return null;
  return {
    tenantId:       parts[0],
    conversationId: parts[1],
    userId:         parts.slice(2).join(':'),
  };
}

// ─── In-memory fallback ───────────────────────────────────────────────────────
const timers = new Map();
let _onExpire = null;

function memStart(tenantId, conversationId, userId) {
  const k = typingKey(tenantId, conversationId, userId);
  if (timers.has(k)) clearTimeout(timers.get(k));
  timers.set(k, setTimeout(() => {
    timers.delete(k);
    if (_onExpire) _onExpire(tenantId, conversationId, userId);
  }, TYPING_TTL_S * 1000));
}

function memStop(tenantId, conversationId, userId) {
  const k = typingKey(tenantId, conversationId, userId);
  if (timers.has(k)) {
    clearTimeout(timers.get(k));
    timers.delete(k);
  }
}

function memCleanup(tenantId, userId) {
  for (const k of [...timers.keys()]) {
    if (k.startsWith(`${KEY_PREFIX}${tenantId}:`) && k.endsWith(`:${userId}`)) {
      clearTimeout(timers.get(k));
      timers.delete(k);
    }
  }
}

// ─── Redis implementation ─────────────────────────────────────────────────────

async function redisStart(tenantId, conversationId, userId) {
  await redis.getPub().set(typingKey(tenantId, conversationId, userId), '1', 'EX', TYPING_TTL_S);
}

async function redisStop(tenantId, conversationId, userId) {
  await redis.getPub().del(typingKey(tenantId, conversationId, userId));
}

// ─── Init ─────────────────────────────────────────────────────────────────────
// Must be called once after Redis is connected.
// onExpire(tenantId, conversationId, userId) is called when a typing key expires
// naturally (no explicit stop was sent), allowing the caller to broadcast
// typing:update { isTyping: false } to the room.

async function init(onExpire) {
  _onExpire = onExpire;

  if (!redis.isEnabled()) return;

  // Enable keyevent notifications for expire events.
  // This is idempotent — safe to call on every startup.
  // If CONFIG is disabled (e.g. managed Redis without CONFIG permission),
  // auto-broadcast on expiry won't work but explicit stop still will.
  try {
    await redis.getPub().config('set', 'notify-keyspace-events', 'Ex');
    logger.info('Redis keyspace notifications enabled (Ex)');
  } catch (err) {
    logger.warn(
      'Could not set notify-keyspace-events — set it manually: ' +
      '`CONFIG SET notify-keyspace-events Ex`. Typing auto-expiry broadcast disabled.'
    );
  }

  const sub = redis.getSub();
  await sub.psubscribe('__keyevent@*__:expired');

  sub.on('pmessage', (_pattern, _channel, message) => {
    const parsed = parseTypingKey(message);
    if (!parsed) return;
    onExpire(parsed.tenantId, parsed.conversationId, parsed.userId);
  });
}

// ─── Unified exports ──────────────────────────────────────────────────────────

async function start(tenantId, conversationId, userId) {
  if (redis.isEnabled()) return redisStart(tenantId, conversationId, userId);
  memStart(tenantId, conversationId, userId);
}

async function stop(tenantId, conversationId, userId) {
  if (redis.isEnabled()) return redisStop(tenantId, conversationId, userId);
  memStop(tenantId, conversationId, userId);
}

// Removes all in-memory typing timers for a user (called on disconnect in memory mode).
// In Redis mode, the per-socket typingConversations Set in socket/index.js handles cleanup.
async function cleanup(tenantId, userId) {
  if (!redis.isEnabled()) memCleanup(tenantId, userId);
}

module.exports = { init, start, stop, cleanup };
