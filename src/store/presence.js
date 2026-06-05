const redis = require('../redis');

// ─── Key convention ───────────────────────────────────────────────────────────
// relay:presence:{tenantId}:{userId}  →  Redis Set of socketIds
// tenantId is a Relay-generated hex string (no colons); parsing is unambiguous.

function presenceKey(tenantId, userId) {
  return `relay:presence:${tenantId}:${userId}`;
}

// ─── In-memory fallback ───────────────────────────────────────────────────────
// Structure: Map<"tenantId:userId", Set<socketId>>
const mem = new Map();

function memKey(tenantId, userId) { return `${tenantId}:${userId}`; }

function memAdd(tenantId, userId, socketId) {
  const k = memKey(tenantId, userId);
  if (!mem.has(k)) mem.set(k, new Set());
  mem.get(k).add(socketId);
}

function memRemove(tenantId, userId, socketId) {
  const k = memKey(tenantId, userId);
  const s = mem.get(k);
  if (!s) return;
  s.delete(socketId);
  if (s.size === 0) mem.delete(k);
}

function memIsOnline(tenantId, userId) {
  const s = mem.get(memKey(tenantId, userId));
  return !!s && s.size > 0;
}

function memGetPresenceMap(tenantId, userIds) {
  const map = {};
  userIds.forEach((uid) => { map[uid] = memIsOnline(tenantId, uid); });
  return map;
}

// ─── Redis implementation ─────────────────────────────────────────────────────

async function redisAdd(tenantId, userId, socketId) {
  await redis.getPub().sadd(presenceKey(tenantId, userId), socketId);
}

async function redisRemove(tenantId, userId, socketId) {
  await redis.getPub().srem(presenceKey(tenantId, userId), socketId);
}

async function redisIsOnline(tenantId, userId) {
  const count = await redis.getPub().scard(presenceKey(tenantId, userId));
  return count > 0;
}

async function redisGetPresenceMap(tenantId, userIds) {
  if (userIds.length === 0) return {};
  const pipeline = redis.getPub().pipeline();
  userIds.forEach((uid) => pipeline.scard(presenceKey(tenantId, uid)));
  const results = await pipeline.exec();
  const map = {};
  userIds.forEach((uid, i) => { map[uid] = (results[i][1] || 0) > 0; });
  return map;
}

// ─── Unified exports ──────────────────────────────────────────────────────────

async function addSocket(tenantId, userId, socketId) {
  if (redis.isEnabled()) return redisAdd(tenantId, userId, socketId);
  memAdd(tenantId, userId, socketId);
}

async function removeSocket(tenantId, userId, socketId) {
  if (redis.isEnabled()) return redisRemove(tenantId, userId, socketId);
  memRemove(tenantId, userId, socketId);
}

async function isOnline(tenantId, userId) {
  if (redis.isEnabled()) return redisIsOnline(tenantId, userId);
  return memIsOnline(tenantId, userId);
}

// Returns { [userId]: boolean } for all supplied userIds in one round-trip.
async function getPresenceMap(tenantId, userIds) {
  if (redis.isEnabled()) return redisGetPresenceMap(tenantId, userIds);
  return memGetPresenceMap(tenantId, userIds);
}

module.exports = { addSocket, removeSocket, isOnline, getPresenceMap };
