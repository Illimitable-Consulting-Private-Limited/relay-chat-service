require('./env-setup');
const request = require('supertest');
const { app }  = require('../src/server');
const { corsOrigin, normalizeOrigins, clearCache } = require('../src/middleware/corsOrigin');
const {
  connectDb, disconnectDb, clearDb, createTenant,
  adminHeaders, tenantHeaders,
} = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(async () => {
  await clearDb();
  clearCache(); // prevent stale DB-backed cache entries leaking between tests
});

// ── normalizeOrigins ──────────────────────────────────────────────────────────

describe('normalizeOrigins', () => {
  it('accepts https origins', () => {
    const { normalized, error } = normalizeOrigins(['https://abc.com']);
    expect(error).toBeNull();
    expect(normalized).toEqual(['https://abc.com']);
  });

  it('accepts http origins', () => {
    const { normalized, error } = normalizeOrigins(['http://localhost:3001']);
    expect(error).toBeNull();
    expect(normalized).toEqual(['http://localhost:3001']);
  });

  it('strips path and query string', () => {
    const { normalized } = normalizeOrigins(['https://abc.com/path?q=1#hash']);
    expect(normalized).toEqual(['https://abc.com']);
  });

  it('deduplicates entries', () => {
    const { normalized } = normalizeOrigins(['https://abc.com', 'https://abc.com/path']);
    expect(normalized).toEqual(['https://abc.com']);
  });

  it('rejects ftp and other non-http protocols', () => {
    const { error } = normalizeOrigins(['ftp://files.example.com']);
    expect(error).toMatch(/http or https/);
  });

  it('rejects invalid URLs', () => {
    const { error } = normalizeOrigins(['not-a-url']);
    expect(error).toMatch(/not a valid URL/);
  });

  it('returns empty array for empty input', () => {
    const { normalized, error } = normalizeOrigins([]);
    expect(error).toBeNull();
    expect(normalized).toEqual([]);
  });
});

// ── corsOrigin middleware ─────────────────────────────────────────────────────

function checkOrigin(origin) {
  return new Promise((resolve, reject) =>
    corsOrigin(origin, (err, result) => (err ? reject(err) : resolve(result)))
  );
}

describe('corsOrigin middleware', () => {
  it('allows null origin (non-browser / server-to-server)', async () => {
    expect(await checkOrigin(null)).toBe(true);
  });

  it('allows undefined origin', async () => {
    expect(await checkOrigin(undefined)).toBe(true);
  });

  it('allows static CORS_ORIGINS (http://localhost:3000 in test env)', async () => {
    expect(await checkOrigin('http://localhost:3000')).toBe(true);
  });

  it('denies an unknown origin not in DB', async () => {
    expect(await checkOrigin('https://unknown.example.com')).toBe(false);
  });

  it('allows an origin registered via PATCH /v1/account', async () => {
    const t = await createTenant('Tenant A');
    await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://tenant-a.example.com'] });

    clearCache(); // force fresh DB lookup
    expect(await checkOrigin('https://tenant-a.example.com')).toBe(true);
  });

  it('denies an origin after it is removed', async () => {
    const t = await createTenant('Tenant B');
    await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://tenant-b.example.com'] });

    await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: [] });

    clearCache();
    expect(await checkOrigin('https://tenant-b.example.com')).toBe(false);
  });

  it('caches results — second call returns same result without error', async () => {
    const t = await createTenant('Caching Tenant');
    await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://cached.example.com'] });

    clearCache();
    expect(await checkOrigin('https://cached.example.com')).toBe(true);
    // second call should hit cache — still true
    expect(await checkOrigin('https://cached.example.com')).toBe(true);
  });
});

// ── GET /v1/account — allowedOrigins in response ──────────────────────────────

describe('GET /v1/account', () => {
  it('returns empty allowedOrigins by default', async () => {
    const t = await createTenant('New App');
    const res = await request(app)
      .get('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret));
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual([]);
  });
});

// ── PATCH /v1/account — allowedOrigins management ────────────────────────────

describe('PATCH /v1/account — allowedOrigins', () => {
  it('sets allowedOrigins', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://app.example.com'] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual(['https://app.example.com']);
  });

  it('normalises origins — strips path', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://app.example.com/dashboard?ref=email'] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual(['https://app.example.com']);
  });

  it('clears allowedOrigins with an empty array', async () => {
    const t = await createTenant('App');
    await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['https://app.example.com'] });

    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: [] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual([]);
  });

  it('can update name and allowedOrigins in one request', async () => {
    const t = await createTenant('Old Name');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ name: 'New Name', allowedOrigins: ['https://new.example.com'] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('New Name');
    expect(res.body.tenant.allowedOrigins).toEqual(['https://new.example.com']);
  });

  it('still accepts name-only update', async () => {
    const t = await createTenant('Old Name');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ name: 'New Name' });
    expect(res.status).toBe(200);
    expect(res.body.tenant.name).toBe('New Name');
  });

  it('rejects request with no recognised fields', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({});
    expect(res.status).toBe(400);
  });

  it('rejects non-http origins', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['ftp://bad.example.com'] });
    expect(res.status).toBe(400);
  });

  it('rejects invalid URLs', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: ['not-a-url'] });
    expect(res.status).toBe(400);
  });

  it('rejects more than 20 origins', async () => {
    const t = await createTenant('App');
    const origins = Array.from({ length: 21 }, (_, i) => `https://app${i}.example.com`);
    const res = await request(app)
      .patch('/v1/account')
      .set(tenantHeaders(t.apiKey, t.apiSecret))
      .send({ allowedOrigins: origins });
    expect(res.status).toBe(400);
  });
});

// ── POST /v1/tenants — allowedOrigins at provisioning ─────────────────────────

describe('POST /v1/tenants — allowedOrigins', () => {
  it('provisions tenant with allowedOrigins', async () => {
    const res = await request(app)
      .post('/v1/tenants')
      .set(adminHeaders())
      .send({ name: 'My App', allowedOrigins: ['https://myapp.com'] });
    expect(res.status).toBe(201);
    expect(res.body.tenant.allowedOrigins).toEqual(['https://myapp.com']);
  });

  it('defaults allowedOrigins to [] when omitted', async () => {
    const res = await request(app)
      .post('/v1/tenants')
      .set(adminHeaders())
      .send({ name: 'My App' });
    expect(res.status).toBe(201);
    expect(res.body.tenant.allowedOrigins).toEqual([]);
  });

  it('rejects invalid allowedOrigins at provisioning', async () => {
    const res = await request(app)
      .post('/v1/tenants')
      .set(adminHeaders())
      .send({ name: 'My App', allowedOrigins: ['not-a-url'] });
    expect(res.status).toBe(400);
  });
});

// ── PATCH /v1/tenants/:id — admin can manage allowedOrigins ──────────────────

describe('PATCH /v1/tenants/:id — allowedOrigins', () => {
  it('admin sets allowedOrigins for a tenant', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch(`/v1/tenants/${t.id}`)
      .set(adminHeaders())
      .send({ allowedOrigins: ['https://admin-set.example.com'] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual(['https://admin-set.example.com']);
  });

  it('admin clears allowedOrigins', async () => {
    const t = await createTenant('App');
    await request(app)
      .patch(`/v1/tenants/${t.id}`)
      .set(adminHeaders())
      .send({ allowedOrigins: ['https://admin-set.example.com'] });

    const res = await request(app)
      .patch(`/v1/tenants/${t.id}`)
      .set(adminHeaders())
      .send({ allowedOrigins: [] });
    expect(res.status).toBe(200);
    expect(res.body.tenant.allowedOrigins).toEqual([]);
  });

  it('rejects invalid URLs', async () => {
    const t = await createTenant('App');
    const res = await request(app)
      .patch(`/v1/tenants/${t.id}`)
      .set(adminHeaders())
      .send({ allowedOrigins: ['ftp://bad.com'] });
    expect(res.status).toBe(400);
  });
});
