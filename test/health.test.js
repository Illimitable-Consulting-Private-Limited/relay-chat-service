const request = require('supertest');
const { app }  = require('../src/server');
const { connectDb, disconnectDb } = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());

describe('GET /health', () => {
  it('returns 200 with ok status when MongoDB is up', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('relay');
    expect(res.body.checks.mongodb.status).toBe('ok');
    expect(res.body.checks.redis.status).toBe('disabled');
    expect(typeof res.body.checks.mongodb.responseTimeMs).toBe('number');
    expect(res.body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('unknown route returns 404', async () => {
    const res = await request(app).get('/v1/nonexistent');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});
