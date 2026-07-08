# Relay

A self-hosted, multi-tenant real-time chat service. Drop it alongside your existing backend and add DMs and group chat to any app in an afternoon — without touching a third-party SaaS.

---

## What it is

Relay is an HTTP + Socket.IO server you run yourself. Multiple independent applications share one deployment; each gets its own isolated namespace of users, conversations, and messages. Your backend mints short-lived JWTs for your users — Relay handles everything else.

```
Your App Backend ──signs JWT──▶  Relay  ◀──Socket.IO/REST──  Your Frontend / Mobile App
                                   │
                              MongoDB
```

---

## Features

- **1-on-1 DMs and group chat** — create, open, and manage conversations via REST or SDK
- **Real-time messaging** — Socket.IO with missed-message replay on reconnect
- **Typing indicators and presence** — live online/offline state across all participants; manual status (`online`, `busy`, `away`) with real-time broadcast
- **Read receipts** — per-message read watermarks with delivery acknowledgement
- **Emoji reactions** — add and remove reactions; full reaction counts broadcast to the room
- **Edit and delete** — message edit history preserved; hard deletes broadcast immediately
- **Threaded replies and @mentions** — `replyTo` snapshots, mention delivery to personal room
- **Message forwarding** — copy any message into another conversation
- **File and image uploads** — multipart upload endpoint; attachments embedded in messages
- **Unread badges** — per-conversation counts with real-time `unread:update` events
- **Webhooks** — HMAC-signed `POST` to your endpoint on `message.new`, `message.updated`, and member changes
- **User blocking** — block/unblock users; blocked messages are silently dropped
- **Multi-tenancy** — complete data isolation between tenants on a single deployment
- **Admin dashboard** — web UI for provisioning tenants, rotating secrets, viewing usage metrics
- **Bun binary** — compile to a single self-contained executable; embeds the UI, SDK, and OpenAPI spec

---

## Quick start

**Prerequisites:** Node.js 18+ and a MongoDB instance.

```bash
git clone https://github.com/illimitable-consulting-private-limited/relay-chat-service
cd relay-chat-service
npm install
cp .env.example .env        # set MONGODB_URI, RELAY_ADMIN_KEY, OPERATOR_JWT_SECRET
npm start
# → http://localhost:3001
```

**Provision a tenant:**

```bash
curl -s -X POST http://localhost:3001/v1/tenants \
  -H "X-Relay-Admin-Key: your-admin-key" \
  -H "Content-Type: application/json" \
  -d '{"name": "My App"}'
# Save the apiKey and apiSecret from the response. apiSecret is shown once.
```

**Mint a token on your backend:**

```js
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

**Install the SDK:**

```bash
npm install @illimitable-consulting/relay-client socket.io-client
```

**Connect and chat:**

```js
import { RelayClient } from '@illimitable-consulting/relay-client';

const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');

const { token } = await fetch('/relay-token').then(r => r.json());
await client.connectUser({ id: 'user-1', name: 'Alice' }, token);

// Open a DM
const channel = client.channel({ members: ['user-1', 'user-2'] });
const { messages } = await channel.watch();

channel.on('message.new', ({ message }) => renderMessage(message));
await channel.sendMessage({ text: 'Hello!' });
```

For browser `<script>` usage without a bundler, the SDK is also served directly by Relay at `/sdk/relay-client.js`.

---

## TypeScript

The SDK ships with full TypeScript definitions — all event payloads, method signatures, and return types are covered.

```ts
import { RelayClient, Message, UnreadUpdateEvent } from '@illimitable-consulting/relay-client';

const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');
await client.connectUser({ id: 'user-1', name: 'Alice' }, token);

const channel = client.channel({ members: ['user-1', 'user-2'] });
const { messages } = await channel.watch();

channel.on('message.new', ({ message }: { message: Message }) => render(message));

client.on('unread.update', ({ conversationId, count }: UnreadUpdateEvent) => {
  updateBadge(conversationId, count);
});
```

---

## SDK compatibility

The Relay SDK intentionally mirrors the [Stream Chat](https://getstream.io/chat/) client API. If you are already using Stream Chat, only `getInstance()` changes:

```js
// Stream Chat
const client = StreamChat.getInstance('API_KEY');

// Relay — everything else is identical
const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');
```

---

## Platform guides

| Platform | Guide |
|----------|-------|
| Web (JS SDK) | [`docs/sdk-guide.md`](docs/sdk-guide.md) — quickstart, token refresh, full method reference |
| React Native | [`docs/react-native.md`](docs/react-native.md) — Expo setup, file uploads, AppState reconnection, push notifications |
| Android | [`docs/android.md`](docs/android.md) — Kotlin and Java, OkHttp + Socket.IO client |
| iOS | [`docs/ios.md`](docs/ios.md) — Swift, URLSession + Socket.IO-Client-Swift |

---

## Documentation

| Resource | Where |
|----------|-------|
| Server setup and full API reference | [`docs/reference.md`](docs/reference.md) |
| Socket.IO event catalogue | [`docs/socket-events.md`](docs/socket-events.md) |
| Architectural decisions | [`docs/decisions.md`](docs/decisions.md) — why key design choices were made |
| Interactive API docs (Swagger UI) | `GET /docs` — served by Relay at runtime |
| OpenAPI 3.0 spec | `GET /openapi.yaml` |

---

## Running the demo

Five standalone browser clients and a full React Native Expo app cover every non-admin feature with no setup beyond provisioning a tenant. See [`docs/reference.md#demo-clients`](docs/reference.md#demo-clients) for step-by-step instructions.

---

## Docker

The fastest way to get a full Relay stack running locally or in production.

```bash
# 1. Set the two required secrets (add to your shell profile or a .env file)
export RELAY_ADMIN_KEY=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
export OPERATOR_JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")

# 2. Start Relay, MongoDB, and Redis
docker compose up -d

# 3. Create the first operator account for the admin dashboard
docker compose exec relay node scripts/create-operator.js admin@example.com "Your Name" "yourpassword123!"
```

Relay is now available at `http://localhost:3001`. The admin dashboard is at `http://localhost:3001/admin`.

Uploaded files are stored in the `uploads` named volume and persist across restarts. To use S3 instead, set `STORAGE_BACKEND=s3` along with `AWS_BUCKET` and `AWS_REGION` before starting.

---

## Running with PM2

For a long-lived process-managed deployment, a [`ecosystem.config.js`](ecosystem.config.js) is included:

```bash
pm2 start ecosystem.config.js
```

It sets `max_memory_restart` (default `800M`) as a safety net: a long-running Node process can hold onto RSS the runtime never returns to the OS (glibc malloc-arena fragmentation; JavaScriptCore's lazy reclaim under the Bun binary). The config also sets `MALLOC_ARENA_MAX=2` to curb fragmentation on Node. Tune the threshold to your host, and set `REDIS_URL` before scaling to `cluster` mode (Relay is only multi-process safe with the Socket.IO Redis adapter).

Delivered/failed webhook rows are pruned automatically after 30 days via a MongoDB TTL index; override with `WEBHOOK_RETENTION_DAYS`.

---

## Running as a binary (Bun)

```bash
npm run build:bun                    # current platform
node scripts/build-bun.js linux-x64  # cross-compile
```

The binary embeds the admin UI, OpenAPI spec, and SDK. No source files need to be deployed.

---

## Running tests

```bash
npm test   # requires a local MongoDB instance; uses relay_test database
```

231 integration tests covering the full API surface: conversations, groups, messaging, reactions, edits, deletes, replies, mentions, forwarding, blocking, SSRF-guarded link previews, file uploads, Socket.IO events, incremental unread counts, webhooks, operator dashboard, presence, user status, and CORS management.

> Run tests serially (`jest --runInBand`, which `npm test` uses) — the suite shares a single `relay_test` database, so parallel workers will contaminate each other's data.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports go in GitHub Discussions; PRs for bug fixes are welcome.

---

## License

MIT — see [LICENSE](LICENSE).
