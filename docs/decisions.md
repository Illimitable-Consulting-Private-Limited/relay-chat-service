# Architectural Decisions

This document records the key design choices made in Relay and the reasoning
behind them. It is intended to help contributors understand *why* the system
is shaped the way it is, and to make consistent choices when extending it.

---

## Multi-tenancy via apiKey + apiSecret per tenant

Every application that uses Relay is provisioned as a **tenant** with its
own public `apiKey` and private `apiSecret`. These two credentials serve
distinct roles:

- `apiKey` — identifies the tenant. Included in every client request as
  `X-Relay-Api-Key`. Safe to embed in frontend code and mobile apps.
- `apiSecret` — authenticates the tenant's backend. Used to sign JWTs for
  users. Must never leave the server.

**Why not a shared secret across all tenants?** It would make key rotation
for one tenant affect all others, and a leaked key would compromise
the entire deployment.

**Why not OAuth?** OAuth is appropriate when a third party needs delegated
access to a user's resources. Here the tenant *is* the application — there
is no delegation flow to model. The apiKey/apiSecret pair is simpler,
sufficient, and familiar to any developer who has used Stripe or SendGrid.

---

## MongoDB for all persistent data

Tenants, Conversations, Messages, and all related collections are stored in
MongoDB.

**Why MongoDB?** Chat messages have a naturally document-shaped structure:
a message can have zero or more attachments, reactions, edits, and link
previews — all nested on the same document. In a relational database these
would require multiple tables and joins. MongoDB lets features like reactions
or link previews be added as new nested fields without schema migrations,
which keeps iteration fast.

**Why not PostgreSQL?** Relational databases excel when data has a fixed,
well-known structure and complex cross-table queries are needed. Neither is
true here. Adding a `linkPreviews` array to messages in PostgreSQL requires
an `ALTER TABLE`, deploying a migration, and handling the transition for
existing rows. In MongoDB it is a no-op.

**Why not Redis as the primary store?** Redis is not durable enough for
messages. See the next decision.

---

## Redis for Socket.IO adapter, presence, and typing — not for messages

Redis is used for three specific purposes:

1. **Socket.IO adapter** — routes events across multiple Relay processes so
   that a message sent by a user connected to process A reaches a recipient
   connected to process B.
2. **Presence** — tracks which sockets are online per user using Redis sets
   with TTL. Ephemeral by nature.
3. **Typing timers** — a Redis key with a 5-second TTL per typing user.
   Expiry automatically broadcasts `typing:stop` via keyspace notifications.

Messages are **not** stored in Redis.

**Why not use Redis for messages?** Redis is an in-memory store. Even with
AOF or RDB persistence enabled, it trades durability for performance in ways
that are not acceptable for user-generated content. A Redis restart,
out-of-memory condition, or misconfigured persistence policy could silently
lose messages. MongoDB's write concern provides the durability guarantees
that messages require.

Presence and typing state, by contrast, are inherently ephemeral. Losing
them on a Redis restart is harmless — they reset to accurate values within
seconds as clients reconnect.

---

## Webhooks for push notification delivery

When a user is offline, Relay delivers events to the tenant's backend via
an HMAC-signed webhook rather than calling FCM or APNs directly.

**Why webhooks?** Relay does not know which push provider the tenant uses —
FCM, APNs, OneSignal, a custom gateway, or nothing at all. Webhooks are
transport-agnostic: the tenant receives a signed payload and routes it to
whatever push infrastructure they operate. This keeps Relay's scope focused
and avoids storing device tokens, push credentials, and provider-specific
configuration for each tenant.

**Why not direct FCM/APNs integration?** It would require Relay to store
device tokens (a significant data liability), manage credentials for every
push provider, and keep pace with provider API changes. It would also force
tenants who do not use FCM/APNs into an integration they do not need.

The webhook approach follows the same model used by Stripe, GitHub, and
other infrastructure services: emit a signed event and let the consumer
decide what to do with it.

---

## Plain JavaScript SDK with a separate TypeScript declaration file

The SDK (`sdk/relay-client.js`) is written in plain CommonJS JavaScript
with no build step. TypeScript support is provided via a separate
`relay-client.d.ts` declaration file.

**Why not TypeScript source?** A TypeScript SDK requires a build step
(`tsc`) to produce the JavaScript that actually runs. That adds tooling
complexity, a build pipeline, and a compilation step between editing the
SDK and testing it. Since the SDK targets browsers, React Native, and
Node.js — all of which run JavaScript — building from TypeScript source
adds friction without changing what ships.

The `.d.ts` approach gives TypeScript users full type safety and
IntelliSense while keeping the source simple and the contribution
barrier low.

---

## Stream Chat-compatible SDK surface

The `RelayClient`, `RelayChannel`, and `RelayGroupChannel` APIs
intentionally mirror the [Stream Chat](https://getstream.io/chat/) client
SDK. The channel factory pattern, `watch()`, `sendMessage()`, `on()`, and
`off()` all follow Stream's conventions.

**Why?** Many teams evaluating a self-hosted chat backend are migrating from
or comparing against Stream Chat. Matching their API surface means the
migration cost is a single line change:

```js
// Stream Chat
const client = StreamChat.getInstance('API_KEY');

// Relay — everything else is identical
const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');
```

This also lowers the learning curve for the large number of developers
already familiar with Stream's SDK.

---

## Socket.IO room names prefixed with tenantId

Every Socket.IO room name is prefixed with the tenant's `apiKey`:

```
{tenantId}::conv::{conversationId}
{tenantId}::user::{userId}
{tenantId}::tenant
```

**Why the prefix?** Without it, two tenants whose databases happen to
contain a conversation with the same MongoDB ObjectId would share a
Socket.IO room, breaking data isolation at the real-time layer. The prefix
makes tenant isolation enforced structurally, not just at the query level.

---

## Soft-delete for messages

When a message is deleted, Relay sets `deleted: true` and clears the `text`
field on the document rather than removing the row from the database.

**Why not remove the document?** Three reasons:

1. **Thread integrity** — other messages may quote this message via `replyTo`.
   Hard-deleting the original would orphan reply previews.
2. **Socket event payload** — the `message:deleted` event carries only the
   `messageId`. Clients look up the message in their local state and replace
   it with a "This message was deleted" placeholder. If the document were
   gone, a client that missed the socket event and later fetched history
   would never know the message existed.
3. **Audit trail** — the deleted document preserves metadata (sender, time,
   conversation) without exposing content.

The `text` field is cleared and `attachments` are not served, so deleted
content is not accessible through the API even though the shell document
remains.

---

## Cursor-based pagination for message history

`GET /v1/conversations/:id/messages` accepts a `before` query parameter
containing an ISO 8601 timestamp, not a page number or offset.

**Why not offset-based pagination?** In a live chat feed, new messages
arrive continuously. With offset pagination, fetching page 2 (`OFFSET 30`)
after 5 new messages have arrived returns results that overlap with page 1.
The user sees duplicate messages or misses some entirely.

A time-based cursor (`before: createdAt of the oldest message on the current
page`) always returns the N messages that were created strictly before that
point, regardless of how many new messages have arrived since. This gives
stable, gap-free history scrolling in an append-only feed.
