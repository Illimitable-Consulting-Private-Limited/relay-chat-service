const express      = require('express');
const crypto       = require('crypto');
const Message      = require('../models/Message');
const UserActivity = require('../models/UserActivity');
const { sanitizeText, validate } = require('../middleware/validate');
const { getConnectionCount }     = require('../middleware/rateLimiter');
const { bustOrigins, normalizeOrigins } = require('../middleware/corsOrigin');
const { VALID_EVENTS }           = require('../webhooks');
const { CODES } = require('../errors');

const router = express.Router();

/**
 * All routes here have req.tenant set by the authenticateTenant middleware
 * mounted in server.js. Authentication is via apiKey + apiSecret headers,
 * not a user JWT — these are tenant management operations.
 */

/**
 * GET /v1/account
 * Returns the tenant's own record (no apiSecret).
 */
router.get('/', (req, res) => {
  const { _id, name, apiKey, active, allowedOrigins, createdAt, updatedAt } = req.tenant;
  res.json({ tenant: { id: _id, name, apiKey, active, allowedOrigins, createdAt, updatedAt } });
});

/**
 * PATCH /v1/account
 * Update the tenant's app name and/or allowed CORS origins.
 * Body: { name?: string, allowedOrigins?: string[] }
 *
 * allowedOrigins — the list of browser origins (scheme://host[:port]) that
 * Relay will accept cross-origin requests from for this tenant.  Replaces the
 * current list.  Pass [] to remove all tenant-specific origins.
 * Origins are normalised to scheme://host[:port] (path and query stripped).
 */
router.patch('/', validate({
  name:           { type: 'string', notBlank: true, maxLength: 200 },
  allowedOrigins: { type: 'array',  maxItems: 20, itemType: 'string', maxItemLength: 2048 },
}), async (req, res) => {
  const { name, allowedOrigins } = req.body;

  if (name === undefined && allowedOrigins === undefined) {
    return res.status(400).json({ error: 'Provide name and/or allowedOrigins.', code: CODES.INVALID_REQUEST });
  }

  let normalizedOrigins;
  if (allowedOrigins !== undefined) {
    const { normalized, error } = normalizeOrigins(allowedOrigins);
    if (error) return res.status(400).json({ error, code: CODES.VALIDATION_ERROR });
    normalizedOrigins = normalized;
  }

  try {
    const oldOrigins = req.tenant.allowedOrigins ? [...req.tenant.allowedOrigins] : [];

    if (name !== undefined)             req.tenant.name           = sanitizeText(name.trim());
    if (normalizedOrigins !== undefined) req.tenant.allowedOrigins = normalizedOrigins;

    await req.tenant.save();

    if (normalizedOrigins !== undefined) {
      bustOrigins([...oldOrigins, ...normalizedOrigins]);
    }

    const { _id, name: n, apiKey, active, allowedOrigins: ao, createdAt, updatedAt } = req.tenant;
    res.json({ tenant: { id: _id, name: n, apiKey, active, allowedOrigins: ao, createdAt, updatedAt } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update account.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/account/usage
 * Returns usage metrics for the authenticated tenant over the last 30 days:
 *   mau              — monthly active users (unique users seen in the rolling window)
 *   totalMessages30d — total non-deleted messages sent in the last 30 days
 *   messageVolume    — per-day message counts { 'YYYY-MM-DD': count }
 *   activeConnections — current live socket connections (per-process in single-process mode)
 */
router.get('/usage', async (req, res) => {
  const tenantId = req.tenant.apiKey;
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  try {
    const [mau, messagesByDay] = await Promise.all([
      UserActivity.countDocuments({ tenantId, lastSeen: { $gte: since30d } }),
      Message.aggregate([
        {
          $match: {
            tenantId,
            createdAt: { $gte: since30d },
            deleted:   false,
          },
        },
        {
          $group: {
            _id:   { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const messageVolume = {};
    let totalMessages30d = 0;
    for (const { _id, count } of messagesByDay) {
      messageVolume[_id] = count;
      totalMessages30d  += count;
    }

    res.json({
      usage: {
        mau,
        totalMessages30d,
        messageVolume,
        activeConnections: getConnectionCount(tenantId),
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch usage.', code: CODES.INTERNAL_ERROR });
  }
});

// ── Webhook helpers ───────────────────────────────────────────────────────────

function parseWebhookUrl(url) {
  try {
    const p = new URL(url);
    if (!['http:', 'https:'].includes(p.protocol)) return null;
    return p;
  } catch {
    return null;
  }
}

function validateEvents(events) {
  return events.filter((e) => !VALID_EVENTS.includes(e));
}

/**
 * POST /v1/account/webhook
 * Register (or replace) the tenant's webhook.
 * Generates a new HMAC signing secret — returned only in this response.
 *
 * Body: { url: string, events: string[] }
 *
 * ⚠️  The secret is returned ONLY here. Store it; it cannot be retrieved again.
 *     Rotate by DELETE-ing and re-POST-ing.
 */
router.post('/webhook', validate({
  url:    { type: 'string', required: true, notBlank: true, maxLength: 2048 },
  events: { type: 'array',  required: true, minItems: 1, maxItems: 20,
            itemType: 'string', maxItemLength: 50 },
}), async (req, res) => {
  const { url, events } = req.body;

  if (!parseWebhookUrl(url)) {
    return res.status(400).json({ error: 'url must be a valid http or https URL.', code: CODES.VALIDATION_ERROR });
  }

  const invalid = validateEvents(events);
  if (invalid.length > 0) {
    return res.status(400).json({
      error:   `Invalid event type(s): ${invalid.join(', ')}. Allowed: ${VALID_EVENTS.join(', ')}.`,
      code:    CODES.VALIDATION_ERROR,
    });
  }

  try {
    const secret = crypto.randomBytes(32).toString('hex');
    req.tenant.webhook = { url, secret, events };
    await req.tenant.save();
    res.status(201).json({ webhook: { url, secret, events } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to register webhook.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * PATCH /v1/account/webhook
 * Update the webhook URL and/or subscribed events without rotating the secret.
 *
 * Body: { url?: string, events?: string[] }
 */
router.patch('/webhook', validate({
  url:    { type: 'string', notBlank: true, maxLength: 2048 },
  events: { type: 'array',  minItems: 1, maxItems: 20,
            itemType: 'string', maxItemLength: 50 },
}), async (req, res) => {
  if (!req.tenant.webhook?.url) {
    return res.status(404).json({ error: 'No webhook configured. Use POST to register one.', code: CODES.NOT_FOUND });
  }

  const { url, events } = req.body;
  if (url === undefined && events === undefined) {
    return res.status(400).json({ error: 'Provide url and/or events to update.', code: CODES.INVALID_REQUEST });
  }

  if (url !== undefined) {
    if (!parseWebhookUrl(url)) {
      return res.status(400).json({ error: 'url must be a valid http or https URL.', code: CODES.VALIDATION_ERROR });
    }
    req.tenant.webhook.url = url;
  }

  if (events !== undefined) {
    const invalid = validateEvents(events);
    if (invalid.length > 0) {
      return res.status(400).json({
        error: `Invalid event type(s): ${invalid.join(', ')}. Allowed: ${VALID_EVENTS.join(', ')}.`,
        code:  CODES.VALIDATION_ERROR,
      });
    }
    req.tenant.webhook.events = events;
  }

  try {
    req.tenant.markModified('webhook');
    await req.tenant.save();
    const { url: wUrl, events: wEvents } = req.tenant.webhook;
    res.json({ webhook: { url: wUrl, events: wEvents } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update webhook.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/account/webhook
 * Returns the current webhook config. The signing secret is never returned here.
 */
router.get('/webhook', (req, res) => {
  if (!req.tenant.webhook?.url) {
    return res.status(404).json({ error: 'No webhook configured.', code: CODES.NOT_FOUND });
  }
  const { url, events } = req.tenant.webhook;
  res.json({ webhook: { url, events } });
});

/**
 * DELETE /v1/account/webhook
 * Removes the webhook config. No more deliveries will be attempted.
 */
router.delete('/webhook', async (req, res) => {
  if (!req.tenant.webhook?.url) {
    return res.status(404).json({ error: 'No webhook configured.', code: CODES.NOT_FOUND });
  }
  try {
    req.tenant.webhook = { url: null, secret: null, events: [] };
    req.tenant.markModified('webhook');
    await req.tenant.save();
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete webhook.', code: CODES.INTERNAL_ERROR });
  }
});

// ── Storage config ────────────────────────────────────────────────────────────

const VALID_BACKENDS = ['local', 's3'];

/**
 * POST /v1/account/storage
 * Configure the file storage backend for this tenant.
 * For 's3', supply bucket + region + credentials.
 * For 'local', no extra fields are required (uses Relay's filesystem).
 *
 * Body: {
 *   backend:           'local' | 's3'
 *   s3Bucket?:         string
 *   s3Region?:         string
 *   s3Endpoint?:       string   (MinIO / R2 / custom — optional)
 *   s3AccessKeyId?:    string
 *   s3SecretAccessKey?:string   (stored in DB — secure your MongoDB)
 *   s3PublicUrlPrefix?:string   (CDN / vanity domain — optional)
 * }
 */
router.post('/storage', validate({
  backend:           { type: 'string', required: true, notBlank: true, maxLength: 10 },
  s3Bucket:          { type: 'string', notBlank: true, maxLength: 128 },
  s3Region:          { type: 'string', notBlank: true, maxLength: 64  },
  s3Endpoint:        { type: 'string', notBlank: true, maxLength: 512 },
  s3AccessKeyId:     { type: 'string', notBlank: true, maxLength: 256 },
  s3SecretAccessKey: { type: 'string', notBlank: true, maxLength: 512 },
  s3PublicUrlPrefix: { type: 'string', notBlank: true, maxLength: 512 },
}), async (req, res) => {
  const { backend, s3Bucket, s3Region, s3Endpoint,
          s3AccessKeyId, s3SecretAccessKey, s3PublicUrlPrefix } = req.body;

  if (!VALID_BACKENDS.includes(backend)) {
    return res.status(400).json({
      error: `backend must be one of: ${VALID_BACKENDS.join(', ')}.`,
      code:  CODES.VALIDATION_ERROR,
    });
  }

  if (backend === 's3') {
    const missing = ['s3Bucket', 's3AccessKeyId', 's3SecretAccessKey']
      .filter((k) => !req.body[k]);
    if (missing.length) {
      return res.status(400).json({
        error: `s3 backend requires: ${missing.join(', ')}.`,
        code:  CODES.VALIDATION_ERROR,
      });
    }
  }

  try {
    req.tenant.storage = {
      backend,
      s3Bucket:          s3Bucket          || null,
      s3Region:          s3Region          || null,
      s3Endpoint:        s3Endpoint        || null,
      s3AccessKeyId:     s3AccessKeyId     || null,
      s3SecretAccessKey: s3SecretAccessKey || null,
      s3PublicUrlPrefix: s3PublicUrlPrefix || null,
    };
    req.tenant.markModified('storage');
    await req.tenant.save();
    res.json({ storage: safeStorage(req.tenant.storage) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update storage config.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/account/storage
 * View the current storage config.
 * s3SecretAccessKey is never returned.
 */
router.get('/storage', (req, res) => {
  res.json({ storage: safeStorage(req.tenant.storage) });
});

/**
 * DELETE /v1/account/storage
 * Reset to local storage (the default).
 */
router.delete('/storage', async (req, res) => {
  try {
    req.tenant.storage = { backend: 'local' };
    req.tenant.markModified('storage');
    await req.tenant.save();
    res.json({ storage: safeStorage(req.tenant.storage) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reset storage config.', code: CODES.INTERNAL_ERROR });
  }
});

function safeStorage(storage) {
  if (!storage) return { backend: 'local' };
  const { s3SecretAccessKey: _omit, ...safe } = storage.toObject ? storage.toObject() : storage;
  return safe;
}

module.exports = router;
