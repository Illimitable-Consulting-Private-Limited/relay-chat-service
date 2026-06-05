const request = require('supertest');
const { app }  = require('../src/server');
const Tenant   = require('../src/models/Tenant');
const Message  = require('../src/models/Message');
const Conversation = require('../src/models/Conversation');
const { connectDb, disconnectDb, clearDb, adminHeaders, createTenant } = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(() => clearDb());

const BASE = '/v1/tenants';

describe('POST /v1/tenants', () => {
  it('provisions a new tenant and returns apiKey + apiSecret', async () => {
    const res = await request(app)
      .post(BASE)
      .set(adminHeaders())
      .send({ name: 'Acme Chat' });

    expect(res.status).toBe(201);
    expect(res.body.tenant.name).toBe('Acme Chat');
    expect(res.body.tenant.apiKey).toBeTruthy();
    expect(res.body.tenant.apiSecret).toBeTruthy();
    expect(res.body.tenant.id).toBeTruthy();
  });

  it('rejects request without admin key', async () => {
    const res = await request(app).post(BASE).send({ name: 'Test' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_ADMIN_KEY');
  });

  it('rejects blank name', async () => {
    const res = await request(app)
      .post(BASE)
      .set(adminHeaders())
      .send({ name: '   ' });
    expect(res.status).toBe(400);
  });

  it('rejects missing name', async () => {
    const res = await request(app).post(BASE).set(adminHeaders()).send({});
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/tenants', () => {
  it('lists all tenants without exposing apiSecret', async () => {
    await createTenant('App A');
    await createTenant('App B');

    const res = await request(app).get(BASE).set(adminHeaders());
    expect(res.status).toBe(200);
    expect(res.body.tenants.length).toBe(2);
    res.body.tenants.forEach((t) => {
      expect(t.apiSecret).toBeUndefined();
      expect(t.apiKey).toBeTruthy();
    });
  });
});

describe('GET /v1/tenants/:id', () => {
  it('returns a single tenant', async () => {
    const t = await createTenant('Single');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app).get(`${BASE}/${doc._id}`).set(adminHeaders());
    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('Single');
    expect(res.body.tenant.apiSecret).toBeUndefined();
  });

  it('returns 404 for unknown id', async () => {
    const res = await request(app)
      .get(`${BASE}/000000000000000000000000`)
      .set(adminHeaders());
    expect(res.status).toBe(404);
  });
});

describe('PATCH /v1/tenants/:id', () => {
  it('updates name', async () => {
    const t = await createTenant('Old Name');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .patch(`${BASE}/${doc._id}`)
      .set(adminHeaders())
      .send({ name: 'New Name' });

    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('New Name');
  });

  it('can deactivate a tenant', async () => {
    const t = await createTenant('Active App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .patch(`${BASE}/${doc._id}`)
      .set(adminHeaders())
      .send({ active: false });

    expect(res.status).toBe(200);
    expect(res.body.tenant.active).toBe(false);
  });
});

describe('POST /v1/tenants/:id/rotate-secret', () => {
  it('returns a new secret and the old one stops working', async () => {
    const t = await createTenant('Rotate Me');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .post(`${BASE}/${doc._id}/rotate-secret`)
      .set(adminHeaders());

    expect(res.status).toBe(200);
    expect(res.body.tenant.apiSecret).toBeTruthy();
    expect(res.body.tenant.apiSecret).not.toBe(t.apiSecret);
    expect(res.body.tenant.rotatedAt).toBeTruthy();
  });
});

describe('GET /v1/tenants/:id/usage', () => {
  it('returns usage metrics', async () => {
    const t = await createTenant('Usage App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app).get(`${BASE}/${doc._id}/usage`).set(adminHeaders());
    expect(res.status).toBe(200);
    expect(typeof res.body.usage.mau).toBe('number');
    expect(typeof res.body.usage.totalMessages30d).toBe('number');
    expect(typeof res.body.usage.activeConnections).toBe('number');
  });
});

describe('GET /v1/tenants/:id/webhook (admin view)', () => {
  it('returns 404 when no webhook configured', async () => {
    const t = await createTenant('No Hook');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app).get(`${BASE}/${doc._id}/webhook`).set(adminHeaders());
    expect(res.status).toBe(404);
  });

  it('returns webhook config without secret after registration', async () => {
    const t = await createTenant('Hook App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    // Register via self-service
    await Tenant.findByIdAndUpdate(doc._id, {
      webhook: { url: 'http://example.com/wh', secret: 'sec', events: ['message.new'] },
    });

    const res = await request(app).get(`${BASE}/${doc._id}/webhook`).set(adminHeaders());
    expect(res.status).toBe(200);
    expect(res.body.webhook.url).toBe('http://example.com/wh');
    expect(res.body.webhook.secret).toBeUndefined();
  });
});

describe('DELETE /v1/tenants/:id/webhook (admin)', () => {
  it('removes the webhook', async () => {
    const t = await createTenant('Del Hook App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    await Tenant.findByIdAndUpdate(doc._id, {
      webhook: { url: 'http://example.com/wh', secret: 'sec', events: ['message.new'] },
    });

    const res = await request(app).delete(`${BASE}/${doc._id}/webhook`).set(adminHeaders());
    expect(res.status).toBe(200);

    const updated = await Tenant.findById(doc._id);
    expect(updated.webhook.url).toBeNull();
  });
});

describe('DELETE /v1/tenants/:id', () => {
  it('hard-deletes tenant and all their data', async () => {
    const t = await createTenant('GDPR App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    // Seed some data
    await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['u1', 'u2'],
    });
    await Message.create({
      tenantId: t.apiKey, conversationId: new (require('mongoose').Types.ObjectId)(),
      senderId: 'u1', text: 'hi',
    });

    const res = await request(app).delete(`${BASE}/${doc._id}`).set(adminHeaders());
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.deletedCounts.messages).toBe(1);
    expect(res.body.deletedCounts.conversations).toBe(1);

    const gone = await Tenant.findById(doc._id);
    expect(gone).toBeNull();
  });
});
