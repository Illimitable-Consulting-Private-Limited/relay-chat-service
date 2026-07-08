const jwt    = require('jsonwebtoken');
const crypto = require('crypto');
const config = require('../config');
const Tenant = require('../models/Tenant');
const { CODES } = require('../errors');

/**
 * Relay Auth — Two-Layer Verification
 *
 * Layer 1: Who is the app?
 *   The apiKey in the X-Relay-Api-Key header identifies the tenant.
 *   Relay looks up the tenant and loads their apiSecret.
 *
 * Layer 2: Who is the user?
 *   The JWT token (signed by the tenant's backend using their apiSecret)
 *   is verified against the tenant's apiSecret.
 *   This means each tenant's tokens are only valid for that tenant.
 *
 * On success:
 *   req.tenant = { id, name, apiKey, apiSecret }
 *   req.user   = { id, name, ...jwtClaims }
 */

// ─── HTTP middleware ──────────────────────────────────────────────────────────

async function authenticateHttp(req, res, next) {
  const apiKey = req.headers['x-relay-api-key'];
  if (!apiKey) {
    return res.status(401).json({ error: 'Missing X-Relay-Api-Key header.', code: CODES.MISSING_API_KEY });
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Missing Authorization header.', code: CODES.MISSING_TOKEN });
  }

  const tenant = await Tenant.findByApiKey(apiKey).catch(() => null);
  if (!tenant) {
    return res.status(401).json({ error: 'Invalid or inactive API key.', code: CODES.INVALID_API_KEY });
  }

  try {
    // Pin HS256 so a token can't dictate the verification algorithm.
    const payload  = jwt.verify(token, tenant.apiSecret, { algorithms: ['HS256'] });
    req.tenant = tenant;
    req.user   = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token.', code: CODES.INVALID_TOKEN });
  }
}

// ─── Tenant self-service middleware ──────────────────────────────────────────
// Authenticates using apiKey + apiSecret headers (not a user JWT).
// Used by /v1/account routes so tenants can manage their own record without
// involving the Relay operator's admin key.

async function authenticateTenant(req, res, next) {
  const apiKey    = req.headers['x-relay-api-key'];
  const apiSecret = req.headers['x-relay-api-secret'];

  if (!apiKey) {
    return res.status(401).json({ error: 'Missing X-Relay-Api-Key header.', code: CODES.MISSING_API_KEY });
  }
  if (!apiSecret) {
    return res.status(401).json({ error: 'Missing X-Relay-Api-Secret header.', code: CODES.MISSING_TOKEN });
  }

  // Look up by apiKey regardless of active status — inactive tenants can still view their account
  const tenant = await Tenant.findOne({ apiKey }).catch(() => null);
  if (!tenant) {
    return res.status(401).json({ error: 'Invalid API key.', code: CODES.INVALID_API_KEY });
  }

  // Constant-time comparison to prevent timing attacks on the secret
  const expected = Buffer.from(tenant.apiSecret, 'utf8');
  const provided  = Buffer.from(apiSecret,        'utf8');
  const valid = expected.length === provided.length &&
                crypto.timingSafeEqual(expected, provided);

  if (!valid) {
    return res.status(401).json({ error: 'Invalid API secret.', code: CODES.INVALID_API_KEY });
  }

  req.tenant = tenant;
  next();
}

// ─── Admin middleware (protects tenant management routes) ─────────────────────

function authenticateAdmin(req, res, next) {
  const key = req.headers['x-relay-admin-key'];
  if (!key || key !== config.adminKey) {
    return res.status(401).json({ error: 'Invalid admin key.', code: CODES.INVALID_ADMIN_KEY });
  }
  next();
}

// ─── Socket.io middleware ─────────────────────────────────────────────────────

async function authenticateSocket(socket, next) {
  const { token, apiKey } = socket.handshake.auth || {};

  if (!apiKey) return next(new Error(CODES.MISSING_API_KEY));
  if (!token)  return next(new Error(CODES.MISSING_TOKEN));

  const tenant = await Tenant.findByApiKey(apiKey).catch(() => null);
  if (!tenant) return next(new Error(CODES.INVALID_API_KEY));

  try {
    // Pin HS256 so a token can't dictate the verification algorithm.
    const payload  = jwt.verify(token, tenant.apiSecret, { algorithms: ['HS256'] });
    socket.tenant  = tenant;
    socket.user    = payload;
    next();
  } catch (err) {
    next(new Error(CODES.INVALID_TOKEN));
  }
}

module.exports = { authenticateHttp, authenticateAdmin, authenticateTenant, authenticateSocket };
