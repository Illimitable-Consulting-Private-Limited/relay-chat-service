# @illimitable-consulting/relay-client

JavaScript client SDK for [Relay](https://github.com/illimitable-consulting-private-limited/relay-chat-service) — a self-hosted, multi-tenant real-time chat service.

Works in the browser (via `<script>` tag or bundler), React Native, and Node.js.

---

## Installation

```bash
npm install @illimitable-consulting/relay-client socket.io-client
```

`socket.io-client` is a peer dependency — install it alongside this package.

---

## Prerequisites

You need a running Relay server and a tenant provisioned on it. Your own backend must expose a token endpoint that signs JWTs for your users. See the [Relay server repo](https://github.com/illimitable-consulting-private-limited/relay-chat-service) for setup instructions.

```js
// Your backend — signs a JWT for the logged-in user
const jwt = require('jsonwebtoken');

app.post('/relay-token', requireAuth, (req, res) => {
  const token = jwt.sign(
    { id: String(req.user.id), name: req.user.displayName },
    process.env.RELAY_API_SECRET,
    { expiresIn: '1h' }
  );
  res.json({ token });
});
```

---

## Quick start

```js
import { RelayClient } from '@illimitable-consulting/relay-client';
// or: const { RelayClient } = require('@illimitable-consulting/relay-client');

// 1. Initialise once — singleton per (baseUrl, apiKey) pair
const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');

// 2. Connect after your app's own login
const { token } = await fetch('/relay-token').then(r => r.json());
await client.connectUser({ id: 'user-123', name: 'Alice' }, token);

// 3. Open a 1-on-1 DM
const channel = client.channel({ members: ['user-123', 'user-456'] });
const { messages, nextCursor } = await channel.watch();

// 4. Real-time events
channel.on('message.new', ({ message }) => render(message));
channel.on('typing.start', ({ userId }) => showTyping(userId));
channel.on('typing.stop',  ({ userId }) => hideTyping(userId));

// 5. Send a message
await channel.sendMessage({ text: 'Hello!' });

// 6. Logout
await client.disconnectUser();
```

---

## Token auto-refresh

Pass a function instead of a string token so the SDK refreshes it automatically on every reconnect:

```js
await client.connectUser({ id: 'user-123', name: 'Alice' }, async () => {
  const { token } = await fetch('/relay-token').then(r => r.json());
  return token;
});
```

---

## Group channels

```js
// Create and open a group
const group = client.groupChannel({ name: 'Team Chat', members: ['user-456', 'user-789'] });
const { group: meta, messages } = await group.watch();

// Member management
group.on('member.added',   ({ userIds, members }) => refresh(members));
group.on('member.removed', ({ userIds, members }) => refresh(members));

await group.addMembers(['user-999']);
await group.removeMembers(['user-456']);  // leave the group by removing yourself
```

---

## Channel API

The following methods are available on both `RelayChannel` (DMs) and `RelayGroupChannel` (groups).

### `channel.watch()`

Activates the channel: finds or creates the conversation, joins the real-time room, and returns the first page of message history.

```js
const { conversation, messages, nextCursor } = await channel.watch();
```

### `channel.sendMessage(opts)`

```js
// Plain text
await channel.sendMessage({ text: 'Hello!' });

// Reply to a message
await channel.sendMessage({ text: 'Agreed', replyTo: { messageId: '...' } });

// With @mentions
await channel.sendMessage({ text: 'Hey @alice', mentions: ['user-123'] });

// With attachment (upload first)
const { attachment } = await channel.uploadFile(file);
await channel.sendMessage({ attachments: [attachment] });
```

### `channel.uploadFile(file, meta?)`

Upload a file and receive an attachment descriptor to pass to `sendMessage`.

```js
// Browser
const { attachment } = await channel.uploadFile(fileInputEl.files[0]);

// Node.js Buffer
const { attachment } = await channel.uploadFile(buffer, { name: 'photo.jpg', mimeType: 'image/jpeg' });
```

### `channel.getHistory(opts?)`

Load an older page of messages for infinite scroll.

```js
const { messages, nextCursor } = await channel.getHistory({ before: cursor });
```

### `channel.editMessage({ messageId, text })`

Edit a message you sent. Triggers a `message.updated` event for all participants.

### `channel.deleteMessage({ messageId })`

Hard-delete a message you sent. Triggers a `message.deleted` event for all participants.

### `channel.reactToMessage({ messageId, emoji })`

Toggle an emoji reaction. Calling it again with the same emoji removes it.

```js
await channel.reactToMessage({ messageId: '...', emoji: '👍' });
```

### `channel.forwardMessage({ messageId, toConversationId })`

Copy a message (text + attachments) into another conversation.

### `channel.markRead()`

Mark all unread messages in the channel as read.

### `channel.startTyping()` / `channel.stopTyping()`

Broadcast typing state to other participants. The server auto-stops typing after 5 seconds of inactivity.

### `channel.leave()`

Leave the real-time room. Call when navigating away from the conversation.

---

## Client API

### `client.getConversations()`

Returns all conversations (DMs and groups) the current user participates in, along with presence and status for every participant in the page — no second request needed.

```js
const { conversations, nextCursor, presenceMap, statusMap } = await client.getConversations();
// presenceMap: { 'bob': true, 'carol': false }
// statusMap:   { 'bob': 'busy', 'carol': 'online' }
```

Supports cursor-based pagination: pass `{ limit, before: nextCursor }` to load the next page.

### `client.getUserPresence(userIds)`

Fetch online/offline state and manual status for a list of user IDs on demand.

```js
const { presenceMap, statusMap } = await client.getUserPresence(['bob', 'carol', 'dave']);
// presenceMap: { bob: true, carol: false, dave: true }
// statusMap:   { bob: 'busy', carol: 'online', dave: 'away' }
```

### `client.setStatus(status)`

Set the current user's manual status. Persists across reconnects. Immediately broadcasts `user.status.changed` to all conversation partners.

```js
await client.setStatus('busy');  // 'online' | 'busy' | 'away'
```

### `client.getUnreadCounts()`

Returns per-conversation unread message and mention counts.

```js
const { unread, total, mentions, totalMentions } = await client.getUnreadCounts();
// unread = { '<conversationId>': 3, ... }
```

### `client.on(event, handler)` / `client.off(event, handler)`

Listen to user-scoped events not tied to a specific channel.

```js
// Unread badge updates across all conversations (fires on new messages,
// forwards, mark-read, and when an unread message is deleted)
client.on('unread.update', ({ conversationId, count }) => updateBadge(conversationId, count));

// @mention notifications
client.on('mention.received', ({ conversationId, messageId, fromUserId }) => notify());

// Live presence — fires when a conversation partner first comes online or fully goes offline
client.on('user.presence.changed', ({ userId, online }) => updateOnlineDot(userId, online));

// Live status — fires when a partner calls setStatus()
client.on('user.status.changed', ({ userId, status }) => updateStatusBadge(userId, status));
```

---

## Channel events

Register handlers with `channel.on(event, handler)`.

| Event | Payload | When |
|-------|---------|------|
| `message.new` | `{ message }` | A new message arrives |
| `message.updated` | `{ message }` | A message is edited, reacted to, or link preview resolves |
| `message.deleted` | `{ messageId, conversationId }` | A message is deleted |
| `message.read` | `{ conversationId, userId, messageIds, readAt }` | A participant marks messages as read |
| `message.reaction` | `{ messageId, emoji, userId, action, reactions }` | A reaction is added or removed |
| `messages.catchup` | `{ messages, hasMore }` | Missed messages replayed after reconnect |
| `typing.start` | `{ userId }` | Another participant started typing |
| `typing.stop` | `{ userId }` | Another participant stopped typing |
| `presence.update` | `{ userId, online }` | A participant came online or went offline |
| `presence.snapshot` | `{ presenceMap }` | Online status of all participants on channel open |
| `mention.received` | `{ conversationId, messageId, fromUserId }` | Current user was @mentioned |
| `connection.changed` | `{ online }` | Socket dropped unexpectedly or reconnected |
| `error` | `{ event, code, message }` | Server rejected an event |
| `member.added` *(group only)* | `{ userIds, members }` | Members were added to the group |
| `member.removed` *(group only)* | `{ userIds, members }` | Members were removed from the group |

---

## TypeScript

The package ships with full TypeScript definitions.

```ts
import { RelayClient, Message, MessageNewEvent, UnreadUpdateEvent } from '@illimitable-consulting/relay-client';

const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');

const channel = client.channel({ members: ['user-1', 'user-2'] });

// Handler argument is fully typed
channel.on('message.new', ({ message }: MessageNewEvent) => {
  console.log(message.text, message.senderId);
});

client.on('unread.update', ({ conversationId, count }: UnreadUpdateEvent) => {
  updateBadge(conversationId, count);
});
```

---

## Stream Chat compatibility

The Relay SDK intentionally mirrors the [Stream Chat](https://getstream.io/chat/) client API. If you are already using Stream Chat, only `getInstance()` changes:

```js
// Stream Chat
const client = StreamChat.getInstance('API_KEY');

// Relay — everything else is identical
const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');
```

---

## License

MIT — [Illimitable Consulting Private Limited](https://github.com/illimitable-consulting-private-limited)
