const jwt    = require('jsonwebtoken');
const http   = require('http');
const { Server } = require('socket.io');
const mongoose   = require('mongoose');
const Tenant     = require('../src/models/Tenant');
const { app }    = require('../src/server');
const { initSocket } = require('../src/socket');

const ADMIN_KEY = 'test_admin_key';

// ── JWT helpers ───────────────────────────────────────────────────────────────

function signToken(userId, userName, apiSecret, opts = {}) {
  return jwt.sign({ id: userId, name: userName }, apiSecret, { expiresIn: '1h', ...opts });
}

// ── Header factories ──────────────────────────────────────────────────────────

function adminHeaders(extra = {}) {
  return { 'X-Relay-Admin-Key': ADMIN_KEY, ...extra };
}

function tenantHeaders(apiKey, apiSecret, extra = {}) {
  return { 'X-Relay-Api-Key': apiKey, 'X-Relay-Api-Secret': apiSecret, ...extra };
}

function chatHeaders(apiKey, token, extra = {}) {
  return { 'X-Relay-Api-Key': apiKey, Authorization: `Bearer ${token}`, ...extra };
}

// ── Tenant factory ────────────────────────────────────────────────────────────

async function createTenant(name = 'Test App', allowedOrigins = []) {
  return Tenant.provision(name, allowedOrigins);
}

// ── Socket.io server lifecycle ────────────────────────────────────────────────
// REST tests use supertest(app) directly (no real server needed).
// Socket tests need a real http server — call startSocketServer() / stopSocketServer().

let _ioServer = null;
let _httpServer = null;

async function startSocketServer() {
  _httpServer = http.createServer(app);
  _ioServer   = new Server(_httpServer, { cors: { origin: '*' } });
  await initSocket(_ioServer);
  await new Promise((resolve) => _httpServer.listen(0, resolve));
  return {
    port: _httpServer.address().port,
    io:   _ioServer,
  };
}

async function stopSocketServer() {
  if (_ioServer)   { _ioServer.close(); _ioServer = null; }
  if (_httpServer) {
    await new Promise((resolve) => _httpServer.close(resolve));
    _httpServer = null;
  }
}

// ── DB helpers ────────────────────────────────────────────────────────────────

async function connectDb() {
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(process.env.MONGODB_URI);
  }
}

async function clearDb() {
  const cols = mongoose.connection.collections;
  await Promise.all(Object.values(cols).map((c) => c.deleteMany({})));
}

async function disconnectDb() {
  await mongoose.disconnect();
}

module.exports = {
  signToken,
  adminHeaders,
  tenantHeaders,
  chatHeaders,
  createTenant,
  startSocketServer,
  stopSocketServer,
  connectDb,
  clearDb,
  disconnectDb,
};
