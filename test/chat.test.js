const request  = require('supertest');
const { app }  = require('../src/server');
const Message  = require('../src/models/Message');
const {
  connectDb, disconnectDb, clearDb,
  createTenant, signToken, chatHeaders,
} = require('./helpers');

beforeAll(() => connectDb());
afterAll(() => disconnectDb());
beforeEach(() => clearDb());

// ── Conversations ─────────────────────────────────────────────────────────────

describe('POST /v1/conversations', () => {
  it('creates a 1-on-1 DM', async () => {
    const t     = await createTenant('DM App');
    const token = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, token))
      .send({ recipientId: 'bob' });

    expect(res.status).toBe(201);
    expect(res.body.conversation.type).toBe('dm');
    expect(res.body.conversation.participants).toEqual(expect.arrayContaining(['alice', 'bob']));
  });

  it('is idempotent — returns existing DM on second call', async () => {
    const t     = await createTenant('DM App');
    const token = signToken('alice', 'Alice', t.apiSecret);

    const r1 = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, token))
      .send({ recipientId: 'bob' });

    const r2 = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, token))
      .send({ recipientId: 'bob' });

    expect(r1.body.conversation._id).toBe(r2.body.conversation._id);
  });

  it('rejects self-DM', async () => {
    const t     = await createTenant('DM App');
    const token = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, token))
      .send({ recipientId: 'alice' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
  });

  it('rejects missing recipientId', async () => {
    const t     = await createTenant('DM App');
    const token = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, token))
      .send({});

    expect(res.status).toBe(400);
  });

  it('rejects request without auth', async () => {
    const res = await request(app).post('/v1/conversations').send({ recipientId: 'bob' });
    expect(res.status).toBe(401);
  });
});

describe('GET /v1/conversations', () => {
  it("lists only the current user's conversations", async () => {
    const t      = await createTenant('List App');
    const alice  = signToken('alice', 'Alice', t.apiSecret);
    const bob    = signToken('bob',   'Bob',   t.apiSecret);

    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'bob' });
    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'carol' });
    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, bob)).send({ recipientId: 'carol' });

    const res = await request(app).get('/v1/conversations').set(chatHeaders(t.apiKey, alice));
    expect(res.status).toBe(200);
    expect(res.body.conversations.length).toBe(2);
    expect(res.body.nextCursor).toBeNull();
  });

  it('includes presenceMap for all participants in the page', async () => {
    const t     = await createTenant('Presence List App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'bob' });
    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'carol' });

    const res = await request(app).get('/v1/conversations').set(chatHeaders(t.apiKey, alice));
    expect(res.status).toBe(200);
    expect(res.body.presenceMap).toBeDefined();
    expect(typeof res.body.presenceMap).toBe('object');
    // bob and carol are offline; alice (self) is excluded
    expect(res.body.presenceMap['bob']).toBe(false);
    expect(res.body.presenceMap['carol']).toBe(false);
    expect(res.body.presenceMap['alice']).toBeUndefined();
  });

  it('returns nextCursor when more conversations exist', async () => {
    const t     = await createTenant('Pagination App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    // Create 3 conversations for alice
    for (const id of ['bob', 'carol', 'dave']) {
      await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: id });
    }

    const res = await request(app)
      .get('/v1/conversations?limit=2')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.conversations.length).toBe(2);
    expect(typeof res.body.nextCursor).toBe('string');
  });

  it('loads the next page using nextCursor', async () => {
    const t     = await createTenant('Pagination App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    for (const id of ['bob', 'carol', 'dave']) {
      await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: id });
    }

    const page1 = await request(app)
      .get('/v1/conversations?limit=2')
      .set(chatHeaders(t.apiKey, alice));

    const page2 = await request(app)
      .get(`/v1/conversations?limit=2&before=${page1.body.nextCursor}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(page2.status).toBe(200);
    expect(page2.body.conversations.length).toBe(1);
    expect(page2.body.nextCursor).toBeNull();

    // No overlap between pages
    const ids1 = page1.body.conversations.map(c => c._id);
    const ids2 = page2.body.conversations.map(c => c._id);
    expect(ids1.some(id => ids2.includes(id))).toBe(false);
  });

  it('rejects limit above 50', async () => {
    const t     = await createTenant('Pagination App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const res   = await request(app)
      .get('/v1/conversations?limit=100')
      .set(chatHeaders(t.apiKey, alice));
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/conversations/unread', () => {
  it('returns zero unread counts for a fresh conversation', async () => {
    const t     = await createTenant('Unread App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'bob' });

    const res = await request(app)
      .get('/v1/conversations/unread')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(typeof res.body.total).toBe('number');
    expect(res.body.unread).toBeDefined();
  });

  it('counts messages not sent by the viewer as unread', async () => {
    const t     = await createTenant('Unread App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    // Seed a message from bob to alice directly in DB (bypass socket for REST test)
    await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'bob', text: 'hey alice',
    });

    const res = await request(app)
      .get('/v1/conversations/unread')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.unread[convId]).toBe(1);
  });
});

describe('GET /v1/conversations/:id', () => {
  it('returns the conversation for a participant', async () => {
    const t     = await createTenant('Get Conv App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const id = conv.body.conversation._id;

    const res = await request(app)
      .get(`/v1/conversations/${id}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.conversation._id).toBe(id);
  });

  it('returns 404 for a non-participant', async () => {
    const t     = await createTenant('Get Conv App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const carol = signToken('carol', 'Carol', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const id = conv.body.conversation._id;

    const res = await request(app)
      .get(`/v1/conversations/${id}`)
      .set(chatHeaders(t.apiKey, carol));

    expect(res.status).toBe(404);
  });
});

describe('GET /v1/conversations/:id/messages', () => {
  it('returns paginated message history', async () => {
    const t     = await createTenant('Msgs App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const id = conv.body.conversation._id;

    await Message.insertMany([
      { tenantId: t.apiKey, conversationId: id, senderId: 'alice', text: 'msg1' },
      { tenantId: t.apiKey, conversationId: id, senderId: 'bob',   text: 'msg2' },
      { tenantId: t.apiKey, conversationId: id, senderId: 'alice', text: 'msg3' },
    ]);

    const res = await request(app)
      .get(`/v1/conversations/${id}/messages`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.messages.length).toBe(3);
  });

  it('respects limit parameter', async () => {
    const t     = await createTenant('Msgs App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const id = conv.body.conversation._id;

    await Message.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        tenantId: t.apiKey, conversationId: id, senderId: 'alice', text: `msg${i}`,
      }))
    );

    const res = await request(app)
      .get(`/v1/conversations/${id}/messages?limit=2`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.messages.length).toBe(2);
    expect(res.body.nextCursor).toBeTruthy();
  });
});

// ── Groups ────────────────────────────────────────────────────────────────────

describe('POST /v1/groups', () => {
  it('creates a group conversation', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Team Chat', memberIds: ['bob', 'carol'] });

    expect(res.status).toBe(201);
    expect(res.body.group.type).toBe('group');
    expect(res.body.group.name).toBe('Team Chat');
    expect(res.body.group.participants).toEqual(expect.arrayContaining(['alice', 'bob', 'carol']));
    expect(res.body.group.createdBy).toBe('alice');
  });

  it('rejects group with no members (solo group)', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Solo', memberIds: ['alice'] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
  });

  it('rejects missing name', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ memberIds: ['bob'] });

    expect(res.status).toBe(400);
  });
});

describe('GET /v1/groups/:id', () => {
  it('returns group for a member', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Squad', memberIds: ['bob'] });

    const res = await request(app)
      .get(`/v1/groups/${g.body.group._id}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.group._id).toBe(g.body.group._id);
  });

  it('returns 404 for non-member', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const carol = signToken('carol', 'Carol', t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Secret', memberIds: ['bob'] });

    const res = await request(app)
      .get(`/v1/groups/${g.body.group._id}`)
      .set(chatHeaders(t.apiKey, carol));

    expect(res.status).toBe(404);
  });
});

describe('PATCH /v1/groups/:id/members', () => {
  it('adds new members', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Growing', memberIds: ['bob'] });
    const gid = g.body.group._id;

    const res = await request(app)
      .patch(`/v1/groups/${gid}/members`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ add: ['carol', 'dave'] });

    expect(res.status).toBe(200);
    expect(res.body.group.participants).toEqual(
      expect.arrayContaining(['alice', 'bob', 'carol', 'dave'])
    );
    expect(res.body.added).toEqual(expect.arrayContaining(['carol', 'dave']));
  });

  it('allows any member to remove themselves (leave)', async () => {
    const t   = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob',   'Bob',   t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Group', memberIds: ['bob', 'carol'] });
    const gid = g.body.group._id;

    const res = await request(app)
      .patch(`/v1/groups/${gid}/members`)
      .set(chatHeaders(t.apiKey, bob))
      .send({ remove: ['bob'] });

    expect(res.status).toBe(200);
    expect(res.body.group.participants).not.toContain('bob');
  });

  it('forbids non-creator from removing others', async () => {
    const t   = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob',   'Bob',   t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Group', memberIds: ['bob', 'carol'] });
    const gid = g.body.group._id;

    const res = await request(app)
      .patch(`/v1/groups/${gid}/members`)
      .set(chatHeaders(t.apiKey, bob))
      .send({ remove: ['carol'] });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('rejects removal that would drop below 2 members', async () => {
    const t     = await createTenant('Group App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const g = await request(app)
      .post('/v1/groups')
      .set(chatHeaders(t.apiKey, alice))
      .send({ name: 'Tiny', memberIds: ['bob'] });
    const gid = g.body.group._id;

    // alice is creator — tries to remove bob (leaving solo)
    const res = await request(app)
      .patch(`/v1/groups/${gid}/members`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ remove: ['bob'] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
  });
});

// ── Message editing ───────────────────────────────────────────────────────────

describe('PUT /v1/messages/:id', () => {
  it('allows sender to edit their message', async () => {
    const t     = await createTenant('Edit App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'original text',
    });

    const res = await request(app)
      .put(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ text: 'edited text' });

    expect(res.status).toBe(200);
    expect(res.body.message.text).toBe('edited text');
    expect(res.body.message.edits.length).toBe(1);
    expect(res.body.message.edits[0].text).toBe('original text');
  });

  it('stores multiple edit history entries', async () => {
    const t     = await createTenant('Edit App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'v1',
    });

    await request(app)
      .put(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ text: 'v2' });

    const res = await request(app)
      .put(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ text: 'v3' });

    expect(res.status).toBe(200);
    expect(res.body.message.text).toBe('v3');
    expect(res.body.message.edits.length).toBe(2);
  });

  it('prevents editing another user\'s message', async () => {
    const t     = await createTenant('Edit App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'alice wrote this',
    });

    const res = await request(app)
      .put(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, bob))
      .send({ text: 'bob tries to edit' });

    expect(res.status).toBe(404);
  });

  it('rejects blank text', async () => {
    const t     = await createTenant('Edit App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'hi',
    });

    const res = await request(app)
      .put(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ text: '   ' });

    expect(res.status).toBe(400);
  });
});

// ── Message deletion ──────────────────────────────────────────────────────────

describe('DELETE /v1/messages/:id', () => {
  async function setup() {
    const t     = await createTenant('Del App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'to be deleted',
    });

    return { t, alice, bob, convId, msg };
  }

  it('sender can hard-delete their own message', async () => {
    const { t, alice, msg } = await setup();

    const res = await request(app)
      .delete(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
    expect(res.body.messageId).toBe(String(msg._id));

    const gone = await Message.findById(msg._id);
    expect(gone).toBeNull();
  });

  it('returns 404 when non-sender tries to delete', async () => {
    const { t, bob, msg } = await setup();

    const res = await request(app)
      .delete(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, bob));

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');

    const still = await Message.findById(msg._id);
    expect(still).not.toBeNull();
  });

  it('returns 404 for a message that does not exist', async () => {
    const { t, alice } = await setup();
    const fakeId = new (require('mongoose').Types.ObjectId)();

    const res = await request(app)
      .delete(`/v1/messages/${fakeId}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(404);
  });

  it('returns 400 for an invalid message ID', async () => {
    const { t, alice } = await setup();

    const res = await request(app)
      .delete('/v1/messages/not-an-id')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ID');
  });

  it('returns 401 without auth', async () => {
    const { msg } = await setup();

    const res = await request(app).delete(`/v1/messages/${msg._id}`);
    expect(res.status).toBe(401);
  });

  it('updates conversation lastMessage after deletion', async () => {
    const { t, alice, convId, msg } = await setup();

    const earlier = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'earlier message',
      createdAt: new Date(Date.now() - 5000),
    });

    // Delete the newer message
    await request(app)
      .delete(`/v1/messages/${msg._id}`)
      .set(chatHeaders(t.apiKey, alice));

    const { Conversation } = require('../src/models/Conversation') || {};
    const ConvModel = require('../src/models/Conversation');
    const updated = await ConvModel.findById(convId);
    expect(updated.lastMessage.text).toBe('earlier message');
  });
});

// ── Reactions ─────────────────────────────────────────────────────────────────

describe('POST /v1/messages/:id/reactions', () => {
  async function setup() {
    const t     = await createTenant('React App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob',   'Bob',   t.apiSecret);

    const conv = await request(app)
      .post('/v1/conversations')
      .set(chatHeaders(t.apiKey, alice))
      .send({ recipientId: 'bob' });
    const convId = conv.body.conversation._id;

    const msg = await Message.create({
      tenantId: t.apiKey, conversationId: convId,
      senderId: 'alice', text: 'react to me',
    });

    return { t, alice, bob, convId, msg };
  }

  it('adds a reaction and returns updated message', async () => {
    const { t, alice, msg } = await setup();

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '👍' });

    expect(res.status).toBe(200);
    expect(res.body.message.reactions).toHaveLength(1);
    expect(res.body.message.reactions[0].emoji).toBe('👍');
    expect(res.body.message.reactions[0].userId).toBe('alice');
  });

  it('removes the reaction when toggled a second time', async () => {
    const { t, alice, msg } = await setup();

    await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '👍' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '👍' });

    expect(res.status).toBe(200);
    expect(res.body.message.reactions).toHaveLength(0);
  });

  it('allows two users to add the same emoji independently', async () => {
    const { t, alice, bob, msg } = await setup();

    await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '❤️' });

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, bob))
      .send({ emoji: '❤️' });

    expect(res.status).toBe(200);
    expect(res.body.message.reactions).toHaveLength(2);
  });

  it('returns 404 when a non-participant tries to react', async () => {
    const { t, msg } = await setup();
    const carol = signToken('carol', 'Carol', t.apiSecret);

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, carol))
      .send({ emoji: '👍' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('returns 400 for a blank emoji', async () => {
    const { t, alice, msg } = await setup();

    const res = await request(app)
      .post(`/v1/messages/${msg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '   ' });

    expect(res.status).toBe(400);
  });

  it('returns 404 for a deleted message', async () => {
    const { t, alice, msg } = await setup();

    await msg.deleteOne();
    const deletedMsg = await Message.create({
      tenantId: t.apiKey, conversationId: msg.conversationId,
      senderId: 'alice', text: 'deleted', deleted: true,
    });

    const res = await request(app)
      .post(`/v1/messages/${deletedMsg._id}/reactions`)
      .set(chatHeaders(t.apiKey, alice))
      .send({ emoji: '👍' });

    expect(res.status).toBe(404);
  });
});

// ── File upload ────────────────────────────────────────────────────────────────

describe('POST /v1/upload', () => {
  async function setup() {
    const t     = await createTenant('Upload App');
    const token = signToken('alice', 'Alice', t.apiSecret);
    return { t, token };
  }

  it('uploads a JPEG and returns an attachment object', async () => {
    const { t, token } = await setup();
    // Minimal valid 1×1 JPEG
    const jpegBuf = Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U' +
      'HRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAARCAABAAEDASIA' +
      'AhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAU' +
      'AQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8A' +
      'sAABmX/9k=',
      'base64'
    );

    const res = await request(app)
      .post('/v1/upload')
      .set(chatHeaders(t.apiKey, token))
      .attach('file', jpegBuf, { filename: 'photo.jpg', contentType: 'image/jpeg' });

    expect(res.status).toBe(201);
    expect(res.body.attachment).toBeDefined();
    expect(res.body.attachment.url).toMatch(/\/uploads\//);
    expect(res.body.attachment.name).toBe('photo.jpg');
    expect(res.body.attachment.mimeType).toBe('image/jpeg');
    expect(typeof res.body.attachment.size).toBe('number');
    expect(res.body.attachment.key).toBeDefined();
  });

  it('rejects an unsupported MIME type', async () => {
    const { t, token } = await setup();

    const res = await request(app)
      .post('/v1/upload')
      .set(chatHeaders(t.apiKey, token))
      .attach('file', Buffer.from('#!/bin/sh\necho hi'), { filename: 'script.sh', contentType: 'application/x-sh' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a request with no file field', async () => {
    const { t, token } = await setup();

    const res = await request(app)
      .post('/v1/upload')
      .set(chatHeaders(t.apiKey, token))
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('returns 401 without auth', async () => {
    const { t } = await setup();

    const res = await request(app)
      .post('/v1/upload')
      .set('X-Relay-Api-Key', t.apiKey)
      .attach('file', Buffer.from('hi'), { filename: 'hi.txt', contentType: 'text/plain' });

    expect(res.status).toBe(401);
  });
});

// ── User presence ─────────────────────────────────────────────────────────────

describe('GET /v1/users/presence', () => {
  it('returns presenceMap and statusMap for offline users', async () => {
    const t     = await createTenant('Presence App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .get('/v1/users/presence?userIds=bob,carol')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.presenceMap).toEqual({ bob: false, carol: false });
    expect(res.body.statusMap).toEqual({ bob: 'online', carol: 'online' });
  });

  it('rejects missing userIds param', async () => {
    const t     = await createTenant('Presence App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .get('/v1/users/presence')
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(400);
  });

  it('rejects more than 100 user IDs', async () => {
    const t     = await createTenant('Presence App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const ids   = Array.from({ length: 101 }, (_, i) => `user${i}`).join(',');

    const res = await request(app)
      .get(`/v1/users/presence?userIds=${ids}`)
      .set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(400);
  });
});

// ── User status ───────────────────────────────────────────────────────────────

describe('PUT /v1/users/me/status', () => {
  it('sets status and returns it', async () => {
    const t     = await createTenant('Status App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .put('/v1/users/me/status')
      .set(chatHeaders(t.apiKey, alice))
      .send({ status: 'busy' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('busy');
  });

  it('persists status — reflected in subsequent presence query', async () => {
    const t     = await createTenant('Status App');
    const alice = signToken('alice', 'Alice', t.apiSecret);
    const bob   = signToken('bob', 'Bob', t.apiSecret);

    await request(app)
      .put('/v1/users/me/status')
      .set(chatHeaders(t.apiKey, alice))
      .send({ status: 'away' });

    const res = await request(app)
      .get('/v1/users/presence?userIds=alice')
      .set(chatHeaders(t.apiKey, bob));

    expect(res.status).toBe(200);
    expect(res.body.statusMap.alice).toBe('away');
  });

  it('rejects an invalid status value', async () => {
    const t     = await createTenant('Status App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .put('/v1/users/me/status')
      .set(chatHeaders(t.apiKey, alice))
      .send({ status: 'invisible' });

    expect(res.status).toBe(400);
  });

  it('rejects missing status field', async () => {
    const t     = await createTenant('Status App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    const res = await request(app)
      .put('/v1/users/me/status')
      .set(chatHeaders(t.apiKey, alice))
      .send({});

    expect(res.status).toBe(400);
  });
});

describe('GET /v1/conversations — statusMap', () => {
  it('includes statusMap with default online for all participants', async () => {
    const t     = await createTenant('Status Conv App');
    const alice = signToken('alice', 'Alice', t.apiSecret);

    await request(app).post('/v1/conversations').set(chatHeaders(t.apiKey, alice)).send({ recipientId: 'bob' });

    const res = await request(app).get('/v1/conversations').set(chatHeaders(t.apiKey, alice));

    expect(res.status).toBe(200);
    expect(res.body.statusMap).toBeDefined();
    expect(res.body.statusMap['bob']).toBe('online');
  });
});
