const { io: ioClient } = require('socket.io-client');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const Message = require('../src/models/Message');
const Conversation = require('../src/models/Conversation');
const UserConversationState = require('../src/models/UserConversationState');
const Tenant = require('../src/models/Tenant');
const config = require('../src/config');
const { app } = require('../src/server');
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

function connect(apiKey, token) {
  return new Promise((resolve, reject) => {
    const sock = ioClient(`http://localhost:${port}`, {
      auth: { apiKey, token },
      transports: ['websocket'],
      forceNew: true,
    });
    sock.on('connect', () => resolve(sock));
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

// helper — connect with a specific Origin header
function connectWithOrigin(apiKey, token, origin) {
  return new Promise((resolve, reject) => {
    const opts = {
      auth:        { apiKey, token },
      transports:  ['websocket'],
      forceNew:    true,
    };
    if (origin) opts.extraHeaders = { origin };
    const sock = ioClient(`http://localhost:${port}`, opts);
    sock.on('connect',       () => resolve(sock));
    sock.on('connect_error', reject);
  });
}

// ── Auth ──────────────────────────────────────────────────────────────────────

describe('Socket authentication', () => {
  it('connects with valid credentials', async () => {
    const t    = await createTenant('Auth App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);
    const sock = await connect(t.apiKey, tok);
    expect(sock.connected).toBe(true);
    disconnectAll(sock);
  });

  it('rejects connection without apiKey', async () => {
    await expect(connect(undefined, 'sometoken')).rejects.toBeDefined();
  });

  it('rejects connection with invalid token', async () => {
    const t = await createTenant('Auth App');
    await expect(connect(t.apiKey, 'bad.token.here')).rejects.toBeDefined();
  });

  it('rejects connection from a disabled tenant', async () => {
    const t = await createTenant('Disabled App');
    await Tenant.updateOne({ apiKey: t.apiKey }, { active: false });
    const tok = signToken('alice', 'Alice', t.apiSecret);
    await expect(connect(t.apiKey, tok)).rejects.toBeDefined();
  });
});

// ── Connection cap ────────────────────────────────────────────────────────────

describe('Socket connection cap', () => {
  it('rejects connection when tenant cap is reached', async () => {
    const t   = await createTenant('Cap App');
    const tok = signToken('alice', 'Alice', t.apiSecret);

    const original = config.rateLimit.maxConnectionsPerTenant;
    config.rateLimit.maxConnectionsPerTenant = 0;
    try {
      await expect(connect(t.apiKey, tok)).rejects.toBeDefined();
    } finally {
      config.rateLimit.maxConnectionsPerTenant = original;
    }
  });
});

// ── Origin validation ─────────────────────────────────────────────────────────

describe('Socket origin validation', () => {
  it('allows connection with no origin (native / server-side client)', async () => {
    const t    = await createTenant('Origin App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);
    const sock = await connectWithOrigin(t.apiKey, tok, null);
    expect(sock.connected).toBe(true);
    disconnectAll(sock);
  });

  it('allows connection from global CORS_ORIGINS (http://localhost:3000)', async () => {
    const t    = await createTenant('Origin App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);
    const sock = await connectWithOrigin(t.apiKey, tok, 'http://localhost:3000');
    expect(sock.connected).toBe(true);
    disconnectAll(sock);
  });

  it('allows connection from a tenant-registered origin', async () => {
    const t    = await createTenant('Origin App', ['https://myapp.example.com']);
    const tok  = signToken('alice', 'Alice', t.apiSecret);
    const sock = await connectWithOrigin(t.apiKey, tok, 'https://myapp.example.com');
    expect(sock.connected).toBe(true);
    disconnectAll(sock);
  });

  it('rejects connection from an unregistered origin', async () => {
    const t   = await createTenant('Origin App');
    const tok = signToken('alice', 'Alice', t.apiSecret);
    await expect(
      connectWithOrigin(t.apiKey, tok, 'http://evil.example.com'),
    ).rejects.toBeDefined();
  });

  it('rejects origin registered for a different tenant', async () => {
    const tA  = await createTenant('App A', ['https://app-a.example.com']);
    const tB  = await createTenant('App B');
    const tok = signToken('alice', 'Alice', tB.apiSecret);
    // App A has registered the origin, but we are connecting as App B's tenant
    await expect(
      connectWithOrigin(tB.apiKey, tok, 'https://app-a.example.com'),
    ).rejects.toBeDefined();
  });
});

// ── conversation:join ─────────────────────────────────────────────────────────

describe('conversation:join', () => {
  it('emits presence:snapshot with other participants\' presence', async () => {
    const t     = await createTenant('Join App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const sock = await connect(t.apiKey, alice);
    const snapP = once(sock, 'presence:snapshot');
    sock.emit('conversation:join', { conversationId: convId });
    const snap = await snapP;

    expect(snap.presenceMap).toBeDefined();
    expect(typeof snap.presenceMap['bob']).toBe('boolean');
    disconnectAll(sock);
  });

  it('emits error for unknown conversation', async () => {
    const t    = await createTenant('Join App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);
    const sock = await connect(t.apiKey, tok);

    const errP = once(sock, 'error');
    sock.emit('conversation:join', { conversationId: '000000000000000000000000' });
    const err = await errP;

    expect(err.code).toBe('NOT_FOUND');
    disconnectAll(sock);
  });
});

// ── message:send ──────────────────────────────────────────────────────────────

describe('message:send', () => {
  it('broadcasts message:new to all participants in the room', async () => {
    const t     = await createTenant('Msg App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);
    const bTok  = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    // small delay so both sockets finish joining
    await new Promise((r) => setTimeout(r, 80));

    const bobReceives = once(bob, 'message:new');
    alice.emit('message:send', { conversationId: convId, text: 'Hello Bob!' });

    const { message } = await bobReceives;
    expect(message.text).toBe('Hello Bob!');
    expect(message.senderId).toBe('alice');

    disconnectAll(alice, bob);
  });

  it('persists message to MongoDB', async () => {
    const t    = await createTenant('Msg App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, tok, convId);
    await new Promise((r) => setTimeout(r, 50));

    const received = once(alice, 'message:new');
    alice.emit('message:send', { conversationId: convId, text: 'persisted?' });
    await received;

    const msgs = await Message.find({ tenantId: t.apiKey, conversationId: convId });
    expect(msgs.length).toBe(1);
    expect(msgs[0].text).toBe('persisted?');
    disconnectAll(alice);
  });

  it('emits unread:update to recipient\'s personal room', async () => {
    const t     = await createTenant('Unread App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);
    const bTok  = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connect(t.apiKey, bTok); // bob connected but NOT in the room
    await new Promise((r) => setTimeout(r, 50));

    const unreadP = once(bob, 'unread:update');
    alice.emit('message:send', { conversationId: convId, text: 'ping' });
    const unread = await unreadP;

    expect(unread.conversationId).toBe(convId);
    expect(unread.count).toBeGreaterThan(0);
    disconnectAll(alice, bob);
  });

  // ── Incremental unread counter ───────────────────────────────────────────
  describe('incremental unread counter', () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    // Collect the first `n` occurrences of an event into an array.
    function collect(sock, event, n) {
      return new Promise((resolve) => {
        const got = [];
        const handler = (payload) => {
          got.push(payload);
          if (got.length >= n) { sock.off(event, handler); resolve(got); }
        };
        sock.on(event, handler);
      });
    }

    async function dmSetup(name) {
      const t    = await createTenant(name);
      const aTok = signToken('alice', 'Alice', t.apiSecret);
      const bTok = signToken('bob',   'Bob',   t.apiSecret);
      const conv = await Conversation.create({
        tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
      });
      return { t, aTok, bTok, convId: String(conv._id) };
    }

    it('increments cumulatively and persists the count', async () => {
      const { t, aTok, bTok, convId } = await dmSetup('Unread Inc');
      const alice = await connectAndJoin(t.apiKey, aTok, convId);
      const bob   = await connect(t.apiKey, bTok); // connected, not in the room
      await wait(50);

      const updatesP = collect(bob, 'unread:update', 3);
      alice.emit('message:send', { conversationId: convId, text: '1' }); await wait(40);
      alice.emit('message:send', { conversationId: convId, text: '2' }); await wait(40);
      alice.emit('message:send', { conversationId: convId, text: '3' });
      const counts = (await updatesP).map((u) => u.count);

      expect(counts).toEqual([1, 2, 3]);
      const state = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'bob', conversationId: convId });
      expect(state.unreadCount).toBe(3);
      disconnectAll(alice, bob);
    });

    it('reconciles to zero on mark-read', async () => {
      const { t, aTok, bTok, convId } = await dmSetup('Unread Read');
      const alice = await connectAndJoin(t.apiKey, aTok, convId);
      const bob   = await connect(t.apiKey, bTok);
      await wait(50);

      alice.emit('message:send', { conversationId: convId, text: 'a' }); await wait(40);
      alice.emit('message:send', { conversationId: convId, text: 'b' }); await wait(60);

      bob.emit('conversation:join', { conversationId: convId });
      await wait(50);
      const readP = once(bob, 'unread:update');
      bob.emit('message:read', { conversationId: convId });
      expect((await readP).count).toBe(0);

      const state = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'bob', conversationId: convId });
      expect(state.unreadCount).toBe(0);
      disconnectAll(alice, bob);
    });

    it('pushes the same count to all of a user\'s devices and keeps one stored row', async () => {
      const { t, aTok, bTok, convId } = await dmSetup('Unread MultiDevice');
      const alice = await connectAndJoin(t.apiKey, aTok, convId);
      const bob1  = await connect(t.apiKey, bTok);
      const bob2  = await connect(t.apiKey, bTok); // same user, second device
      await wait(50);

      const p1 = once(bob1, 'unread:update');
      const p2 = once(bob2, 'unread:update');
      alice.emit('message:send', { conversationId: convId, text: 'hi' });
      const [u1, u2] = await Promise.all([p1, p2]);

      // One message → both devices see count 1 (not 2), and there is one row.
      expect(u1.count).toBe(1);
      expect(u2.count).toBe(1);
      const rows = await UserConversationState.find({ tenantId: t.apiKey, userId: 'bob', conversationId: convId });
      expect(rows).toHaveLength(1);
      expect(rows[0].unreadCount).toBe(1);
      disconnectAll(alice, bob1, bob2);
    });

    it('decrements when the sender deletes an unread message', async () => {
      const { t, aTok, bTok, convId } = await dmSetup('Unread Delete');
      const alice = await connectAndJoin(t.apiKey, aTok, convId);
      const bob   = await connect(t.apiKey, bTok);
      await wait(50);

      const twoP = collect(bob, 'unread:update', 2);
      alice.emit('message:send', { conversationId: convId, text: 'first' });  await wait(40);
      alice.emit('message:send', { conversationId: convId, text: 'second' });
      await twoP; // bob is now at unread = 2

      const first = await Message.findOne({ tenantId: t.apiKey, conversationId: convId, text: 'first' });
      const delP  = once(bob, 'unread:update');
      await request(app).delete(`/v1/messages/${first._id}`).set(chatHeaders(t.apiKey, aTok)).expect(200);

      expect((await delP).count).toBe(1);
      const state = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'bob', conversationId: convId });
      expect(state.unreadCount).toBe(1);
      disconnectAll(alice, bob);
    });
  });

  it('returns error for non-participant trying to send', async () => {
    const t     = await createTenant('Msg App');
    const carol = signToken('carol', 'Carol', t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const sock = await connect(t.apiKey, carol);
    await new Promise((r) => setTimeout(r, 30));

    const errP = once(sock, 'error');
    sock.emit('message:send', { conversationId: convId, text: 'sneaky' });
    const err = await errP;

    expect(err.code).toBe('NOT_FOUND');
    disconnectAll(sock);
  });
});

// ── message:read ─────────────────────────────────────────────────────────────

describe('message:read', () => {
  it('marks messages read and broadcasts to room', async () => {
    const t     = await createTenant('Read App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);
    const bTok  = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    await Message.create({ tenantId: t.apiKey, conversationId: convId, senderId: 'alice', text: 'hi' });

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);
    await new Promise((r) => setTimeout(r, 80));

    const aliceReadP = once(alice, 'message:read');
    bob.emit('message:read', { conversationId: convId });
    const readEvt = await aliceReadP;

    expect(readEvt.userId).toBe('bob');
    expect(readEvt.conversationId).toBe(convId);
    expect(Array.isArray(readEvt.messageIds)).toBe(true);
    disconnectAll(alice, bob);
  });
});

// ── typing ────────────────────────────────────────────────────────────────────

describe('typing:start / typing:stop', () => {
  it('broadcasts typing:update to other participants', async () => {
    const t     = await createTenant('Typing App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);
    const bTok  = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);
    await new Promise((r) => setTimeout(r, 80));

    const typingP = once(bob, 'typing:update');
    alice.emit('typing:start', { conversationId: convId });
    const evt = await typingP;

    expect(evt.userId).toBe('alice');
    expect(evt.isTyping).toBe(true);

    const stopP = once(bob, 'typing:update');
    alice.emit('typing:stop', { conversationId: convId });
    const stopEvt = await stopP;

    expect(stopEvt.isTyping).toBe(false);
    disconnectAll(alice, bob);
  });
});

// ── disconnect ────────────────────────────────────────────────────────────────

describe('user:presence:changed', () => {
  it('fires { online: true } on partner\'s personal room when user first connects', async () => {
    const t    = await createTenant('Presence Changed App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const bTok = signToken('bob',   'Bob',   t.apiSecret);

    await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });

    // Bob connects first so he can receive the event
    const bob = await connect(t.apiKey, bTok);
    const presenceP = once(bob, 'user:presence:changed');

    const alice = await connect(t.apiKey, aTok);
    const evt = await presenceP;

    expect(evt.userId).toBe('alice');
    expect(evt.online).toBe(true);
    disconnectAll(alice, bob);
  });

  it('fires { online: false } on partner\'s personal room when user fully disconnects', async () => {
    const t    = await createTenant('Presence Changed App 2');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const bTok = signToken('bob',   'Bob',   t.apiSecret);

    await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });

    const alice = await connect(t.apiKey, aTok);
    const bob   = await connect(t.apiKey, bTok);
    // Wait for alice's connect event to reach bob before disconnecting
    await new Promise((r) => setTimeout(r, 80));

    const presenceP = once(bob, 'user:presence:changed');
    alice.disconnect();
    const evt = await presenceP;

    expect(evt.userId).toBe('alice');
    expect(evt.online).toBe(false);
    disconnectAll(bob);
  });
});

describe('disconnect', () => {
  it('broadcasts presence:update { online: false } when last socket disconnects', async () => {
    const t     = await createTenant('Presence App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);
    const bTok  = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);
    await new Promise((r) => setTimeout(r, 80));

    const offlineP = once(bob, 'presence:update');
    alice.disconnect();
    const evt = await offlineP;

    expect(evt.userId).toBe('alice');
    expect(evt.online).toBe(false);
    disconnectAll(bob);
  });
});

// ── missed message catchup ────────────────────────────────────────────────────

describe('messages:catchup', () => {
  it('replays missed messages on reconnect', async () => {
    const t    = await createTenant('Catchup App');
    const tok  = signToken('alice', 'Alice', t.apiSecret);

    const conv = await Conversation.create({
      tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'],
    });
    const convId = String(conv._id);

    // Alice joins once to establish watermark
    const sock1 = await connectAndJoin(t.apiKey, tok, convId);
    await new Promise((r) => setTimeout(r, 100));
    sock1.disconnect();
    await new Promise((r) => setTimeout(r, 100));

    // Messages sent while alice was offline
    await Message.insertMany([
      { tenantId: t.apiKey, conversationId: convId, senderId: 'bob', text: 'missed1' },
      { tenantId: t.apiKey, conversationId: convId, senderId: 'bob', text: 'missed2' },
    ]);

    // Alice reconnects
    const sock2 = await connect(t.apiKey, tok);
    const catchupP = once(sock2, 'messages:catchup');
    sock2.emit('conversation:join', { conversationId: convId });
    const { messages } = await catchupP;

    expect(messages.length).toBe(2);
    expect(messages.map((m) => m.text)).toEqual(expect.arrayContaining(['missed1', 'missed2']));
    disconnectAll(sock2);
  });
});

// ── user:status:changed ───────────────────────────────────────────────────────

describe('user:status:changed', () => {
  it('fires on partner\'s personal room when user sets status via REST', async () => {
    const request = require('supertest');
    const { app }  = require('../src/server');
    const { chatHeaders } = require('./helpers');

    const t    = await createTenant('Status Changed App');
    const aTok = signToken('alice', 'Alice', t.apiSecret);
    const bTok = signToken('bob',   'Bob',   t.apiSecret);

    await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });

    const bob       = await connect(t.apiKey, bTok);
    const statusP   = once(bob, 'user:status:changed');

    await request(app)
      .put('/v1/users/me/status')
      .set(chatHeaders(t.apiKey, aTok))
      .send({ status: 'busy' });

    const evt = await statusP;
    expect(evt.userId).toBe('alice');
    expect(evt.status).toBe('busy');
    disconnectAll(bob);
  });
});
