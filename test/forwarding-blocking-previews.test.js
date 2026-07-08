require('./env-setup');
const request      = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { app }      = require('../src/server');
const Conversation = require('../src/models/Conversation');
const Message      = require('../src/models/Message');
const Block        = require('../src/models/Block');
const { extractUrls, fetchPreview, fetchLinkPreviews, isUrlSafe } = require('../src/utils/linkPreview');
const {
  connectDb, disconnectDb, clearDb,
  createTenant, signToken, chatHeaders,
  startSocketServer, stopSocketServer,
} = require('./helpers');

let port;

beforeAll(async () => {
  await connectDb();
  ({ port } = await startSocketServer());
});
afterAll(async () => {
  await stopSocketServer();
  await disconnectDb();
});
beforeEach(() => clearDb());

// ── Socket helpers ────────────────────────────────────────────────────────────

function connect(apiKey, token) {
  return new Promise((resolve, reject) => {
    const sock = ioClient(`http://localhost:${port}`, {
      auth: { apiKey, token },
      transports: ['websocket'],
      forceNew: true,
    });
    sock.on('connect',       () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

function connectAndJoin(apiKey, token, conversationId) {
  return new Promise((resolve, reject) => {
    const sock = ioClient(`http://localhost:${port}`, {
      auth: { apiKey, token },
      transports: ['websocket'],
      forceNew: true,
    });
    sock.on('connect', () => {
      sock.emit('conversation:join', { conversationId });
      resolve(sock);
    });
    sock.on('connect_error', reject);
  });
}

function once(sock, event) {
  return new Promise((resolve) => sock.once(event, resolve));
}

function disconnectAll(...socks) {
  socks.forEach((s) => { if (s.connected) s.disconnect(); });
}

// ── Message Forwarding ────────────────────────────────────────────────────────

describe('POST /v1/messages/:id/forward', () => {
  it('creates a copy in the target conversation with forwardedFrom', async () => {
    const t     = await createTenant('Fwd App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);

    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });
    const msg = await Message.create({ tenantId: t.apiKey, conversationId: src._id, senderId: 'bob', text: 'Hello!' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(201);
    expect(res.body.message.text).toBe('Hello!');
    expect(res.body.message.conversationId).toBe(String(dst._id));
    expect(res.body.message.senderId).toBe('alice');
    expect(res.body.message.forwardedFrom.messageId).toBe(String(msg._id));
    expect(res.body.message.forwardedFrom.senderId).toBe('bob');
  });

  it('copies attachments to the forwarded message', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });
    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: src._id, senderId: 'bob',
      text: '', attachments: [{ url: 'https://example.com/img.png', name: 'img.png' }],
    });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(201);
    expect(res.body.message.attachments).toHaveLength(1);
    expect(res.body.message.attachments[0].url).toBe('https://example.com/img.png');
  });

  it('broadcasts message:new to the target conversation room', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const cTok = signToken('carol', 'Carol', t.apiSecret);

    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });
    const msg = await Message.create({ tenantId: t.apiKey, conversationId: src._id, senderId: 'bob', text: 'Fwd me' });

    const carol   = await connectAndJoin(t.apiKey, cTok, String(dst._id));
    const newMsgP = once(carol, 'message:new');

    await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    const { message } = await newMsgP;
    expect(message.text).toBe('Fwd me');
    expect(message.forwardedFrom).toBeDefined();

    disconnectAll(carol);
  });

  it('returns 404 when source message does not exist', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const dst  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });

    const res = await request(app)
      .post('/v1/messages/000000000000000000000000/forward')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(404);
  });

  it('returns 404 when caller is not in the source conversation', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    // alice is NOT in this conversation
    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['bob', 'carol'] });
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });
    const msg = await Message.create({ tenantId: t.apiKey, conversationId: src._id, senderId: 'bob', text: 'secret' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(404);
  });

  it('returns 404 when caller is not in the target conversation', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    // alice is NOT in dst
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['bob', 'carol'] });
    const msg = await Message.create({ tenantId: t.apiKey, conversationId: src._id, senderId: 'bob', text: 'hi' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(404);
  });

  it('returns 403 when forwarding into a DM where sender is blocked', async () => {
    const t    = await createTenant('Fwd App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const src = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const dst = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });
    const msg = await Message.create({ tenantId: t.apiKey, conversationId: src._id, senderId: 'bob', text: 'hi' });

    // carol blocks alice
    await Block.create({ tenantId: t.apiKey, blockerId: 'carol', blockedId: 'alice' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/forward`)
      .set(chatHeaders(t.apiKey, aTok))
      .send({ toConversationId: String(dst._id) });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});

// ── User Blocking — REST ──────────────────────────────────────────────────────

describe('GET /v1/blocks', () => {
  it('returns empty list when no blocks exist', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app).get('/v1/blocks').set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
    expect(res.body.blocks).toEqual([]);
  });

  it('returns only blocks created by the current user', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    await Block.create({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });
    await Block.create({ tenantId: t.apiKey, blockerId: 'carol', blockedId: 'alice' }); // different blocker

    const res = await request(app).get('/v1/blocks').set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
    expect(res.body.blocks).toHaveLength(1);
    expect(res.body.blocks[0].userId).toBe('bob');
  });
});

describe('POST /v1/blocks', () => {
  it('blocks a user and returns blocked:true', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/blocks')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ userId: 'bob' });

    expect(res.status).toBe(200);
    expect(res.body.blocked).toBe(true);
    expect(res.body.userId).toBe('bob');

    const exists = await Block.exists({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });
    expect(exists).not.toBeNull();
  });

  it('is idempotent — second block returns 200', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    await request(app).post('/v1/blocks').set(chatHeaders(t.apiKey, aTok)).send({ userId: 'bob' });
    const res = await request(app).post('/v1/blocks').set(chatHeaders(t.apiKey, aTok)).send({ userId: 'bob' });

    expect(res.status).toBe(200);
  });

  it('returns 400 when trying to block yourself', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/blocks')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ userId: 'alice' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
  });

  it('returns 400 when userId is missing', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/blocks')
      .set(chatHeaders(t.apiKey, aTok))
      .send({});

    expect(res.status).toBe(400);
  });
});

describe('DELETE /v1/blocks/:userId', () => {
  it('removes an existing block', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    await Block.create({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });

    const res = await request(app)
      .delete('/v1/blocks/bob')
      .set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
    expect(res.body.blocked).toBe(false);

    const exists = await Block.exists({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });
    expect(exists).toBeNull();
  });

  it('is idempotent — unblocking a non-blocked user returns 200', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .delete('/v1/blocks/nobody')
      .set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
  });
});

describe('POST /v1/conversations — block enforcement', () => {
  it('returns 403 when the caller has blocked the recipient', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    await Block.create({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ recipientId: 'bob' });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('returns 403 when the recipient has blocked the caller', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    await Block.create({ tenantId: t.apiKey, blockerId: 'bob', blockedId: 'alice' });

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ recipientId: 'bob' });

    expect(res.status).toBe(403);
  });

  it('allows DM creation when no block exists', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ recipientId: 'bob' });

    expect(res.status).toBe(201);
  });
});

describe('message:send — block enforcement (DM)', () => {
  it('silently drops the message and emits no error when sender is blocked', async () => {
    const t    = await createTenant('Block App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const bTok = signToken('bob',   'Bob',   t.apiSecret);

    const conv   = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    // alice blocks bob
    await Block.create({ tenantId: t.apiKey, blockerId: 'alice', blockedId: 'bob' });

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    let receivedNew   = false;
    let receivedError = false;
    alice.on('message:new', () => { receivedNew   = true; });
    bob.on('error',         () => { receivedError = true; });

    bob.emit('message:send', { conversationId: convId, text: 'hello' });

    // Wait briefly — neither event should fire
    await new Promise((r) => setTimeout(r, 150));

    expect(receivedNew).toBe(false);
    expect(receivedError).toBe(false);

    disconnectAll(alice, bob);
  });
});

// ── Link preview utility — unit tests ────────────────────────────────────────

describe('extractUrls', () => {
  it('extracts http and https URLs from text', () => {
    const urls = extractUrls('Check https://example.com and http://foo.bar/path?q=1');
    expect(urls).toContain('https://example.com');
    expect(urls).toContain('http://foo.bar/path?q=1');
  });

  it('deduplicates repeated URLs', () => {
    const urls = extractUrls('https://example.com and https://example.com again');
    expect(urls).toHaveLength(1);
  });

  it('limits output to 3 URLs', () => {
    const text = 'https://a.example.com https://b.example.com https://c.example.com https://d.example.com';
    expect(extractUrls(text)).toHaveLength(3);
  });

  it('returns empty array for text with no URLs', () => {
    expect(extractUrls('no links here')).toEqual([]);
  });

  it('returns empty array for empty/null input', () => {
    expect(extractUrls('')).toEqual([]);
    expect(extractUrls(null)).toEqual([]);
  });
});

describe('fetchPreview', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  function mockFetch(html) {
    const encoder = new TextEncoder();
    const chunk   = encoder.encode(html);
    global.fetch  = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => 'text/html; charset=utf-8' },
      body: {
        getReader: () => {
          let sent = false;
          return {
            read:   async () => sent ? { done: true } : (sent = true, { done: false, value: chunk }),
            cancel: () => {},
          };
        },
      },
    });
  }

  // A literal public IP skips DNS resolution in the SSRF guard, keeping these
  // fetch-mocked unit tests hermetic (no real network lookup).
  const PUBLIC_URL = 'https://1.1.1.1';

  it('extracts og:title, og:description, og:image', async () => {
    mockFetch(`<html><head>
      <meta property="og:title" content="My Page Title">
      <meta property="og:description" content="A description here">
      <meta property="og:image" content="https://example.com/img.png">
    </head></html>`);

    const preview = await fetchPreview(PUBLIC_URL);
    expect(preview).toMatchObject({
      url:         PUBLIC_URL,
      title:       'My Page Title',
      description: 'A description here',
      imageUrl:    'https://example.com/img.png',
    });
  });

  it('returns null when response is not ok', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404, headers: { get: () => 'text/html' } });
    expect(await fetchPreview(PUBLIC_URL)).toBeNull();
  });

  it('returns null when content-type is not text/html', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
    });
    expect(await fetchPreview(PUBLIC_URL)).toBeNull();
  });

  it('returns null when no OG tags are present', async () => {
    mockFetch('<html><head><title>No OG tags</title></head></html>');
    expect(await fetchPreview(PUBLIC_URL)).toBeNull();
  });

  it('returns null on fetch error', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network failure'));
    expect(await fetchPreview(PUBLIC_URL)).toBeNull();
  });

  // ── SSRF protection ──────────────────────────────────────────────────────
  // The guard runs before fetch(), so a private/loopback/metadata target must
  // return null without fetch ever being called.
  it('blocks loopback, private, link-local and reserved targets without fetching', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    const blocked = [
      'http://127.0.0.1/',
      'http://10.0.0.5/',
      'http://192.168.1.1/admin',
      'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data/', // cloud metadata
      'http://[::1]/',
    ];
    for (const url of blocked) {
      expect(await fetchPreview(url)).toBeNull();
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('blocks non-http(s) protocols and non-standard ports', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    expect(await fetchPreview('ftp://1.1.1.1/')).toBeNull();
    expect(await fetchPreview('http://1.1.1.1:8080/')).toBeNull();
    expect(await fetchPreview('http://1.1.1.1:22/')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('isUrlSafe allows public hosts and rejects private ones', async () => {
    expect(await isUrlSafe('https://1.1.1.1')).toBe(true);
    expect(await isUrlSafe('http://127.0.0.1')).toBe(false);
    expect(await isUrlSafe('http://169.254.169.254')).toBe(false);
  });
});

describe('fetchLinkPreviews', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('returns empty array when text has no URLs', async () => {
    expect(await fetchLinkPreviews('no links')).toEqual([]);
  });

  it('returns empty array when all fetches fail', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('fail'));
    const result = await fetchLinkPreviews('see https://example.com for details');
    expect(result).toEqual([]);
  });
});
