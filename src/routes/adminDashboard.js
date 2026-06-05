'use strict';
const express               = require('express');
const Tenant                = require('../models/Tenant');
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

// GET /admin/api/tenants
router.get('/tenants', async (req, res) => {
  try {
    const tenants = await Tenant.find({}, '-apiSecret').sort({ createdAt: -1 });
    res.json({ tenants });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/api/tenants failed');
    res.status(500).json({ error: 'Failed to fetch tenants.', code: CODES.INTERNAL_ERROR });
  }
});

// POST /admin/api/tenants
router.post('/tenants', validate({ name: { type: 'string', required: true, notBlank: true, maxLength: 200 } }), async (req, res) => {
  try {
    const tenant = await Tenant.provision(sanitizeText(req.body.name.trim()));
    res.status(201).json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'POST /admin/api/tenants failed');
    res.status(500).json({ error: 'Failed to provision tenant.', code: CODES.INTERNAL_ERROR });
  }
});

// GET /admin/api/tenants/:id
router.get('/tenants/:id', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id, '-apiSecret');
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    res.json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/api/tenants/:id failed');
    res.status(500).json({ error: 'Failed to fetch tenant.', code: CODES.INTERNAL_ERROR });
  }
});

// PATCH /admin/api/tenants/:id
router.patch('/tenants/:id', validateObjectId(), validate({
  name:   { type: 'string',  notBlank: true, maxLength: 200 },
  active: { type: 'boolean' },
}), async (req, res) => {
  const { name, active } = req.body;
  const update = {};

  if (name   !== undefined) update.name   = sanitizeText(name.trim());
  if (active !== undefined) update.active = Boolean(active);

  if (!Object.keys(update).length) {
    return res.status(400).json({ error: 'Nothing to update.', code: CODES.INVALID_REQUEST });
  }

  try {
    const tenant = await Tenant.findByIdAndUpdate(
      req.params.id,
      update,
      { new: true, select: '-apiSecret' }
    );
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    res.json({ tenant });
  } catch (err) {
    req.log.error({ err }, 'PATCH /admin/api/tenants/:id failed');
    res.status(500).json({ error: 'Failed to update tenant.', code: CODES.INTERNAL_ERROR });
  }
});

// DELETE /admin/api/tenants/:id
router.delete('/tenants/:id', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });

    const tenantId   = tenant.apiKey;
    const tenantName = tenant.name;

    const io = getIO();
    if (io) {
      await io.in(`${tenantId}::tenant`).disconnectSockets(true);
    }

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
      'Tenant permanently deleted by operator'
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
    req.log.error({ err }, 'DELETE /admin/api/tenants/:id failed');
    res.status(500).json({ error: 'Failed to delete tenant.', code: CODES.INTERNAL_ERROR });
  }
});

// GET /admin/api/tenants/:id/usage
router.get('/tenants/:id/usage', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });

    const tenantId = tenant.apiKey;
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [mau, messagesByDay] = await Promise.all([
      UserActivity.countDocuments({ tenantId, lastSeen: { $gte: since30d } }),
      Message.aggregate([
        { $match: { tenantId, createdAt: { $gte: since30d }, deleted: false } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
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
    req.log.error({ err }, 'GET /admin/api/tenants/:id/usage failed');
    res.status(500).json({ error: 'Failed to fetch usage.', code: CODES.INTERNAL_ERROR });
  }
});

// POST /admin/api/tenants/:id/rotate-secret
router.post('/tenants/:id/rotate-secret', validateObjectId(), async (req, res) => {
  try {
    const result = await Tenant.rotateSecret(req.params.id);
    if (!result) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    res.json({ tenant: result });
  } catch (err) {
    req.log.error({ err }, 'POST /admin/api/tenants/:id/rotate-secret failed');
    res.status(500).json({ error: 'Failed to rotate secret.', code: CODES.INTERNAL_ERROR });
  }
});

// GET /admin/api/tenants/:id/webhook
router.get('/tenants/:id/webhook', validateObjectId(), async (req, res) => {
  try {
    const tenant = await Tenant.findById(req.params.id, 'webhook');
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.', code: CODES.NOT_FOUND });
    if (!tenant.webhook?.url) {
      return res.status(404).json({ error: 'No webhook configured for this tenant.', code: CODES.NOT_FOUND });
    }
    const { url, events } = tenant.webhook;
    res.json({ webhook: { url, events } });
  } catch (err) {
    req.log.error({ err }, 'GET /admin/api/tenants/:id/webhook failed');
    res.status(500).json({ error: 'Failed to fetch webhook.', code: CODES.INTERNAL_ERROR });
  }
});

// DELETE /admin/api/tenants/:id/webhook
router.delete('/tenants/:id/webhook', validateObjectId(), async (req, res) => {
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
    req.log.error({ err }, 'DELETE /admin/api/tenants/:id/webhook failed');
    res.status(500).json({ error: 'Failed to delete webhook.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
