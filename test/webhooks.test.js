const http   = require('http');
const crypto = require('crypto');
const { connectDb, disconnectDb, clearDb, createTenant } = require('./helpers');
const { enqueueWebhook, processOneDelivery } = require('../src/webhooks');
const WebhookDelivery = require('../src/models/WebhookDelivery');
const Tenant = require('../src/models/Tenant');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(() => clearDb());

// ── Tiny HTTP server to receive webhook POSTs ─────────────────────────────────

function startReceiver(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        req.body = body;
        handler(req, res);
      });
    });
    srv.listen(0, () => resolve({ srv, port: srv.address().port }));
  });
}

function stopReceiver(srv) {
  return new Promise((resolve) => srv.close(resolve));
}

// ── enqueueWebhook ────────────────────────────────────────────────────────────

describe('enqueueWebhook', () => {
  it('creates a pending delivery doc when event is subscribed', async () => {
    const t = await createTenant('Hook App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: 'http://localhost:9999/hook', secret: 'testsecret', events: ['message.new'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'hi' } });

    const docs = await WebhookDelivery.find({ tenantId: t.apiKey });
    expect(docs.length).toBe(1);
    expect(docs[0].status).toBe('pending');
    expect(docs[0].event).toBe('message.new');
    expect(docs[0].payload.event).toBe('message.new');
    expect(docs[0].payload.eventId).toBeTruthy();
    expect(docs[0].payload.timestamp).toBeTruthy();
  });

  it('skips enqueue when tenant has no webhook configured', async () => {
    const t = await createTenant('No Hook');
    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'hi' } });
    const docs = await WebhookDelivery.find({ tenantId: t.apiKey });
    expect(docs.length).toBe(0);
  });

  it('skips enqueue when event is not subscribed', async () => {
    const t = await createTenant('Selective Hook');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: 'http://localhost:9999/hook', secret: 'sec', events: ['member.added'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'hi' } });
    const docs = await WebhookDelivery.find({ tenantId: t.apiKey });
    expect(docs.length).toBe(0);
  });
});

// ── processOneDelivery ────────────────────────────────────────────────────────

describe('processOneDelivery', () => {
  it('delivers to the webhook URL and marks status delivered', async () => {
    let receivedReq = null;
    const { srv, port } = await startReceiver((req, res) => {
      receivedReq = req;
      res.writeHead(200);
      res.end();
    });

    const t = await createTenant('Delivery App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: {
        url:    `http://localhost:${port}/hook`,
        secret: 'testsecret',
        events: ['message.new'],
      },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'hello' } });
    await processOneDelivery();

    const doc = await WebhookDelivery.findOne({ tenantId: t.apiKey });
    expect(doc.status).toBe('delivered');
    expect(doc.attempts).toBe(1);
    expect(doc.deliveredAt).toBeTruthy();

    // Verify headers
    expect(receivedReq.headers['x-relay-event']).toBe('message.new');
    expect(receivedReq.headers['x-relay-signature']).toMatch(/^t=\d+,v1=[a-f0-9]+$/);

    await stopReceiver(srv);
  });

  it('sends a valid HMAC-SHA256 signature', async () => {
    let capturedHeaders = null;
    let capturedBody    = null;

    const { srv, port } = await startReceiver((req, res) => {
      capturedHeaders = req.headers;
      capturedBody    = req.body;
      res.writeHead(200);
      res.end();
    });

    const secret = 'my-webhook-secret';
    const t = await createTenant('Sig App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: `http://localhost:${port}/hook`, secret, events: ['message.new'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'verify me' } });
    await processOneDelivery();

    const sigHeader = capturedHeaders['x-relay-signature'];
    const [tPart, v1Part] = sigHeader.split(',');
    const ts  = tPart.replace('t=', '');
    const sig = v1Part.replace('v1=', '');

    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${capturedBody}`)
      .digest('hex');

    expect(sig).toBe(expected);
    await stopReceiver(srv);
  });

  it('retries on non-2xx response and increments attempts', async () => {
    const { srv, port } = await startReceiver((_req, res) => {
      res.writeHead(500);
      res.end();
    });

    const t = await createTenant('Retry App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: `http://localhost:${port}/hook`, secret: 'sec', events: ['message.new'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'fail me' } });
    await processOneDelivery();

    const doc = await WebhookDelivery.findOne({ tenantId: t.apiKey });
    expect(doc.status).toBe('pending');
    expect(doc.attempts).toBe(1);
    expect(doc.lastError).toContain('500');
    expect(doc.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    await stopReceiver(srv);
  });

  it('marks delivery failed after max attempts exceeded', async () => {
    const { srv, port } = await startReceiver((_req, res) => {
      res.writeHead(500);
      res.end();
    });

    const t = await createTenant('Exhausted App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: `http://localhost:${port}/hook`, secret: 'sec', events: ['message.new'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'doom' } });

    // Seed the delivery at attempts=4 (one away from maxAttempts=5)
    await WebhookDelivery.findOneAndUpdate(
      { tenantId: t.apiKey },
      { attempts: 4, nextAttemptAt: new Date(Date.now() - 1000) }
    );

    await processOneDelivery();

    const doc = await WebhookDelivery.findOne({ tenantId: t.apiKey });
    expect(doc.status).toBe('failed');
    expect(doc.attempts).toBe(5);

    await stopReceiver(srv);
  });

  it('recovers stale processing deliveries', async () => {
    let called = 0;
    const { srv, port } = await startReceiver((_req, res) => {
      called++;
      res.writeHead(200);
      res.end();
    });

    const t = await createTenant('Stale App');
    await Tenant.findOneAndUpdate({ apiKey: t.apiKey }, {
      webhook: { url: `http://localhost:${port}/hook`, secret: 'sec', events: ['message.new'] },
    });

    await enqueueWebhook(t.apiKey, 'message.new', { message: { text: 'stale' } });

    // Simulate a process crash: mark as processing with an old updatedAt
    const staleTime = new Date(Date.now() - 3 * 60 * 1000); // 3 minutes ago
    await WebhookDelivery.findOneAndUpdate(
      { tenantId: t.apiKey },
      { status: 'processing', updatedAt: staleTime },
      { timestamps: false }
    );

    await processOneDelivery();

    const doc = await WebhookDelivery.findOne({ tenantId: t.apiKey });
    expect(doc.status).toBe('delivered');
    expect(called).toBe(1);

    await stopReceiver(srv);
  });

  it('does nothing when no pending deliveries exist', async () => {
    // Should not throw
    await expect(processOneDelivery()).resolves.toBeUndefined();
  });
});
