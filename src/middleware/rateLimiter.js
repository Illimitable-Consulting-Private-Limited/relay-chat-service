const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const config                        = require('../config');

// ─── REST rate limiters ───────────────────────────────────────────────────────

// Chat API: keyed by tenant API key so limits apply per-tenant, not per-IP.
// Falls back to the built-in ipKeyGenerator (IPv6-safe) when no key header is present.
exports.chatApiLimiter = rateLimit({
  windowMs: config.rateLimit.restWindowMs,
  max:      config.rateLimit.restMax,
  keyGenerator: (req, res) => req.headers['x-relay-api-key'] || ipKeyGenerator(req, res),
  standardHeaders: true,
  legacyHeaders:   false,
  handler: (req, res) => {
    res.status(429).set('Retry-After', Math.ceil(config.rateLimit.restWindowMs / 1000)).json({
      error: 'Too many requests.',
      code:  'RATE_LIMITED',
    });
  },
});

// Admin API: keyed by IP — use the built-in ipKeyGenerator for IPv6 safety.
exports.adminLimiter = rateLimit({
  windowMs: config.rateLimit.restWindowMs,
  max:      config.rateLimit.adminMax,
  standardHeaders: true,
  legacyHeaders:   false,
  handler: (req, res) => {
    res.status(429).set('Retry-After', Math.ceil(config.rateLimit.restWindowMs / 1000)).json({
      error: 'Too many requests.',
      code:  'RATE_LIMITED',
    });
  },
});

// ─── Socket event rate limiters (sliding window) ─────────────────────────────
// Each store is: Map<key, number[]> — array of timestamps within the window.
// Stored in process memory; for multi-process, move to Redis.

const messageStore = new Map();
const typingStore  = new Map();

function pruneWindow(store, key, windowMs) {
  const now    = Date.now();
  const cutoff = now - windowMs;
  const times  = (store.get(key) || []).filter((t) => t > cutoff);
  store.set(key, times);
  return times;
}

// Periodically clean up entries for users who have been idle longer than the window.
// Prevents the maps from growing unbounded over days of uptime.
setInterval(() => {
  const msgCutoff    = Date.now() - config.rateLimit.msgWindowMs;
  const typingCutoff = Date.now() - config.rateLimit.typingWindowMs;

  for (const [k, times] of messageStore) {
    if (!times.length || times[times.length - 1] < msgCutoff) messageStore.delete(k);
  }
  for (const [k, times] of typingStore) {
    if (!times.length || times[times.length - 1] < typingCutoff) typingStore.delete(k);
  }
}, 60_000).unref();

// Returns { allowed: boolean, retryAfter: number (seconds) }
function checkRate(store, key, windowMs, max) {
  const times = pruneWindow(store, key, windowMs);
  if (times.length >= max) {
    const oldest     = times[0];
    const retryAfter = Math.ceil((oldest + windowMs - Date.now()) / 1000);
    return { allowed: false, retryAfter: Math.max(retryAfter, 1) };
  }
  times.push(Date.now());
  return { allowed: true, retryAfter: 0 };
}

exports.checkMessageRate = (tenantId, userId) =>
  checkRate(messageStore, `${tenantId}:${userId}`, config.rateLimit.msgWindowMs, config.rateLimit.msgMax);

exports.checkTypingRate = (tenantId, userId) =>
  checkRate(typingStore, `${tenantId}:${userId}`, config.rateLimit.typingWindowMs, config.rateLimit.typingMax);

// ─── Connection limiter ───────────────────────────────────────────────────────
// Tracks live socket count per tenant.
const connectionCounts = new Map();

exports.getConnectionCount = (tenantId) => connectionCounts.get(tenantId) || 0;

exports.incrementConnections = (tenantId) => {
  connectionCounts.set(tenantId, (connectionCounts.get(tenantId) || 0) + 1);
};

exports.decrementConnections = (tenantId) => {
  const current = connectionCounts.get(tenantId) || 0;
  const next    = Math.max(0, current - 1);
  if (next === 0) connectionCounts.delete(tenantId);
  else connectionCounts.set(tenantId, next);
};
