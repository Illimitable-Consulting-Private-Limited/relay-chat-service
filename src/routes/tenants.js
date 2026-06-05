const express               = require('express');
const Tenant                = require('../models/Tenant');
const { bustOrigins, normalizeOrigins } = require('../middleware/corsOrigin');
const Message               = require('../models/Message');
const Conversation          = require('../models/Conversation');
const UserConversationState = require('../models/UserConversationState');
const UserActivity          = require('../models/UserActivity');
const WebhookDelivery       = require('../models/WebhookDelivery');
const { sanitizeText, validate, validateObjectId } = require('../middleware/validate');
const { getConnectionCount } = require('../middleware/rateLimiter');
const { getIO }  = require('../socket');
const { CODES }  = require('../errors');

const router = express.Router();

/**
 * POST /v1/tenants
 * Provisions a new tenant (application) on this Relay deployment.
 * Protected by X-Relay-Admin-Key — only the Relay operator can call this.
 *
 * Body: { name: string }
 *
 * Response: { tenant: { id, name, apiKey, apiSecret, createdAt } }
 *
 * ⚠️  The apiSecret is returned ONLY in this response.
 *     Store it securely — it cannot be retrieved again.
 *     The tenant's backend will use it to sign user JWTs.
 */
router.post('/', validate({
  name:           { type: 'string', required: true, notBlank: true, maxLength: 200 },
  allowedOrigins: { type: 'array',  maxItems: 20, itemType: 'string', maxItemLength: 2048 },
}), async (req, res) => {
  const { name, allowedOrigins } = req.body;

  let normalizedOrigins = [];
  if (allowedOrigins !== undefined) {
    const { normalized, error } = normalizeOrigins(allowedOrigins);
    if (error) return res.status(400).json({ error, code: CODES.VALIDATION_ERROR });
    normalizedOrigins = normalized;
  }

  try {
    const tenant = await Tenant.provision(sanitizeText(name.trim()), normalizedOrigins);
    res.status(201).json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'POST /tenants failed');
    res.status(500).json({ error: 'Failed to provision tenant.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/tenants
 * Lists all tenants (name, apiKey, status — no secrets).
 */
router.get('/', async (req, res) => {
  try {
    const tenants = await Tenant.find({}, '-apiSecret').sort({ createdAt: -1 });
    res.json({ tenants });
  } catch (err) {
    req.log.error({ err }, 'GET /tenants failed');
    res.status(500).json({ error: 'Failed to fetch tenants.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/tenants/:id
 * Returns a single tenant's details (no secret).
 */
router.get('/:id', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id, '-apiSecret');
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    res.json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'GET /tenants/:id failed');
    res.status(500).json({ error: 'Failed to fetch tenant.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * PATCH /v1/tenants/:id
 * Update a tenant's name or active status.
 * Use active: false to disable a tenant without deleting their data.
 *
 * Body: { name?: string, active?: boolean }
 */
router.patch('/:id', validateObjectId(), validate({
  name:           { type: 'string',  notBlank: true, maxLength: 200 },
  active:         { type: 'boolean' },
  allowedOrigins: { type: 'array',   maxItems: 20, itemType: 'string', maxItemLength: 2048 },
}), async (req, res) => {
  const { name, active, allowedOrigins } = req.body;
  const update = {};

  if (name   !== undefined) update.name   = sanitizeText(name.trim());
  if (active !== undefined) update.active = Boolean(active);

  let normalizedOrigins;
  if (allowedOrigins !== undefined) {
    const { normalized, error } = normalizeOrigins(allowedOrigins);
    if (error) return res.status(400).json({ error, code: CODES.VALIDATION_ERROR });
    normalizedOrigins = normalized;
    update.allowedOrigins = normalizedOrigins;
  }

  if (!Object.keys(update).length) {
    return res.status(400).json({ error: 'Nothing to update.', code: CODES.INVALID_REQUEST });
  }

  try {
    const existing = allowedOrigins !== undefined
      ? await Tenant.findById(req.params.id, 'allowedOrigins')
      : null;

    const tenant = await Tenant.findByIdAndUpdate(
      req.params.id,
      update,
      { new: true, select: '-apiSecret' }
    );
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });

    if (existing) bustOrigins([...(existing.allowedOrigins || []), ...(normalizedOrigins || [])]);

    res.json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'PATCH /tenants/:id failed');
    res.status(500).json({ error: 'Failed to update tenant.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * GET /v1/tenants/:id/usage
 * Returns usage metrics for a specific tenant (admin only).
 * Mirrors GET /v1/account/usage but callable by the Relay operator for any tenant.
 */
router.get('/:id/usage', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });

    const tenantId = tenant.apiKey;
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [mau, messagesByDay] = await Promise.all([
      UserActivity.countDocuments({ tenantId, lastSeen: { $gte: since30d } }),
      Message.aggregate([
        {
          $match: { tenantId, createdAt: { $gte: since30d }, deleted: false },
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
        tenantId:          String(tenant._id),
        mau,
        totalMessages30d,
        messageVolume,
        activeConnections: getConnectionCount(tenantId),
      },
    });
  } catch (err) {
    req.log.error({ err }, 'GET /tenants/:id/usage failed');
    res.status(500).json({ error: 'Failed to fetch usage.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * DELETE /v1/tenants/:id
 * Permanently deletes a tenant and all their data (GDPR hard delete).
 *
 * Order of operations:
 *   1. Verify tenant exists and capture audit metadata
 *   2. Disconnect all active sockets for the tenant gracefully
 *   3. Delete Messages, Conversations, UserConversationState, UserActivity
 *   4. Delete the Tenant record
 *   5. Log the deletion event with counts for audit trail
 */
router.delete('/:id', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });

    const tenantId   = tenant.apiKey;
    const tenantName = tenant.name;

    // Disconnect all active sockets before deleting data
    const io = getIO();
    if (io) {
      await io.in(`${tenantId}::tenant`).disconnectSockets(true);
    }

    // Hard-delete all tenant data in parallel
    const [messages, conversations, states, activity] = await Promise.all([
      Message.deleteMany({ tenantId }),
      Conversation.deleteMany({ tenantId }),
      UserConversationState.deleteMany({ tenantId }),
      UserActivity.deleteMany({ tenantId }),
      WebhookDelivery.deleteMany({ tenantId }),
    ]);

    await tenant.deleteOne();

    req.log.info(
      {
        deletedTenantId:   String(tenant._id),
        deletedTenantName: tenantName,
        deletedTenantKey:  tenantId,
        deletedAt:         new Date().toISOString(),
        deletedCounts: {
          messages:      messages.deletedCount,
          conversations: conversations.deletedCount,
          states:        states.deletedCount,
          activity:      activity.deletedCount,
        },
      },
      'Tenant permanently deleted'
    );

    res.json({
      deleted: true,
      id:      String(tenant._id),
      name:    tenantName,
      deletedCounts: {
        messages:      messages.deletedCount,
        conversations: conversations.deletedCount,
      },
    });
  } catch (err) {
    req.log.error({ err }, 'DELETE /tenants/:id failed');
    res.status(500).json({ error: 'Failed to delete tenant.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * POST /v1/tenants/:id/rotate-secret
 * Generates a new apiSecret for the tenant and immediately invalidates the old one.
 * The new secret is returned ONLY in this response — save it now.
 *
 * Existing socket sessions authenticated with the old secret continue working
 * until they disconnect. All new connections and REST requests must use the
 * new secret from this point forward.
 *
 * Protected by X-Relay-Admin-Key.
 */
/**
 * GET /v1/tenants/:id/webhook
 * Admin: view a tenant's webhook config (URL and subscribed events — no secret).
 */
router.get('/:id/webhook', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id, 'webhook');
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    if (!tenant.webhook?.url) {
      return res.status(404).json({ error: 'No webhook configured for this tenant.', code: CODES.NOT_FOUND });
    }
    const { url, events } = tenant.webhook;
    res.json({ webhook: { url, events } });
  } catch (err) {
    req.log.error({ err }, 'GET /tenants/:id/webhook failed');
    res.status(500).json({ error: 'Failed to fetch webhook.', code: CODES.INTERNAL_ERROR });
  }
});

/**
 * DELETE /v1/tenants/:id/webhook
 * Admin: remove a tenant's webhook config.
 */
router.delete('/:id/webhook', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    if (!tenant.webhook?.url) {
      return res.status(404).json({ error: 'No webhook configured for this tenant.', code: CODES.NOT_FOUND });
    }
    tenant.webhook = { url: null, secret: null, events: [] };
    tenant.markModified('webhook');
    await tenant.save();
    res.json({ deleted: true });
  } catch (err) {
    req.log.error({ err }, 'DELETE /tenants/:id/webhook failed');
    res.status(500).json({ error: 'Failed to delete webhook.', code: CODES.INTERNAL_ERROR });
  }
});

router.post('/:id/rotate-secret', validateObjectId(), async (req, res) => {
  try {
    const result = await Tenant.rotateSecret(req.params.id);
    if (!result) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    res.json({ tenant: result });
  } catch (err) {
    req.log.error({ err }, 'POST /tenants/:id/rotate-secret failed');
    res.status(500).json({ error: 'Failed to rotate secret.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
