# SDK Usage Guide

This guide walks from zero to a working chat integration in three steps, then
covers advanced topics: token refresh, session management, and the full client
API surface.

---

## Table of Contents

1. [Quickstart](#quickstart)
2. [Authentication and JWT Tokens](#authentication-and-jwt-tokens)
3. [jQuery / HBS Integration Walkthrough](#jquery--hbs-integration-walkthrough)
4. [Token Refresh and Session Management](#token-refresh-and-session-management)
5. [Full SDK Reference](#full-sdk-reference)

---

## Quickstart

Five steps from zero to sending a first message.

### Step 1 — Provision a tenant

```bash
curl -X POST http://localhost:3001/v1/tenants \
  -H "Content-Type: application/json" \
  -H "X-Relay-Admin-Key: your-admin-key" \
  -d '{ "name": "My App" }'
```

Save the `apiKey` (goes in your frontend) and `apiSecret` (stays in your backend only). The `apiSecret` is shown once.

### Step 2 — Token endpoint on your backend

Your backend signs a JWT using the tenant's `apiSecret`. The JWT's `id` claim becomes the user's ID inside Relay.

```js
// Node.js / Express
const jwt = require('jsonwebtoken');

app.post('/relay-token', requireAuth, (req, res) => {
  const token = jwt.sign(
    { id: String(req.user.id), name: req.user.displayName },
    process.env.RELAY_API_SECRET,  // your tenant's apiSecret
    { expiresIn: '1h' }
  );
  res.json({ token });
});
```

### Step 3 — Load the SDK

**With a bundler (recommended):**

```bash
npm install @illimitable-consulting/relay-client socket.io-client
```

```js
import { RelayClient } from '@illimitable-consulting/relay-client';
```

**Browser `<script>` tag (no bundler):** Relay serves the SDK file directly — no separate install needed:

```html
<script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
<script src="/sdk/relay-client.js"></script>
```

### Step 4 — Connect and open a channel

```js
const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');

// Fetch a token from your backend and connect
const { token } = await $.getJSON('/relay-token');
await client.connectUser({ id: currentUserId, name: currentUserName }, token);

// Open a 1-on-1 channel
const channel = client.channel({ members: [currentUserId, otherUserId] });
const { messages } = await channel.watch();
messages.forEach(renderMessage);
```

### Step 5 — Send and receive

```js
// Real-time incoming messages
channel.on('message.new', ({ message }) => renderMessage(message));

// Send
$('#send-btn').on('click', async () => {
  const text = $('#msg').val().trim();
  if (!text) return;
  await channel.sendMessage({ text });
  $('#msg').val('');
});

// On logout
await client.disconnectUser();
```

---

## Authentication and JWT Tokens

### Token format

Relay validates tokens signed with your tenant's `apiSecret` using HS256.

| Claim | Required | Description |
|-------|----------|-------------|
| `id` | Yes | User ID — string, stable, unique within your tenant |
| `name` | Recommended | Display name used in typing indicators and presence |
| `exp` | Yes (via `expiresIn`) | Expiry — `jwt.sign` sets this automatically |
| `iat` | Yes (automatic) | Issued-at — `jwt.sign` sets this automatically |

```js
const token = jwt.sign(
  { id: 'user-123', name: 'Alice' },
  process.env.RELAY_API_SECRET,
  { expiresIn: '1h' }
);
```

### Where to create tokens

**Always on your backend.** The `apiSecret` must never be in frontend code. The token endpoint is a simple server route that:
1. Verifies the user is authenticated with your own auth system
2. Signs and returns a short-lived JWT

### Token lifetime

One hour is a good default. Shorter lifetimes reduce exposure if a token is compromised; longer lifetimes reduce the frequency of backend calls for mobile clients with poor connectivity.

---

## jQuery / HBS Integration Walkthrough

A complete 1-on-1 chat integration for a Handlebars-rendered web application.

### HTML skeleton

```html
<!-- src/views/chat.hbs -->
<div id="chat-container">
  <div id="messages"></div>
  <div id="typing-indicator" style="display:none">Someone is typing…</div>
  <div id="chat-input">
    <input id="msg" placeholder="Message…" />
    <button id="send-btn">Send</button>
  </div>
</div>

<script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
<script src="/sdk/relay-client.js"></script>
<script>
  const RELAY_URL = '{{relayUrl}}';
  const API_KEY   = '{{apiKey}}';
  const MY_ID     = '{{userId}}';
  const OTHER_ID  = '{{otherUserId}}';
  const MY_NAME   = '{{userName}}';
</script>
<script src="/js/chat.js"></script>
```

### chat.js

```js
// public/js/chat.js

let channel;
let nextCursor = null;

$(async () => {
  // 1. Get a fresh token from your backend
  const { token } = await $.getJSON('/relay-token');

  // 2. Connect
  const client = RelayClient.getInstance(RELAY_URL, API_KEY);
  await client.connectUser({ id: MY_ID, name: MY_NAME }, token);

  // 3. Open channel and load history
  channel = client.channel({ members: [MY_ID, OTHER_ID] });
  const result = await channel.watch();
  nextCursor = result.nextCursor;
  result.messages.slice().reverse().forEach(appendMessage); // oldest first

  // 4. Mark as read
  channel.markRead();

  // 5. Wire events
  channel.on('message.new', ({ message }) => {
    appendMessage(message);
    channel.markRead();
  });

  channel.on('message.updated', ({ message }) => {
    const el = $(`#msg-${message._id}`);
    if (el.length) el.find('.text').text(message.text).append(' <em>(edited)</em>');
  });

  channel.on('message.deleted', ({ messageId }) => {
    $(`#msg-${messageId}`).remove();
  });

  channel.on('message.reaction', ({ messageId, reactions }) => {
    $(`#msg-${messageId} .reactions`).html(
      reactions.map(r => `<span>${r.emoji} ${r.count}</span>`).join('')
    );
  });

  channel.on('typing.start', () => $('#typing-indicator').show());
  channel.on('typing.stop',  () => $('#typing-indicator').hide());

  channel.on('presence.snapshot', ({ presenceMap }) => {
    updatePresenceDot(OTHER_ID, presenceMap[OTHER_ID] ?? false);
  });
  channel.on('presence.update', ({ userId, online }) => {
    if (userId === OTHER_ID) updatePresenceDot(userId, online);
  });

  channel.on('connection.changed', ({ online }) => {
    $('#status').text(online ? '' : 'Reconnecting…');
    if (online) channel.markRead();
  });

  // 6. Load more (infinite scroll upward)
  $('#messages').on('scroll', async () => {
    if ($('#messages').scrollTop() < 100 && nextCursor && !loadingMore) {
      loadingMore = true;
      const res = await channel.getHistory({ before: nextCursor });
      nextCursor = res.nextCursor;
      res.messages.slice().reverse().forEach(prependMessage);
      loadingMore = false;
    }
  });
});

let loadingMore = false;

// Send
$('#send-btn').on('click', sendMessage);
$('#msg').on('keydown', (e) => { if (e.key === 'Enter') sendMessage(); });

async function sendMessage() {
  const text = $('#msg').val().trim();
  if (!text) return;
  $('#msg').val('');
  channel.stopTyping();
  await channel.sendMessage({ text });
}

// Typing
let typingTimer;
$('#msg').on('input', () => {
  channel.startTyping();
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => channel.stopTyping(), 2000);
});

// Render helpers
function appendMessage(msg) {
  const isMine = String(msg.senderId) === MY_ID;
  const el = $(`
    <div id="msg-${msg._id}" class="message ${isMine ? 'mine' : 'theirs'}">
      ${msg.replyTo ? `<div class="reply-preview">${msg.replyTo.text}</div>` : ''}
      ${msg.forwardedFrom ? `<div class="forwarded">Forwarded</div>` : ''}
      <span class="text">${escapeHtml(msg.text ?? '')}</span>
      <span class="time">${new Date(msg.createdAt).toLocaleTimeString()}</span>
      <span class="reactions"></span>
    </div>
  `);
  $('#messages').append(el);
  scrollToBottom();
}

function prependMessage(msg) {
  const savedTop = $('#messages')[0].scrollHeight - $('#messages').scrollTop();
  appendMessage(msg); // use same template
  const newEl = $(`#msg-${msg._id}`).detach();
  $('#messages').prepend(newEl);
  $('#messages').scrollTop($('#messages')[0].scrollHeight - savedTop);
}

function scrollToBottom() {
  const el = $('#messages')[0];
  el.scrollTop = el.scrollHeight;
}

function updatePresenceDot(userId, online) {
  $(`#presence-${userId}`).toggleClass('online', online);
}

function escapeHtml(str) {
  return $('<div>').text(str).html();
}
```

### Adding file attachments

```js
$('#attach-btn').on('click', async () => {
  const file = $('#file-input')[0].files[0];
  if (!file) return;

  const { attachment } = await channel.uploadFile(file);
  await channel.sendMessage({ attachments: [attachment] });
  $('#file-input').val('');
});
```

### Unread badges in a conversation list

```js
// Fetch initial counts
const { unread, total } = await client.getUnreadCounts();
for (const [convId, count] of Object.entries(unread)) {
  updateBadge(convId, count);
}
updateTotalBadge(total);

// Stay in sync via real-time events
client.on('unread.update', ({ conversationId, count }) => {
  updateBadge(conversationId, count);
});

function updateBadge(convId, count) {
  const el = $(`#conv-${convId} .badge`);
  el.text(count).toggle(count > 0);
}
```

### Group channels

```js
// Create
const group = client.groupChannel({ name: 'Team Chat', members: ['u2', 'u3', 'u4'] });
const { group: meta, messages } = await group.watch();

// Membership
await group.addMembers(['u5']);
await group.removeMembers([MY_ID]); // leave

// Listen for changes
group.on('member.added',   ({ userIds, members }) => refreshMemberList(members));
group.on('member.removed', ({ userIds, members }) => refreshMemberList(members));
```

---

## Token Refresh and Session Management

### Using a token provider function

Pass a **function** instead of a token string to `connectUser`. The SDK calls
it on initial connect and on every automatic reconnect (e.g. after a network
drop or app foregrounding on mobile).

```js
await client.connectUser(
  { id: userId, name: userName },
  async () => {
    const { token } = await $.getJSON('/relay-token');
    return token;
  }
);
```

If you pass a token string directly and it expires while the socket is
connected, Socket.io will attempt to reconnect using the stale token from
the original handshake and authentication will fail silently.

### Handling token expiry mid-session

Relay validates the JWT only at socket connection time. A token that expires
while a socket is open does NOT immediately disconnect the user — the session
continues until the socket drops or the user explicitly disconnects.

When a reconnect occurs (network drop, server restart), the token provider
function is invoked. If the function throws (e.g. your backend returns 401
because the user's session expired), the Socket.io reconnect loop will keep
retrying. Guard against this:

```js
await client.connectUser(
  { id: userId, name: userName },
  async () => {
    const res = await fetch('/relay-token', { credentials: 'include' });
    if (res.status === 401) {
      // User's session expired — redirect to login
      window.location.href = '/login';
      throw new Error('Session expired');
    }
    const { token } = await res.json();
    return token;
  }
);
```

### Explicit logout

Always call `disconnectUser()` on logout to release the socket connection
cleanly. This removes the user from all Socket.io rooms, stops presence
broadcasts, and fires the `connection.changed` event on active channels.

```js
async function logout() {
  await client.disconnectUser();
  // Clear local UI state
  setMessages([]);
  setConversations([]);
  // Redirect
  window.location.href = '/login';
}
```

### Multiple tabs / windows

Each browser tab creates an independent socket connection. Both tabs share
the same underlying user identity (same JWT `id`), so:
- Marking read in one tab sends an `unread:update` event that clears the badge
  in the other tab (they share the same personal room on the server).
- Messages sent from one tab appear in the other tab via the channel's `message.new` event.
- Presence shows the user as online as long as any tab is connected.

### Shared singleton across pages (SPA)

The client is a singleton keyed by `(baseUrl, apiKey)`. In a single-page
application, calling `getInstance` from any component returns the same
already-connected instance:

```js
// src/lib/relay.js
import RelayClient from './relay-client';

export const relayClient = RelayClient.getInstance(
  process.env.RELAY_URL,
  process.env.RELAY_API_KEY
);
```

If you're using a traditional multi-page app (separate page loads), call
`connectUser` once per page — the constructor will create a fresh connection.

---

## Full SDK Reference

### `RelayClient.getInstance(baseUrl, apiKey)`

Returns the singleton client. Safe to call multiple times — returns the same
instance for the same `(baseUrl, apiKey)` pair.

### `client.connectUser(user, tokenOrProvider)`

| Param | Type | Description |
|-------|------|-------------|
| `user` | `{ id: string, name?: string }` | User identity |
| `tokenOrProvider` | `string \| () => Promise<string>` | JWT or async function that returns one |

Connect before calling any channel methods. Resolves when the socket handshake completes.

### `client.disconnectUser()`

Gracefully disconnects the socket and clears internal state. Always call on logout.

### `client.channel(opts)`

Returns a `RelayChannel` for a 1-on-1 DM. Call `.watch()` to activate.

| Option | Type | Description |
|--------|------|-------------|
| `members` | `string[]` | Exactly two user IDs — `[myId, otherId]` |

### `client.groupChannel(opts)`

Returns a `RelayChannel` for a group conversation. Call `.watch()` to activate.

| Option | Type | Description |
|--------|------|-------------|
| `name` | `string` | Group display name |
| `members` | `string[]` | Other participant IDs (caller is always included) |

### `client.getConversations(opts?)`

Returns conversations for the current user sorted by most recently active, with cursor-based pagination.

```js
// First page (default limit: 20)
const { conversations, nextCursor } = await client.getConversations();

// Next page
if (nextCursor) {
  const page2 = await client.getConversations({ before: nextCursor });
}

// Custom page size (max 50)
const { conversations } = await client.getConversations({ limit: 10 });
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `limit` | number | 20 | Conversations per page (max 50) |
| `before` | string | — | `nextCursor` from the previous call |

Returns `{ conversations: Conversation[], nextCursor: string \| null, presenceMap: { [userId]: boolean } }`. `nextCursor` is `null` when the end of the list is reached. `presenceMap` covers every participant in the returned page (excluding the current user) so you can render online indicators immediately without a second request.

### `client.setStatus(status)`

Set the current user's manual status. Persists across reconnects. Broadcasts `user.status.changed` to all conversation partners immediately.

```js
await client.setStatus('busy');  // 'online' | 'busy' | 'away'

// Listen for partner status changes
client.on('user.status.changed', ({ userId, status }) => {
  updateStatusIndicator(userId, status);
});
```

| Status | Meaning |
|--------|---------|
| `online` | Available (default) |
| `busy` | Connected but busy |
| `away` | Connected but away |

Returns `{ status }`.

### `client.getUserPresence(userIds)`

Returns the current online/offline state for a list of user IDs. Use this to populate indicators on load; keep them live with `user.presence.changed` events.

```js
const { presenceMap } = await client.getUserPresence(['bob', 'carol', 'dave']);
// presenceMap === { bob: true, carol: false, dave: false }

// Live updates — no polling needed
client.on('user.presence.changed', ({ userId, online }) => {
  updateOnlineIndicator(userId, online);
});
```

| Parameter | Type | Description |
|-----------|------|-------------|
| `userIds` | `string[]` | Up to 100 user IDs |

Returns `{ presenceMap: { [userId]: boolean } }`.

### `client.getUnreadCounts()`

Returns `{ unread: { [conversationId]: number }, total: number, mentions: { [conversationId]: number }, totalMentions: number }`.

### `client.on(event, handler)`

Listen to client-level events (not scoped to a channel).

| Event | Payload | When |
|-------|---------|------|
| `unread.update` | `{ conversationId, count }` | Unread count changed for any conversation |
| `mention.received` | `{ conversationId, messageId, fromUserId }` | Current user was @mentioned in a message |
| `user.presence.changed` | `{ userId, online }` | A conversation partner came online or went offline |
| `user.status.changed` | `{ userId, status }` | A conversation partner changed their manual status |

### `channel.watch()`

Activates the channel:
1. Finds or creates the conversation via REST
2. Joins the Socket.io room
3. Returns `{ conversation, messages, nextCursor }`

### `channel.on(event, handler)` / `channel.off(event, handler)`

Subscribe/unsubscribe to channel events. See [docs/socket-events.md](socket-events.md) for the full event catalogue.

### `channel.sendMessage(opts)`

| Option | Type | Description |
|--------|------|-------------|
| `text` | `string` | Message text (max 5000 chars) |
| `attachments` | `Attachment[]` | Attachment descriptors from `uploadFile` |
| `replyTo` | `{ messageId: string }` | Quote-reply to an existing message |
| `mentions` | `string[]` | User IDs to @mention |

At least one of `text` or `attachments` is required.

### `channel.uploadFile(file, meta?)`

**Browser only.** Accepts a `File` or `Blob`. For React Native, upload directly via `fetch` — see [docs/react-native.md](react-native.md).

| Param | Type | Description |
|-------|------|-------------|
| `file` | `File \| Blob` | File to upload |
| `meta` | `{ name?, mimeType? }` | Required for Node.js `Buffer` |

Returns `{ attachment: { url, key, name, size, mimeType } }`.

### `channel.editMessage({ messageId, text })`

Edit the text of a message you sent. Broadcasts `message:updated`.

### `channel.deleteMessage({ messageId })`

Hard-delete a message you sent. Broadcasts `message:deleted`.

### `channel.getHistory({ before?, limit? })`

Load an older page of messages. Pass `nextCursor` from the previous response as `before`.

Returns `{ messages, nextCursor }`.

### `channel.markRead()`

Mark all messages in the channel as read for the current user. Advances the read watermark and clears the unread badge.

### `channel.startTyping()` / `channel.stopTyping()`

Broadcast a typing indicator to other participants. The server auto-expires typing state after 5 seconds so you don't need to call `stopTyping` on every keystroke — just call it on submit/blur.

### Group-only methods

| Method | Description |
|--------|-------------|
| `channel.addMembers(userIds)` | Add participants to a group |
| `channel.removeMembers(userIds)` | Remove participants (self: any member; others: creator only) |
| `channel.on('member.added', handler)` | Fires when members are added `{ userIds, members }` |
| `channel.on('member.removed', handler)` | Fires when members are removed `{ userIds, members }` |
