# Socket.io Event Reference

Relay uses Socket.io for all real-time communication. This document is the
complete catalogue of every event — what triggers it, who sends it, and the
exact payload shape.

---

## Connection and Authentication

The SDK handles connection automatically. If you are connecting without the
SDK, include the user JWT and tenant API key in the socket handshake:

```js
import { io } from 'socket.io-client';

const socket = io('https://relay.yourhost.com', {
  auth: {
    token:  '<userJwt>',
    apiKey: '<tenantApiKey>',
  },
});
```

The server validates the JWT on every (re)connect. A failed handshake emits
an `error` event with `code: "INVALID_TOKEN"` or `"INVALID_API_KEY"`.

---

## Client → Server Events

Events your application emits to Relay.

---

### `conversation:join`

Join a Socket.io room for a conversation and trigger missed-message replay.

**When to emit:** after `channel.watch()` (the SDK does this automatically).
The server also re-joins rooms automatically on reconnect.

```js
socket.emit('conversation:join', {
  conversationId: string,  // MongoDB ObjectId
});
```

**Server response:** emits `messages:catchup` if there are messages that
arrived after your last acknowledged message. Fires `presence:snapshot` with
the online status of all participants.

---

### `conversation:leave`

Leave a conversation room (stop receiving real-time events for it).

```js
socket.emit('conversation:leave', {
  conversationId: string,
});
```

---

### `message:send`

Send a message to a conversation.

```js
socket.emit('message:send', {
  conversationId: string,       // required
  text?:          string,       // max 5000 chars
  attachments?:   Attachment[], // from POST /v1/upload
  replyTo?:       { messageId: string },
  mentions?:      string[],     // user IDs to @mention
});
```

At least one of `text` or `attachments` is required.

**On success:** broadcasts `message:new` to all room members.

**On error:** emits `error` back to sender with one of:
- `INVALID_PAYLOAD` — missing required fields
- `RATE_LIMITED` — exceeded 60 messages/minute; includes `retryAfter` (seconds)

> **Block enforcement:** if the sender is blocked by a DM recipient, the
> message is **silently dropped** — no error is emitted. This prevents the
> block from being leaked to the sender.

---

### `message:read`

Mark all unread messages in a conversation as read for the current user.

```js
socket.emit('message:read', {
  conversationId: string,
});
```

**Server response:** broadcasts `message:read` to all room members with the
list of message IDs that were marked.

---

### `message:ack`

Acknowledge delivery of a specific message. The server advances the
`lastDeliveredAt` watermark for missed-message replay.

**The SDK calls this automatically** on every `message:new` and at the end
of every `messages:catchup` batch. You do not need to call it manually.

```js
socket.emit('message:ack', {
  conversationId: string,
  messageId:      string,
});
```

---

### `typing:start`

Notify other participants that the current user is typing.

```js
socket.emit('typing:start', {
  conversationId: string,
});
```

Rate-limited to 20 events/minute. Events beyond the limit are silently
dropped (no error). The server automatically resets typing state after 5
seconds of inactivity.

---

### `typing:stop`

Explicitly stop the typing indicator before the 5-second auto-expiry.

```js
socket.emit('typing:stop', {
  conversationId: string,
});
```

---

## Server → Client Events

Events Relay emits to connected clients.

---

### `message:new`

A new message was sent in a conversation you have joined.

**Sent to:** all sockets in the conversation room.

```json
{
  "message": {
    "_id":            "664f...",
    "tenantId":       "abc123",
    "conversationId": "664e...",
    "senderId":       "user-123",
    "text":           "Hello!",
    "attachments":    [],
    "replyTo":        null,
    "mentions":       [],
    "forwardedFrom":  null,
    "linkPreviews":   [],
    "readBy":         [],
    "reactions":      [],
    "edits":          [],
    "deleted":        false,
    "createdAt":      "2026-05-28T10:00:00.000Z",
    "updatedAt":      "2026-05-28T10:00:00.000Z"
  }
}
```

The SDK auto-ACKs each `message:new` to advance the delivery watermark.

---

### `message:updated`

A message was edited, a reaction was added/removed, or link previews were
resolved (link preview resolution is asynchronous and may arrive seconds
after `message:new`).

**Sent to:** all sockets in the conversation room.

```json
{
  "message": { /* full Message object — same shape as message:new */ }
}
```

---

### `message:deleted`

A message was permanently deleted by its sender.

**Sent to:** all sockets in the conversation room.

```json
{
  "conversationId": "664e...",
  "messageId":      "664f..."
}
```

---

### `message:read`

A participant marked conversation messages as read.

**Sent to:** all sockets in the conversation room.

```json
{
  "conversationId": "664e...",
  "userId":         "user-456",
  "messageIds":     ["664f...", "664a..."],
  "readAt":         "2026-05-28T10:01:00.000Z"
}
```

---

### `message:reaction`

An emoji reaction was added or removed from a message.

**Sent to:** all sockets in the conversation room.

```json
{
  "conversationId": "664e...",
  "messageId":      "664f...",
  "emoji":          "👍",
  "userId":         "user-456",
  "action":         "add",
  "reactions": [
    { "emoji": "👍", "count": 2, "userIds": ["user-123", "user-456"] },
    { "emoji": "❤️", "count": 1, "userIds": ["user-789"] }
  ]
}
```

| Field | Values | Description |
|-------|--------|-------------|
| `action` | `"add"` \| `"remove"` | Whether the reaction was added or removed |
| `reactions` | `ReactionGroup[]` | Full grouped reaction counts after the toggle |

---

### `messages:catchup`

Missed messages replayed after a `conversation:join` when `lastDeliveredAt`
is set (i.e. any join after the first one).

**Sent to:** the rejoining socket only (not broadcast to the room).

```json
{
  "conversationId": "664e...",
  "messages": [
    { /* Message object */ },
    { /* Message object */ }
  ],
  "hasMore": false
}
```

| Field | Description |
|-------|-------------|
| `messages` | Up to 50 missed messages in chronological order (oldest first) |
| `hasMore` | `true` if more than 50 were missed — fetch older pages via `GET /v1/conversations/:id/messages` |

The SDK ACKs the last message in the batch to advance the watermark. Your
handler should deduplicate by `_id` since there can be overlap with history
fetched via REST.

---

### `typing:update`

Another participant started or stopped typing.

**Sent to:** all other sockets in the conversation room (not the typer).

```json
{
  "conversationId": "664e...",
  "userId":         "user-456",
  "isTyping":       true
}
```

The SDK maps this to two separate channel events:
- `typing.start` — `isTyping: true` → `{ userId }`
- `typing.stop` — `isTyping: false` → `{ userId }`

---

### `presence:update`

A user's online status changed (connected or disconnected).

**Sent to:** all sockets in the tenant (not scoped to a conversation).

```json
{
  "userId": "user-456",
  "online": false
}
```

---

### `presence:snapshot`

Snapshot of online status for all conversation participants, emitted after
every `conversation:join`.

**Sent to:** the joining socket only.

```json
{
  "presenceMap": {
    "user-123": true,
    "user-456": false,
    "user-789": true
  }
}
```

---

### `group:member:updated`

A participant was added to or removed from a group.

**Sent to:** all sockets in the group room.

```json
{
  "groupId":  "664d...",
  "added":    ["user-999"],
  "removed":  [],
  "members":  ["user-123", "user-456", "user-789", "user-999"]
}
```

---

### `unread:update`

The unread message count changed for a conversation.

**Sent to:** the recipient's personal room (`{tenantId}::user::{userId}`) —
not the conversation room. Only the user whose count changed receives it.

```json
{
  "conversationId": "664e...",
  "count":          3
}
```

This fires when a new message arrives, when a message is forwarded into the
conversation, and when messages are marked read. Use it to keep unread badges
in sync without polling.

---

### `mention:received`

The current user was explicitly @mentioned in a message.

**Sent to:** the mentioned user's personal room only.

```json
{
  "conversationId": "664e...",
  "messageId":      "664f...",
  "fromUserId":     "user-456"
}
```

`mention:received` fires even if the user has the conversation muted (future
feature) so mentions always surface.

---

### `user:presence:changed`

A conversation partner came online or went fully offline. Sent to every user who shares at least one conversation with the affected user.

**Sent to:** each partner's personal room (`{tenantId}::user::{partnerId}`).

Only fires on the *first* socket connect (user was offline → now online) and on the *last* socket disconnect (all devices offline). A user on two tabs closing one tab does not trigger this event.

```json
{
  "userId": "user-456",
  "online": true
}
```

---

### `user:status:changed`

A conversation partner manually changed their status.

**Sent to:** each partner's personal room (`{tenantId}::user::{partnerId}`).

```json
{
  "userId": "user-456",
  "status": "busy"
}
```

Valid status values: `online`, `busy`, `away`. Status persists across reconnects until explicitly changed. Default is `online`.

---

### `error`

A server-side error occurred while handling a socket event you emitted.

**Sent to:** the socket that emitted the failing event.

```json
{
  "event":   "message:send",
  "code":    "RATE_LIMITED",
  "message": "Too many messages. Slow down.",
  "retryAfter": 5
}
```

`retryAfter` (seconds) is only present on `RATE_LIMITED` errors.

#### Error codes

| Code | Triggering event | Meaning |
|------|-----------------|---------|
| `INVALID_API_KEY` | handshake | API key not found or tenant inactive |
| `INVALID_TOKEN` | handshake | JWT verification failed or expired |
| `ORIGIN_NOT_ALLOWED` | handshake | Browser `Origin` header not in the tenant's allowedOrigins or global CORS_ORIGINS — non-browser clients are exempt |
| `INVALID_PAYLOAD` | any event | Payload missing required fields or failed validation |
| `RATE_LIMITED` | `message:send`, `typing:start` | Rate limit exceeded |
| `CONNECTION_LIMIT` | handshake | Per-tenant concurrent socket cap reached |
| `INTERNAL_ERROR` | any event | Unexpected server error |

---

## SDK Channel Events

The SDK translates raw Socket.io events into channel-scoped events with
cleaner payloads. Register handlers with `channel.on(event, handler)`.

| Channel event | Source socket event | Payload |
|---------------|---------------------|---------|
| `message.new` | `message:new` | `{ message }` |
| `message.updated` | `message:updated` | `{ message }` |
| `message.deleted` | `message:deleted` | `{ messageId, conversationId }` |
| `message.read` | `message:read` | `{ conversationId, userId, messageIds, readAt }` |
| `message.reaction` | `message:reaction` | `{ conversationId, messageId, emoji, userId, action, reactions }` |
| `messages.catchup` | `messages:catchup` | `{ messages, hasMore }` |
| `typing.start` | `typing:update` (isTyping: true) | `{ userId }` |
| `typing.stop` | `typing:update` (isTyping: false) | `{ userId }` |
| `presence.update` | `presence:update` | `{ userId, online }` |
| `presence.snapshot` | `presence:snapshot` | `{ presenceMap }` |
| `mention.received` | `mention:received` | `{ conversationId, messageId, fromUserId }` |
| `connection.changed` | socket connect/disconnect | `{ online: boolean }` |
| `error` | `error` | `{ event, code, message }` |
| `member.added` | `group:member:updated` (added.length > 0) | `{ userIds, members }` |
| `member.removed` | `group:member:updated` (removed.length > 0) | `{ userIds, members }` |

**Client-level events** (register with `client.on(event, handler)`):

| Client event | Source socket event | Payload |
|---|---|---|
| `unread.update` | `unread:update` | `{ conversationId, count }` |
| `mention.received` | `mention:received` | `{ conversationId, messageId, fromUserId }` |
| `user.presence.changed` | `user:presence:changed` | `{ userId, online }` |
| `user.status.changed` | `user:status:changed` | `{ userId, status }` |

> `connection.changed` fires only on **unexpected** drops — not when
> `client.disconnectUser()` is called intentionally.

---

## Room Naming

The server uses three types of Socket.io rooms:

| Room name | Who is in it | Used for |
|-----------|-------------|----------|
| `{tenantId}::conv::{conversationId}` | All participants of a conversation | `message:new`, `message:updated`, `message:deleted`, `message:read`, `message:reaction`, `typing:update`, `presence:snapshot` |
| `{tenantId}::user::{userId}` | All sockets for a user | `unread:update`, `mention:received`, `user:presence:changed`, `user:status:changed` |
| `{tenantId}::tenant` | All sockets for the tenant | Presence broadcasts, admin disconnect |

You do not need to join these rooms manually — the SDK handles it.

---

## Delivery Guarantees

| Scenario | Behaviour |
|---|---|
| Socket connected, message sent | `message:new` delivered immediately |
| Socket disconnects, messages sent by others | Replayed via `messages:catchup` on next `conversation:join` (up to 50) |
| More than 50 messages missed | `hasMore: true` in catchup — fetch older pages via REST |
| `messages:catchup` socket drops mid-delivery | Watermark only advances on ACK — missed messages resent on next join |
| First ever `conversation:join` | Watermark initialised to now — no catchup; load history via REST |
