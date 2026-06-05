const crypto  = require('crypto');
const https   = require('https');
const http    = require('http');
const { v4: uuidv4 } = require('uuid');
const Tenant          = require('../models/Tenant');
const WebhookDelivery = require('../models/WebhookDelivery');
const logger          = require('../logger');

const VALID_EVENTS = ['message.new', 'message.updated', 'member.added', 'member.removed'];

// Retry delay after each failed attempt (indexed by attempt count after failure).
// attempt 1 fails → wait RETRY_DELAYS_MS[1] before attempt 2, etc.
const RETRY_DELAYS_MS = [0, 30_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
const MAX_ATTEMPTS    = RETRY_DELAYS_MS.length; // 5

const WORKER_INTERVAL_MS = 10_000;
// Deliveries stuck in 'processing' longer than this are assumed dead (process crash)
const STALE_PROCESSING_MS = 2 * 60_000;

// ── Signature ─────────────────────────────────────────────────────────────────
// Stripe-style: "t={unix_ts},v1={hmac_hex}"
// Receiver verifies by recomputing HMAC over `${timestamp}.${rawBody}`.

function buildSignature(secret, timestamp, body) {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${timestamp}.${body}`);
  return `t=${timestamp},v1=${hmac.digest('hex')}`;
}

// ── HTTP delivery ─────────────────────────────────────────────────────────────

function httpPost(url, headers, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const lib    = parsed.protocol === 'https:' ? https : http;

    const req = lib.request({
      hostname: parsed.hostname,
      port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path:     parsed.pathname + parsed.search,
      method:   'POST',
      headers:  {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers,
      },
    }, (res) => {
      resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
      res.resume(); // discard response body
    });

    req.setTimeout(10_000, () => req.destroy(new Error('Webhook request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── Enqueue ───────────────────────────────────────────────────────────────────

async function enqueueWebhook(tenantId, eventType, eventPayload) {
  const tenant = await Tenant.findOne({ apiKey: tenantId }, { webhook: 1 }).lean();
  if (!tenant?.webhook?.url) return;
  if (!tenant.webhook.events?.includes(eventType)) return;

  const payload = {
    event:     eventType,
    eventId:   uuidv4(),
    timestamp: new Date().toISOString(),
    ...eventPayload,
  };

  await WebhookDelivery.create({
    tenantId,
    webhookUrl:    tenant.webhook.url,
    webhookSecret: tenant.webhook.secret,
    event:         eventType,
    payload,
    status:        'pending',
    attempts:      0,
    maxAttempts:   MAX_ATTEMPTS,
    nextAttemptAt: new Date(),
  });
}

// ── Worker ────────────────────────────────────────────────────────────────────

async function processOneDelivery() {
  const staleThreshold = new Date(Date.now() - STALE_PROCESSING_MS);

  // Atomically claim the next due delivery.
  // Also recovers deliveries stuck in 'processing' after a process crash.
  const delivery = await WebhookDelivery.findOneAndUpdate(
    {
      $or: [
        { status: 'pending',    nextAttemptAt: { $lte: new Date() } },
        { status: 'processing', updatedAt:     { $lte: staleThreshold } },
      ],
    },
    { $set: { status: 'processing' } },
    { new: true, sort: { nextAttemptAt: 1 } }
  );

  if (!delivery) return;

  const body      = JSON.stringify(delivery.payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = buildSignature(delivery.webhookSecret, timestamp, body);
  const attempts  = delivery.attempts + 1;

  try {
    const result = await httpPost(delivery.webhookUrl, {
      'X-Relay-Event':     delivery.event,
      'X-Relay-Signature': signature,
    }, body);

    if (!result.ok) throw new Error(`HTTP ${result.status}`);

    await WebhookDelivery.findByIdAndUpdate(delivery._id, {
      status:      'delivered',
      attempts,
      deliveredAt: new Date(),
    });

    logger.info(
      { tenantId: delivery.tenantId, event: delivery.event, attempts },
      'Webhook delivered'
    );

  } catch (err) {
    const isFinal = attempts >= delivery.maxAttempts;
    const update  = { attempts, lastError: err.message };

    if (isFinal) {
      update.status = 'failed';
      logger.warn(
        { tenantId: delivery.tenantId, event: delivery.event, attempts },
        'Webhook permanently failed'
      );
    } else {
      const delay      = RETRY_DELAYS_MS[attempts] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
      update.status        = 'pending';
      update.nextAttemptAt = new Date(Date.now() + delay);
      logger.info(
        { tenantId: delivery.tenantId, event: delivery.event, attempt: attempts, retryInMs: delay },
        'Webhook delivery failed, retrying'
      );
    }

    await WebhookDelivery.findByIdAndUpdate(delivery._id, update);
  }
}

let _workerInterval = null;

function startWebhookWorker() {
  if (_workerInterval) return;
  _workerInterval = setInterval(async () => {
    try { await processOneDelivery(); }
    catch (err) { logger.error({ err }, 'Webhook worker error'); }
  }, WORKER_INTERVAL_MS);
  logger.info('Webhook worker started');
}

function stopWebhookWorker() {
  if (_workerInterval) {
    clearInterval(_workerInterval);
    _workerInterval = null;
  }
}

module.exports = { enqueueWebhook, processOneDelivery, startWebhookWorker, stopWebhookWorker, VALID_EVENTS };
