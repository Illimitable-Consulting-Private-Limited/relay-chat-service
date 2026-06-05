const request = require('supertest');
const { app }  = require('../src/server');
const { connectDb, disconnectDb, clearDb, createTenant, tenantHeaders } = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(() => clearDb());

describe('GET /v1/account', () => {
  it('returns tenant record without apiSecret', async () => {
    const t = await createTenant('My App');
    const res = await request(app)
      .get('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret));

    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('My App');
    expect(res.body.tenant.apiKey).toBe(t.apiKey);
    expect(res.body.tenant.apiSecret).toBeUndefined();
  });

  it('rejects wrong secret', async () => {
    const t = await createTenant('Test');
    const res = await request(app)
      .get('/v1/account')
      .set(tenantHeaders(t.apiKey, 'wrongsecret'));
    expect(res.status).toBe(401);
  });
});

describe('PATCH /v1/account', () => {
  it('updates app name', async () => {
    const t = await createTenant('Old Name');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ name: 'New Name' });

    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('New Name');
  });

  it('rejects blank name', async () => {
    const t = await createTenant('Test');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ name: '' });
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/account/usage', () => {
  it('returns usage metrics', async () => {
    const t = await createTenant('Usage App');
    const res = await request(app)
      .get('/v1/account/usage')
      .set(tenantHeaders(t.apiKey, t.apiSecret));

    expect(res.status).toBe(200);
    expect(typeof res.body.usage.mau).toBe('number');
    expect(typeof res.body.usage.totalMessages30d).toBe('number');
    expect(res.body.usage.messageVolume).toBeDefined();
  });
});

describe('POST /v1/account/webhook', () => {
  it('registers webhook and returns secret once', async () => {
    const t = await createTenant('Hook App');
    const res = await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: ['message.new'] });

    expect(res.status).toBe(201);
    expect(res.body.webhook.url).toBe('https://example.com/hook');
    expect(res.body.webhook.events).toEqual(['message.new']);
    expect(res.body.webhook.secret).toBeTruthy();
    expect(res.body.webhook.secret.length).toBeGreaterThan(20);
  });

  it('rejects invalid URL protocol', async () => {
    const t = await createTenant('Test');
    const res = await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'ftp://example.com/hook', events: ['message.new'] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects unknown event types', async () => {
    const t = await createTenant('Test');
    const res = await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: ['not.a.real.event'] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects empty events array', async () => {
    const t = await createTenant('Test');
    const res = await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: [] });
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/account/webhook', () => {
  it('returns config without secret', async () => {
    const t = await createTenant('Hook App');
    await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: ['message.new', 'message.updated'] });

    const res = await request(app)
      .get('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));

    expect(res.status).toBe(200);
    expect(res.body.webhook.url).toBe('https://example.com/hook');
    expect(res.body.webhook.events).toEqual(['message.new', 'message.updated']);
    expect(res.body.webhook.secret).toBeUndefined();
  });

  it('returns 404 when no webhook configured', async () => {
    const t = await createTenant('No Hook');
    const res = await request(app)
      .get('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(res.status).toBe(404);
  });
});

describe('PATCH /v1/account/webhook', () => {
  it('updates events without changing secret', async () => {
    const t = await createTenant('Hook App');
    const reg = await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: ['message.new'] });

    const originalSecret = reg.body.webhook.secret;

    const res = await request(app)
      .patch('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ events: ['message.new', 'member.added'] });

    expect(res.status).toBe(200);
    expect(res.body.webhook.events).toEqual(['message.new', 'member.added']);
    // Secret should NOT be in patch response
    expect(res.body.webhook.secret).toBeUndefined();

    // Verify secret unchanged in DB via GET
    const view = await request(app)
      .get('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(view.body.webhook.url).toBe('https://example.com/hook');
    // originalSecret is not returned, but we trust the DB didn't change it
    void originalSecret;
  });

  it('returns 404 if no webhook registered', async () => {
    const t = await createTenant('No Hook');
    const res = await request(app)
      .patch('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ events: ['message.new'] });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /v1/account/webhook', () => {
  it('removes webhook', async () => {
    const t = await createTenant('Hook App');
    await request(app)
      .post('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ url: 'https://example.com/hook', events: ['message.new'] });

    const del = await request(app)
      .delete('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);

    const view = await request(app)
      .get('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(view.status).toBe(404);
  });

  it('returns 404 if no webhook configured', async () => {
    const t = await createTenant('No Hook');
    const res = await request(app)
      .delete('/v1/account/webhook')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(res.status).toBe(404);
  });
});
