const redis = require('../redis');

// ─── Key convention ───────────────────────────────────────────────────────────
// relay:presence:{tenantId}:{userId}  →  Redis Sorted Set
//   member: socketId
//   score:  Unix timestamp (seconds) at which this entry expires
//
// Using a sorted set instead of a plain Set lets us detect stale entries left
// behind by a process crash. A socket is considered alive if its score >= now.
// Entries with scores in the past are ghosts from crashed processes and are
// pruned opportunistically on add/remove.

const PRESENCE_TTL_S = 75; // 2.5 × the 30 s heartbeat interval in socket/index.js

function presenceKey(tenantId, userId) {
  return `relay:presence:${tenantId}:${userId}`;
}

function nowS()     { return Math.floor(Date.now() / 1000); }
function expiryS()  { return nowS() + PRESENCE_TTL_S; }

// ─── In-memory fallback ───────────────────────────────────────────────────────
// Process crashes reset memory, so stale-socket cleanup is not needed here.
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

// ─── Redis sorted-set implementation ─────────────────────────────────────────

async function redisAdd(tenantId, userId, socketId) {
  const key = presenceKey(tenantId, userId);
  const now = nowS();
  const pipeline = redis.getPub().pipeline();
  pipeline.zremrangebyscore(key, '-inf', now - 1); // prune crashed-process ghosts
  pipeline.zadd(key, expiryS(), socketId);
  await pipeline.exec();
}

async function redisRemove(tenantId, userId, socketId) {
  const key = presenceKey(tenantId, userId);
  const now = nowS();
  const pipeline = redis.getPub().pipeline();
  pipeline.zrem(key, socketId);
  pipeline.zremrangebyscore(key, '-inf', now - 1); // prune any other ghosts while we're here
  await pipeline.exec();
}

// Refresh the expiry score for an existing socket — called on heartbeat.
async function redisRefresh(tenantId, userId, socketId) {
  await redis.getPub().zadd(presenceKey(tenantId, userId), expiryS(), socketId);
}

async function redisIsOnline(tenantId, userId) {
  const count = await redis.getPub().zcount(presenceKey(tenantId, userId), nowS(), '+inf');
  return count > 0;
}

async function redisGetPresenceMap(tenantId, userIds) {
  if (userIds.length === 0) return {};
  const now = nowS();
  const pipeline = redis.getPub().pipeline();
  userIds.forEach((uid) => pipeline.zcount(presenceKey(tenantId, uid), now, '+inf'));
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

// Refresh the TTL for a socket — no-op in memory since crashes clear it anyway.
async function refreshSocket(tenantId, userId, socketId) {
  if (redis.isEnabled()) return redisRefresh(tenantId, userId, socketId);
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

module.exports = { addSocket, removeSocket, refreshSocket, isOnline, getPresenceMap };
