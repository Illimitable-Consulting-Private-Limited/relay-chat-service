'use strict';
const request  = require('supertest');
const jwt      = require('jsonwebtoken');
const { app }  = require('../src/server');
const Operator = require('../src/models/Operator');
const Tenant   = require('../src/models/Tenant');
const Message  = require('../src/models/Message');
const Conversation = require('../src/models/Conversation');
const { connectDb, disconnectDb, clearDb, createTenant } = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(() => clearDb());

const OP_EMAIL    = 'admin@relay.test';
const OP_NAME     = 'Test Admin';
const OP_PASSWORD = 'superSecret1234!';

async function createOperator() {
  return Operator.register({ email: OP_EMAIL, name: OP_NAME, password: OP_PASSWORD });
}

function signOpToken(op) {
  return jwt.sign(
    { sub: String(op._id), email: op.email, name: op.name },
    process.env.OPERATOR_JWT_SECRET,
    { expiresIn: '8h' }
  );
}

function opHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

// ── Auth ───────────────────────────────────────────────────────────────────────

describe('POST /admin/api/auth/login', () => {
  it('returns a JWT on valid credentials', async () => {
    await createOperator();

    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ email: OP_EMAIL, password: OP_PASSWORD });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.operator.email).toBe(OP_EMAIL);
    expect(res.body.operator.name).toBe(OP_NAME);
    expect(res.body.operator.id).toBeTruthy();
  });

  it('is case-insensitive for email', async () => {
    await createOperator();

    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ email: OP_EMAIL.toUpperCase(), password: OP_PASSWORD });

    expect(res.status).toBe(200);
  });

  it('rejects wrong password with 401 and does not reveal which field is wrong', async () => {
    await createOperator();

    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ email: OP_EMAIL, password: 'wrongPassword!' });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects unknown email with same 401 as wrong password (no enumeration)', async () => {
    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ email: 'nobody@relay.test', password: 'somePassword123' });

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects missing email with 400', async () => {
    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ password: OP_PASSWORD });

    expect(res.status).toBe(400);
  });

  it('rejects missing password with 400', async () => {
    const res = await request(app)
      .post('/admin/api/auth/login')
      .send({ email: OP_EMAIL });

    expect(res.status).toBe(400);
  });
});

// ── Auth middleware ────────────────────────────────────────────────────────────

describe('operator JWT middleware', () => {
  it('rejects requests with no token', async () => {
    const res = await request(app).get('/admin/api/tenants');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });

  it('rejects an expired token', async () => {
    const op = await createOperator();
    const token = jwt.sign(
      { sub: String(op._id), email: op.email, name: op.name },
      process.env.OPERATOR_JWT_SECRET,
      { expiresIn: '-1s' }
    );

    const res = await request(app)
      .get('/admin/api/tenants')
      .set(opHeaders(token));

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('SESSION_EXPIRED');
  });

  it('rejects a token signed with the wrong secret', async () => {
    const op = await createOperator();
    const token = jwt.sign(
      { sub: String(op._id), email: op.email, name: op.name },
      'wrong_secret',
      { expiresIn: '1h' }
    );

    const res = await request(app)
      .get('/admin/api/tenants')
      .set(opHeaders(token));

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHORIZED');
  });
});

// ── GET /admin/api/tenants ─────────────────────────────────────────────────────

describe('GET /admin/api/tenants', () => {
  it('lists all tenants without exposing apiSecret', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    await createTenant('App A');
    await createTenant('App B');

    const res = await request(app)
      .get('/admin/api/tenants')
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.tenants.length).toBe(2);
    res.body.tenants.forEach((t) => {
      expect(t.apiSecret).toBeUndefined();
      expect(t.apiKey).toBeTruthy();
    });
  });

  it('returns an empty array when no tenants exist', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .get('/admin/api/tenants')
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.tenants).toEqual([]);
  });
});

// ── POST /admin/api/tenants ────────────────────────────────────────────────────

describe('POST /admin/api/tenants', () => {
  it('provisions a new tenant and returns apiKey + apiSecret', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .post('/admin/api/tenants')
      .set(opHeaders(token))
      .send({ name: 'New Corp' });

    expect(res.status).toBe(201);
    expect(res.body.tenant.name).toBe('New Corp');
    expect(res.body.tenant.apiKey).toBeTruthy();
    expect(res.body.tenant.apiSecret).toBeTruthy();
    expect(res.body.tenant.id).toBeTruthy();
  });

  it('rejects blank name', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .post('/admin/api/tenants')
      .set(opHeaders(token))
      .send({ name: '   ' });

    expect(res.status).toBe(400);
  });

  it('rejects missing name', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .post('/admin/api/tenants')
      .set(opHeaders(token))
      .send({});

    expect(res.status).toBe(400);
  });
});

// ── GET /admin/api/tenants/:id ────────────────────────────────────────────────

describe('GET /admin/api/tenants/:id', () => {
  it('returns a single tenant without apiSecret', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Single');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .get(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('Single');
    expect(res.body.tenant.apiSecret).toBeUndefined();
  });

  it('returns 404 for unknown id', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .get('/admin/api/tenants/000000000000000000000000')
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });
});

// ── PATCH /admin/api/tenants/:id ──────────────────────────────────────────────

describe('PATCH /admin/api/tenants/:id', () => {
  it('updates tenant name', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Old Name');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .patch(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token))
      .send({ name: 'New Name' });

    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('New Name');
    expect(res.body.tenant.apiSecret).toBeUndefined();
  });

  it('deactivates a tenant', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Active App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .patch(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token))
      .send({ active: false });

    expect(res.status).toBe(200);
    expect(res.body.tenant.active).toBe(false);
  });

  it('reactivates a tenant', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Inactive App');
    const doc = await Tenant.findByIdAndUpdate(
      (await Tenant.findOne({ apiKey: t.apiKey }))._id,
      { active: false },
      { new: true }
    );

    const res = await request(app)
      .patch(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token))
      .send({ active: true });

    expect(res.status).toBe(200);
    expect(res.body.tenant.active).toBe(true);
  });

  it('returns 400 when body is empty', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('No-op App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .patch(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token))
      .send({});

    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown id', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .patch('/admin/api/tenants/000000000000000000000000')
      .set(opHeaders(token))
      .send({ name: 'Ghost' });

    expect(res.status).toBe(404);
  });
});

// ── GET /admin/api/tenants/:id/usage ──────────────────────────────────────────

describe('GET /admin/api/tenants/:id/usage', () => {
  it('returns usage metrics', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Usage App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .get(`/admin/api/tenants/${doc._id}/usage`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(typeof res.body.usage.mau).toBe('number');
    expect(typeof res.body.usage.totalMessages30d).toBe('number');
    expect(typeof res.body.usage.activeConnections).toBe('number');
    expect(typeof res.body.usage.messageVolume).toBe('object');
  });

  it('returns 404 for unknown tenant', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .get('/admin/api/tenants/000000000000000000000000/usage')
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });
});

// ── POST /admin/api/tenants/:id/rotate-secret ─────────────────────────────────

describe('POST /admin/api/tenants/:id/rotate-secret', () => {
  it('returns a new secret different from the original', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Rotate Me');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .post(`/admin/api/tenants/${doc._id}/rotate-secret`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.tenant.apiSecret).toBeTruthy();
    expect(res.body.tenant.apiSecret).not.toBe(t.apiSecret);
    expect(res.body.tenant.rotatedAt).toBeTruthy();
  });

  it('returns 404 for unknown tenant', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .post('/admin/api/tenants/000000000000000000000000/rotate-secret')
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });
});

// ── GET /admin/api/tenants/:id/webhook ────────────────────────────────────────

describe('GET /admin/api/tenants/:id/webhook', () => {
  it('returns 404 when no webhook is configured', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('No Hook App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .get(`/admin/api/tenants/${doc._id}/webhook`)
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });

  it('returns webhook URL and events without the signing secret', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Hook App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    await Tenant.findByIdAndUpdate(doc._id, {
      webhook: { url: 'https://example.com/hook', secret: 'shh', events: ['message.new'] },
    });

    const res = await request(app)
      .get(`/admin/api/tenants/${doc._id}/webhook`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.webhook.url).toBe('https://example.com/hook');
    expect(res.body.webhook.events).toContain('message.new');
    expect(res.body.webhook.secret).toBeUndefined();
  });
});

// ── DELETE /admin/api/tenants/:id/webhook ─────────────────────────────────────

describe('DELETE /admin/api/tenants/:id/webhook', () => {
  it('removes the webhook', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('Del Hook App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    await Tenant.findByIdAndUpdate(doc._id, {
      webhook: { url: 'https://example.com/hook', secret: 'shh', events: ['message.new'] },
    });

    const res = await request(app)
      .delete(`/admin/api/tenants/${doc._id}/webhook`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);

    const updated = await Tenant.findById(doc._id);
    expect(updated.webhook.url).toBeNull();
  });

  it('returns 404 when no webhook is configured', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('No Hook Del');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    const res = await request(app)
      .delete(`/admin/api/tenants/${doc._id}/webhook`)
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });
});

// ── DELETE /admin/api/tenants/:id ─────────────────────────────────────────────

describe('DELETE /admin/api/tenants/:id', () => {
  it('hard-deletes the tenant and all their data', async () => {
    const op = await createOperator();
    const token = signOpToken(op);
    const t = await createTenant('GDPR App');
    const doc = await Tenant.findOne({ apiKey: t.apiKey });

    await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['u1', 'u2'],
    });
    await Message.create({
      tenantId: t.apiKey,
      conversationId: new (require('mongoose').Types.ObjectId)(),
      senderId: 'u1', text: 'hello',
    });

    const res = await request(app)
      .delete(`/admin/api/tenants/${doc._id}`)
      .set(opHeaders(token));

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.deletedCounts.messages).toBe(1);
    expect(res.body.deletedCounts.conversations).toBe(1);

    const gone = await Tenant.findById(doc._id);
    expect(gone).toBeNull();
  });

  it('returns 404 for an already-deleted or unknown tenant', async () => {
    const op = await createOperator();
    const token = signOpToken(op);

    const res = await request(app)
      .delete('/admin/api/tenants/000000000000000000000000')
      .set(opHeaders(token));

    expect(res.status).toBe(404);
  });
});
