const redis = require('../redis');

// ─── Key convention ───────────────────────────────────────────────────────────
// relay:status:{tenantId}:{userId}  →  Redis string ('online' | 'busy' | 'away')
// No TTL — status is user-controlled and persists until explicitly changed.

const VALID_STATUSES = ['online', 'busy', 'away'];
const DEFAULT_STATUS = 'online';

function statusKey(tenantId, userId) {
  return `relay:status:${tenantId}:${userId}`;
}

// ─── In-memory fallback ───────────────────────────────────────────────────────
const mem = new Map();

function memKey(tenantId, userId) { return `${tenantId}:${userId}`; }

// ─── Redis implementation ─────────────────────────────────────────────────────

async function redisGet(tenantId, userId) {
  const val = await redis.getPub().get(statusKey(tenantId, userId));
  return val || DEFAULT_STATUS;
}

async function redisSet(tenantId, userId, status) {
  await redis.getPub().set(statusKey(tenantId, userId), status);
}

async function redisGetMap(tenantId, userIds) {
  if (userIds.length === 0) return {};
  const pipeline = redis.getPub().pipeline();
  userIds.forEach((uid) => pipeline.get(statusKey(tenantId, uid)));
  const results = await pipeline.exec();
  const map = {};
  userIds.forEach((uid, i) => { map[uid] = results[i][1] || DEFAULT_STATUS; });
  return map;
}

// ─── Unified exports ──────────────────────────────────────────────────────────

async function getStatus(tenantId, userId) {
  if (redis.isEnabled()) return redisGet(tenantId, userId);
  return mem.get(memKey(tenantId, userId)) || DEFAULT_STATUS;
}

async function setStatus(tenantId, userId, status) {
  if (redis.isEnabled()) return redisSet(tenantId, userId, status);
  mem.set(memKey(tenantId, userId), status);
}

// Returns { [userId]: string } for all supplied userIds in one round-trip.
async function getStatusMap(tenantId, userIds) {
  if (userIds.length === 0) return {};
  if (redis.isEnabled()) return redisGetMap(tenantId, userIds);
  const map = {};
  userIds.forEach((uid) => { map[uid] = mem.get(memKey(tenantId, uid)) || DEFAULT_STATUS; });
  return map;
}

module.exports = { VALID_STATUSES, DEFAULT_STATUS, getStatus, setStatus, getStatusMap };
