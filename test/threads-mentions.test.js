require('./env-setup');
const request      = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { app }      = require('../src/server');
const Conversation = require('../src/models/Conversation');
const Message      = require('../src/models/Message');
const UserConversationState = require('../src/models/UserConversationState');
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

// ── Threaded replies (replyTo) ────────────────────────────────────────────────

describe('Threaded replies — message:send with replyTo', () => {
  it('attaches a replyTo snapshot to the new message', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const original = await Message.create({ tenantId: t.apiKey, conversationId: conv._id, senderId: 'bob', text: 'Hello Alice' });

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const newMsgP = once(alice, 'message:new');
    bob.emit('message:send', {
      conversationId: convId,
      text: 'Replying!',
      replyTo: { messageId: String(original._id) },
    });

    const { message } = await newMsgP;

    expect(message.replyTo).toBeDefined();
    expect(String(message.replyTo.messageId)).toBe(String(original._id));
    expect(message.replyTo.senderId).toBe('bob');
    expect(message.replyTo.text).toBe('Hello Alice');

    disconnectAll(alice, bob);
  });

  it('truncates the replyTo snapshot text to 200 chars', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const longText = 'x'.repeat(300);
    const original = await Message.create({ tenantId: t.apiKey, conversationId: conv._id, senderId: 'alice', text: longText });

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const newMsgP = once(bob, 'message:new');
    alice.emit('message:send', {
      conversationId: convId,
      text: 'reply',
      replyTo: { messageId: String(original._id) },
    });

    const { message } = await newMsgP;
    expect(message.replyTo.text.length).toBe(200);

    disconnectAll(alice, bob);
  });

  it('returns NOT_FOUND error for a non-existent replyTo messageId', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice  = await connectAndJoin(t.apiKey, aTok, convId);
    const errP   = once(alice, 'error');

    alice.emit('message:send', {
      conversationId: convId,
      text: 'reply',
      replyTo: { messageId: '000000000000000000000000' },
    });

    const err = await errP;
    expect(err.code).toBe('NOT_FOUND');

    disconnectAll(alice);
  });

  it('returns INVALID_PAYLOAD for a malformed replyTo messageId', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const errP  = once(alice, 'error');

    alice.emit('message:send', {
      conversationId: convId,
      text: 'reply',
      replyTo: { messageId: 'not-an-object-id' },
    });

    const err = await errP;
    expect(err.code).toBe('INVALID_PAYLOAD');

    disconnectAll(alice);
  });

  it('returns NOT_FOUND when replyTo message belongs to a different conversation', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv1 = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const conv2 = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'carol'] });

    const original = await Message.create({ tenantId: t.apiKey, conversationId: conv2._id, senderId: 'carol', text: 'Other convo' });

    const alice = await connectAndJoin(t.apiKey, aTok, String(conv1._id));
    const errP  = once(alice, 'error');

    alice.emit('message:send', {
      conversationId: String(conv1._id),
      text: 'reply',
      replyTo: { messageId: String(original._id) },
    });

    const err = await errP;
    expect(err.code).toBe('NOT_FOUND');

    disconnectAll(alice);
  });

  it('message:send without replyTo sends plain message with no replyTo field', async () => {
    const t      = await createTenant('Reply App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const newMsgP = once(alice, 'message:new');
    bob.emit('message:send', { conversationId: convId, text: 'plain' });

    const { message } = await newMsgP;
    expect(message.replyTo).toBeUndefined();

    disconnectAll(alice, bob);
  });
});

// ── @mentions ─────────────────────────────────────────────────────────────────

describe('@mentions — message:send with mentions', () => {
  it('emits mention:received to the mentioned user\'s personal room', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    // Alice connects (personal room auto-joined on connection)
    const alice = await connect(t.apiKey, aTok);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const mentionP = once(alice, 'mention:received');
    bob.emit('message:send', {
      conversationId: convId,
      text: 'Hey @alice',
      mentions: ['alice'],
    });

    const mention = await mentionP;
    expect(mention.conversationId).toBe(convId);
    expect(mention.fromUserId).toBe('bob');
    expect(mention.messageId).toBeDefined();

    disconnectAll(alice, bob);
  });

  it('persists mentions array on the message document', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const newMsgP = once(alice, 'message:new');
    bob.emit('message:send', { conversationId: convId, text: 'Hey @alice', mentions: ['alice'] });

    const { message } = await newMsgP;
    expect(message.mentions).toEqual(['alice']);

    disconnectAll(alice, bob);
  });

  it('increments unreadMentions in UserConversationState', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    // Alice must have a UCS record for increment to work (requires conversation:join first)
    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    await new Promise((r) => setTimeout(r, 50)); // let UCS upsert settle

    const bob = await connectAndJoin(t.apiKey, bTok, convId);

    const mentionP = once(alice, 'mention:received');
    bob.emit('message:send', { conversationId: convId, text: '@alice hi', mentions: ['alice'] });
    await mentionP;

    await new Promise((r) => setTimeout(r, 50)); // let async increment settle

    const state = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'alice', conversationId: conv._id });
    expect(state).not.toBeNull();
    expect(state.unreadMentions).toBe(1);

    disconnectAll(alice, bob);
  });

  it('deduplicates mentions and removes the sender', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const bob   = await connectAndJoin(t.apiKey, bTok, convId);

    const newMsgP = once(alice, 'message:new');
    // bob mentions alice twice and also mentions himself (should be removed)
    bob.emit('message:send', {
      conversationId: convId,
      text: 'text',
      mentions: ['alice', 'alice', 'bob'],
    });

    const { message } = await newMsgP;
    expect(message.mentions).toEqual(['alice']);

    disconnectAll(alice, bob);
  });

  it('returns INVALID_PAYLOAD when mentions contains a non-participant', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const errP  = once(alice, 'error');

    alice.emit('message:send', {
      conversationId: convId,
      text: 'hey',
      mentions: ['carol'], // not in conversation
    });

    const err = await errP;
    expect(err.code).toBe('INVALID_PAYLOAD');

    disconnectAll(alice);
  });

  it('returns INVALID_PAYLOAD when mentions array exceeds 20 items', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    const errP  = once(alice, 'error');

    alice.emit('message:send', {
      conversationId: convId,
      text: 'hey',
      mentions: Array.from({ length: 21 }, (_, i) => `user${i}`),
    });

    const err = await errP;
    expect(err.code).toBe('INVALID_PAYLOAD');

    disconnectAll(alice);
  });

  it('resets unreadMentions to 0 on message:read', async () => {
    const t      = await createTenant('Mention App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);
    const bTok   = signToken('bob',   'Bob',   t.apiSecret);

    const conv  = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });
    const convId = String(conv._id);

    const alice = await connectAndJoin(t.apiKey, aTok, convId);
    await new Promise((r) => setTimeout(r, 50));

    const bob = await connectAndJoin(t.apiKey, bTok, convId);

    // Send a message that mentions alice
    const mentionP = once(alice, 'mention:received');
    bob.emit('message:send', { conversationId: convId, text: '@alice', mentions: ['alice'] });
    await mentionP;
    await new Promise((r) => setTimeout(r, 50));

    const before = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'alice', conversationId: conv._id });
    expect(before.unreadMentions).toBe(1);

    // Alice reads the conversation
    alice.emit('message:read', { conversationId: convId });
    await new Promise((r) => setTimeout(r, 100));

    const after = await UserConversationState.findOne({ tenantId: t.apiKey, userId: 'alice', conversationId: conv._id });
    expect(after.unreadMentions).toBe(0);

    disconnectAll(alice, bob);
  });
});

// ── GET /v1/conversations/unread — mention counts ─────────────────────────────

describe('GET /v1/conversations/unread — mentions', () => {
  it('returns mentions and totalMentions in the response', async () => {
    const t      = await createTenant('Unread App');
    const aTok   = signToken('alice', 'Alice', t.apiSecret);

    const conv = await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });

    // Seed unreadMentions directly
    await UserConversationState.create({
      tenantId:        t.apiKey,
      userId:          'alice',
      conversationId:  conv._id,
      lastDeliveredAt: new Date(),
      unreadMentions:  3,
    });

    const res = await request(app)
      .get('/v1/conversations/unread')
      .set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
    expect(res.body.mentions).toBeDefined();
    expect(res.body.totalMentions).toBe(3);
    expect(res.body.mentions[String(conv._id)]).toBe(3);
  });

  it('returns empty mentions object when no mentions are pending', async () => {
    const t     = await createTenant('Unread App');
    const aTok  = signToken('alice', 'Alice', t.apiSecret);

    await Conversation.create({ tenantId: t.apiKey, type: 'dm', participants: ['alice', 'bob'] });

    const res = await request(app)
      .get('/v1/conversations/unread')
      .set(chatHeaders(t.apiKey, aTok));

    expect(res.status).toBe(200);
    expect(res.body.mentions).toEqual({});
    expect(res.body.totalMentions).toBe(0);
  });
});
