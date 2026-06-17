# Relay — Multi-Tenant Self-Hosted Chat Service
> By Illimitable Consulting Private Limited  •  v2.0

Relay is a self-contained, multi-tenant real-time text chat service.
Multiple independent applications can share a single Relay deployment with
complete data isolation between tenants.

Supports **1-on-1 DMs** and **group chats** (2+ participants).

---

## How Multi-Tenancy Works

```
┌──────────────────────────────────────────────────────────────────┐
│                    One Relay Deployment                          │
│                                                                  │
│  Tenant A (App X)          Tenant B (App Y)                     │
│  apiKey: abc123            apiKey: def456                        │
│  ┌──────────────┐          ┌──────────────┐                     │
│  │ Users 1,2,3  │          │ Users 1,2,3  │  ← same IDs, fully  │
│  │ Conversations│          │ Conversations│    isolated          │
│  │ Messages     │          │ Messages     │                     │
│  └──────────────┘          └──────────────┘                     │
└──────────────────────────────────────────────────────────────────┘
```

Every conversation and message is tagged with a `tenantId`. Queries are
always scoped to the tenant, so users from different applications can never
see each other's data — even if they share the same user IDs.

---

## Quick Start

```bash
cd relay
npm install
cp .env.example .env    # Fill in MONGODB_URI, RELAY_ADMIN_KEY, CORS_ORIGINS
npm start
# Relay → http://localhost:3001
```

### Running as a standalone binary (Bun)

Relay can be compiled into a single self-contained executable using Bun. The binary embeds the admin UI, OpenAPI spec, and client SDK — no source files need to be shipped.

```bash
# Requires Bun (https://bun.sh) — Node.js is unaffected
npm run build:bun
# → dist/relay  (~100 MB, current platform)

# Cross-compile for a specific target
node scripts/build-bun.js linux-x64
node scripts/build-bun.js linux-arm64
node scripts/build-bun.js darwin-arm64
```

Run the binary:

```bash
MONGODB_URI=mongodb://localhost:27017/relay \
RELAY_ADMIN_KEY=your-secret \
OPERATOR_JWT_SECRET=your-secret \
./dist/relay
```

A `.env` file in the working directory is loaded automatically. Uploads default to `./uploads/` next to the binary; override with `UPLOAD_LOCAL_DIR`.

### Running the test suite

Requires a local MongoDB instance (the tests use a dedicated `relay_test` database):

```bash
npm test
```

The suite runs 202 integration tests covering: health check, admin tenant API, tenant self-service + webhook management, conversations, groups, message editing, message deletion, message reactions, file/image upload, Socket.io events (join, send with attachments, read, typing, disconnect, missed-message catchup), webhook delivery (enqueue, deliver, retry, signature verification, stale recovery), operator dashboard (login, JWT auth middleware, all tenant CRUD + usage + webhook + delete endpoints), threaded replies + @mentions (replyTo snapshot, validation, mention:received delivery, unreadMentions tracking, reset on read), message forwarding (forwardedFrom, block enforcement, socket broadcast), user blocking (block/unblock/list, DM creation guard, silent message drop), link preview utility (URL extraction, OG parsing, error handling), and per-tenant CORS origin management (normalisation, cache behaviour, PATCH /v1/account + admin provisioning/update).

---

## Documentation

| Resource | Where |
|----------|-------|
| **Interactive API docs (Swagger UI)** | `GET /docs` — served by Relay at runtime |
| **OpenAPI 3.0 spec** | `GET /openapi.yaml` — machine-readable; import into Postman, Insomnia, etc. |
| **SDK usage guide** | [`docs/sdk-guide.md`](docs/sdk-guide.md) — quickstart, jQuery/HBS walkthrough, token refresh, full method reference |
| **Socket.io event reference** | [`docs/socket-events.md`](docs/socket-events.md) — every client→server and server→client event with payload schemas |
| **React Native integration** | [`docs/react-native.md`](docs/react-native.md) — Expo managed workflow, file uploads, AppState reconnection, push notifications, pitfalls |
| **Android integration** | [`docs/android.md`](docs/android.md) — native Kotlin and Java, OkHttp + Socket.IO client, file uploads, lifecycle reconnection, pitfalls |
| **iOS integration** | [`docs/ios.md`](docs/ios.md) — native Swift, URLSession + Socket.IO-Client-Swift, file uploads, foreground reconnection, pitfalls |

---

## Demo Clients

The `demo/` folder contains standalone clients for testing all features without writing any code.

### React Native demo app

A full Expo app at `demo/react-native/RelayDemo/` that demonstrates every non-admin Relay feature on iOS and Android. Runs in **Expo Go** — no native build step required.

**Prerequisites**
- [Expo Go](https://expo.dev/go) installed on your phone (or an iOS Simulator / Android Emulator)
- Node.js 18+
- A running MongoDB instance (for Relay itself)

#### Step 1 — Start Relay

```bash
# From the relay-chat-service root
npm install
cp .env.example .env      # fill in MONGODB_URI, RELAY_ADMIN_KEY, OPERATOR_JWT_SECRET
npm start
```

#### Step 2 — Create a demo tenant

```bash
curl -s -X POST http://localhost:3000/v1/tenants \
  -H 'X-Relay-Admin-Key: <RELAY_ADMIN_KEY>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"RN Demo"}' | jq '{apiKey: .tenant.apiKey, apiSecret: .tenant.apiSecret}'
```

Save the `apiKey` and `apiSecret` from the response.

#### Step 3 — Start the demo token server

The token server is a minimal stand-in for the tenant's backend — it mints JWTs for the three demo users so the mobile app never holds the `apiSecret` directly.

```bash
# From the relay-chat-service root
RELAY_API_SECRET=<apiSecret from step 2> node demo/token-server.js
# → Relay demo token server running at http://localhost:4000
```

#### Step 4 — Configure URLs

Edit `demo/react-native/RelayDemo/src/config.js` and set `RELAY_URL`, `RELAY_API_KEY`, and `TOKEN_SERVER_URL`. The right URLs depend on where you're running the app:

| Target | `RELAY_URL` | `TOKEN_SERVER_URL` |
|--------|------------|-------------------|
| iOS Simulator | `http://localhost:3000` | `http://localhost:4000` |
| Android Emulator | `http://10.0.2.2:3000` | `http://10.0.2.2:4000` |
| Physical device (ngrok) | ngrok HTTPS URL for port 3000 | ngrok HTTPS URL for port 4000 |

> **Why `10.0.2.2` for Android?** Inside the Android emulator, `localhost` resolves to the emulator itself, not your host machine. `10.0.2.2` is the special alias Android reserves for the host. iOS Simulator shares the host network so `localhost` works there directly. socket.io works fine in both emulators — it uses standard WebSockets.

> **Why ngrok for physical devices?** Pointing a physical phone at a LAN IP requires the device and computer to be on the same network, firewalls to allow the port, and the IP to stay stable. ngrok is simpler: it creates a public HTTPS tunnel to your local ports that works from any network.

**Using ngrok (recommended for physical devices)**

Install ngrok from [ngrok.com](https://ngrok.com), then create `~/.config/ngrok/ngrok.yml` (or `%APPDATA%\ngrok\ngrok.yml` on Windows):

```yaml
version: "3"
agent:
  authtoken: <your-ngrok-authtoken>

tunnels:
  relay:
    addr: 3000
    proto: http
  token-server:
    addr: 4000
    proto: http
```

Start both tunnels in one session:

```bash
ngrok start --all
```

ngrok will print two HTTPS URLs. Paste them into `config.js`:

```js
export const RELAY_URL        = 'https://xxxx-xx-xx-xxx-xx.ngrok-free.app';  // relay tunnel
export const RELAY_API_KEY    = '<apiKey from step 2>';
export const TOKEN_SERVER_URL = 'https://yyyy-xx-xx-xxx-xx.ngrok-free.app';  // token-server tunnel
```

#### Step 5 — Install and run

```bash
cd demo/react-native/RelayDemo
npm install
npx expo start
```

Scan the QR code with the **Expo Go** app on your phone, or press `i` for iOS Simulator / `a` for Android Emulator.

#### Exploring features

The app ships three demo users — **Alice**, **Bob**, and **Carol**. Sign in as different users on two devices (or a device + simulator) to see real-time features side by side.

| Feature | How to reach it |
|---------|----------------|
| DM chat | Conversations → + DM → pick a user |
| Group chat | Conversations → + Group → name it, pick members |
| Typing indicator | Start typing in any chat |
| Read receipts | Send a message; the ✓✓ appears when the other user opens the chat |
| Presence | DM header shows Online / Offline in real time |
| Emoji reactions | Long-press a message → React |
| Edit / Delete | Long-press your own message → Edit or Delete |
| Reply | Long-press any message → Reply |
| Forward | Long-press any message → Forward → pick a conversation |
| @mentions | Type `@` in a group chat to autocomplete member names |
| File / image upload | Tap `+` in the input bar → Photo or Document |
| Unread badges | Conversation list updates live without refreshing |
| Load more | Scroll to the top of any chat to load older messages |
| Block / Unblock | Conversations → + DM → Block button next to any user |
| Group members | Tap the group name in the header → Group Info |
| Offline banner | Disable your network; the banner appears and clears on reconnect |

**Features covered:** DMs, group chat, real-time messaging, typing indicators, read receipts, presence, emoji reactions, edit, delete, reply, forward, @mentions, file/image uploads, unread badges, message history pagination, offline banner, block/unblock users, group member add/remove.

### Browser HTML clients

Five standalone HTML clients for testing all features without writing any code.

| File | Purpose |
|------|---------|
| `demo/admin.html`        | Provision (with optional allowed origins), list, update, rotate secret, view usage, delete tenants; tenant self-service including allowed-origins management; webhook register/update/view/delete; health check (`GET /health`) |
| `demo/dm.html`           | 1-on-1 DM — two users side-by-side, real-time; unread badges; reconnection banners; cursor-based Load More pagination |
| `demo/group.html`        | Group chat — three users, member add/remove; unread badges; reconnection banners; cursor-based Load More pagination |
| `demo/inbox.html`        | Inbox — conversation list with live unread badges; room switching; new DM flow; Load More pagination in the active conversation |
| `demo/multi-client.html` | Multi-client — same user on two simultaneous connections alongside a chat partner; per-tab disconnect/reconnect; dedup counter; presence and unread-badge sync |

### Running the demos

The pages must be served over HTTP (not opened from `file://`). Use any static server from the project root:

```bash
npx serve .          # serves on http://localhost:3000
# or
python3 -m http.server 8080
```

Then open e.g. `http://localhost:3000/demo/admin.html`.

**CORS:** add your demo server origin to `CORS_ORIGINS` in `.env` (global; the `.env.example` already includes the common local ports `3000`, `5500`, `8080`), or register it per-tenant via `PATCH /v1/account` — no server restart required.

### Demo workflow

1. **Admin** — provision a tenant (optionally supply allowed CORS origins at creation); copy the `apiKey` and `apiSecret`. Additional panels let you rotate the secret, view usage metrics (MAU, daily message volume, active connections), manage the tenant via the self-service API (no admin key needed — uses apiKey + apiSecret directly), update allowed origins or clear them entirely, register and manage webhooks (the signing secret is displayed once on registration), and hard-delete a tenant with data. The tenant list shows inline buttons to pre-fill each operation including a Manage shortcut for the update form.
2. **DM** — paste the key/secret, click *Connect & Start Chat*. Alice and Bob appear side by side with unread count badges. Send messages, watch typing indicators and read receipts in real time. Double-click any of your own messages to edit; the edit history badge appears immediately on both sides. On reconnect, any missed messages are replayed and a catchup banner appears in each pane; the pane also shows a per-pane disconnection notice while offline. Server-side socket errors appear in the status bar with their error code.
3. **Group** — paste the key/secret, click *Create Group & Connect*. Alice creates the group with Bob and Charlie. Use Alice's *+ Add* button to invite extra users by ID. Any member can click *Leave* to remove themselves (the pane greys out live). Unread badges update in real time. On reconnect, missed messages are replayed with a catchup separator and a per-pane disconnection notice is shown. Server-side socket errors appear as system messages inline in the affected pane with their error code.
4. **Multi-client** — paste the key/secret, click *Connect*. Alice opens two independent socket connections (Tab 1 and Tab 2) side-by-side with Bob. Use the per-tab *Disconnect* / *Reconnect* buttons to explore: disconnect Tab 1 and confirm Bob still sees Alice as online (Tab 2 alive); disconnect both tabs and watch Bob's presence dot go offline; reconnect a tab after Bob has sent messages and observe the dedup counter — the server may deliver those messages via `messages:catchup` while the history fetch returns them too, and the counter shows how many duplicates were silently filtered by `_id`. Marking read on one tab clears the unread badge on the other (they share the same personal room). Messages sent from Tab 1 appear in Tab 2 automatically tagged `↕ other tab`.

> **JWT signing in the demos** — the demo pages sign tokens in the browser using the WebCrypto API so you don't need a running backend. Never expose `apiSecret` client-side in a real application.

---

## Operator Dashboard

Relay ships with a built-in web UI for the Relay operator at `/admin`. It requires a separate operator account (stored in MongoDB's `operators` collection) and is protected by a JWT-based login screen — the admin key is not used here.

### First-time setup

Create the initial operator account before anyone tries to log in:

```bash
node scripts/create-operator.js admin@example.com "Alice Admin" "s3cr3tP@ssw0rd!"
```

Password must be at least 12 characters. The script connects to MongoDB using `MONGODB_URI` from `.env`.

You can run the script again at any time to add additional operator accounts.

### Logging in

Navigate to `http://localhost:3001/admin` — or your production URL. Sign in with the email and password you set above. The session is a JWT (8-hour expiry, signed with `OPERATOR_JWT_SECRET`) stored in `localStorage`. Closing the tab and reopening retains the session until it expires.

### Dashboard features

| Area | What it does |
|------|-------------|
| **Tenant list** | Table of all tenants — name, status badge, masked API key, creation date, live connection count |
| **Provision** | *+ New Tenant* button opens a modal; optional allowed origins textarea; the new API secret is shown once after creation |
| **Overview panel** | Inline name editing, active/inactive toggle, full API key, allowed origins inline edit (chips display → textarea edit) |
| **Usage panel** | MAU, 30-day message count, active socket connections, message-volume bar chart |
| **Webhook panel** | View webhook URL and subscribed events, remove webhook |
| **Danger panel** | Rotate API secret (new secret shown once), permanently delete tenant + all data |

### Backend routes

The dashboard's API is separate from the admin key API. All endpoints require an `Authorization: Bearer <operatorJwt>` header (obtained by calling `/admin/api/auth/login`).

| Method | Path | Description |
|--------|------|-------------|
| POST | /admin/api/auth/login | Operator login — returns JWT |
| GET  | /admin/api/tenants | List all tenants |
| POST | /admin/api/tenants | Provision new tenant |
| GET  | /admin/api/tenants/:id | Get single tenant |
| PATCH | /admin/api/tenants/:id | Update name or active status |
| GET  | /admin/api/tenants/:id/usage | Usage metrics |
| POST | /admin/api/tenants/:id/rotate-secret | Rotate API secret |
| GET  | /admin/api/tenants/:id/webhook | View webhook config |
| DELETE | /admin/api/tenants/:id/webhook | Remove webhook |
| DELETE | /admin/api/tenants/:id | Hard-delete tenant + all data |

The login endpoint is rate-limited to 10 attempts per IP per 15 minutes (brute-force protection). Invalid email and invalid password return the same `401` response to prevent user enumeration.

---

## Tenant Provisioning (Relay Operator)

Before any application can use Relay, the Relay operator provisions it
as a tenant using the admin key.

```bash
curl -X POST http://localhost:3001/v1/tenants \
  -H "Content-Type: application/json" \
  -H "X-Relay-Admin-Key: your-admin-key" \
  -d '{ "name": "My Application" }'
```

Response — **save the apiSecret, it is shown only once:**
```json
{
  "tenant": {
    "id": "664f...",
    "name": "My Application",
    "apiKey":    "a1b2c3d4e5f6...",   // public  — put in your frontend
    "apiSecret": "9f8e7d6c5b4a...",   // private — put in your backend only
    "createdAt": "2025-01-01T00:00:00.000Z"
  }
}
```

---

## Integrating Into Your Application

### Step 1 — Token endpoint on your backend

Your backend signs a JWT using the **tenant's apiSecret**.
The user's ID and name come from your own auth system.

```js
// Example: Koa.js
const jwt = require('jsonwebtoken');

router.get('/relay-token', async (ctx) => {
  if (!ctx.session.userId) { ctx.status = 401; return; }

  const token = jwt.sign(
    { id: String(ctx.session.userId), name: ctx.session.userName },
    process.env.RELAY_API_SECRET,  // your tenant's apiSecret from provisioning
    { expiresIn: '1h' }
  );

  ctx.body = { token };
});
```

---

### Step 2a — Web frontend (jQuery + HBS)

> For a complete walkthrough including unread badges, file attachments, typing indicators, and group channels, see **[docs/sdk-guide.md](docs/sdk-guide.md)**.

```html
<script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
<script src="/sdk/relay-client.js"></script>
```

```js
// Initialise with your tenant's PUBLIC apiKey
const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');

// Connect using a token from your backend
const { token } = await $.getJSON('/relay-token');
await client.connectUser({ id: currentUserId, name: currentUserName }, token);

// Or with auto-refresh:
await client.connectUser({ id: currentUserId, name: currentUserName }, async () => {
  const { token } = await $.getJSON('/relay-token');
  return token;
});

// ── 1-on-1 DM ──────────────────────────────────────────────────────────────
const channel = client.channel({ members: [currentUserId, otherUserId] });
const { messages, nextCursor } = await channel.watch();

// ── Group Chat ──────────────────────────────────────────────────────────────
const group = client.groupChannel({ name: 'Team Chat', members: ['u2', 'u3', 'u4'] });
const { group: meta, messages, nextCursor } = await group.watch();

// Add / remove members later
await group.addMembers(['u5']);
await group.removeMembers([currentUserId]);   // leave the group

// Listen for membership changes
group.on('member.added',   ({ userIds, members }) => refresh(members));
group.on('member.removed', ({ userIds, members }) => refresh(members));

// ── Common API (identical for DMs and groups) ───────────────────────────────

// Render initial history
messages.forEach(renderMessage);

// Real-time events
channel.on('message.new',       ({ message }) => renderMessage(message));
channel.on('message.updated',   ({ message }) => updateMessage(message));
channel.on('message.deleted',   ({ messageId }) => removeMessage(messageId));
channel.on('typing.start',      ({ userId })  => showTyping(userId));
channel.on('typing.stop',       ({ userId })  => hideTyping(userId));
channel.on('message.read',      (data)        => markRead(data.messageIds));
channel.on('presence.update',   ({ userId, online }) => updatePresence(userId, online));
channel.on('presence.snapshot', ({ presenceMap })    => setInitialPresence(presenceMap));

// Connection state — fires on unexpected drop and on each successful reconnect
channel.on('connection.changed', ({ online }) => {
  showBanner(online ? 'Reconnected' : 'Disconnected — reconnecting…');
  if (online) channel.markRead();   // re-sync read state after reconnect
});

// Send a message
$('#send-btn').on('click', async () => {
  const text = $('#msg-input').val().trim();
  if (!text) return;
  await channel.sendMessage({ text });
  $('#msg-input').val('');
});

// Typing indicators
$('#msg-input').on('input', () => channel.startTyping());
$('#msg-input').on('blur',  () => channel.stopTyping());

// Mark as read when conversation is opened
channel.markRead();

// Load more history (infinite scroll)
let cursor = nextCursor;
$('#load-more').on('click', async () => {
  const result = await channel.getHistory({ before: cursor });
  cursor = result.nextCursor;
  result.messages.forEach(prependMessage);
  if (!cursor) $('#load-more').hide();
});

// Delete a message (sender only — hard delete, permanent)
await channel.deleteMessage({ messageId: msg._id });

// Unread counts — fetch on load, then stay in sync via real-time events
const { unread, total, mentions, totalMentions } = await client.getUnreadCounts();
// unread = { '<conversationId>': 3, '<conversationId2>': 1 }
renderBadge(total);

client.on('unread.update', ({ conversationId, count }) => {
  updateBadge(conversationId, count);
});

// Logout
await client.disconnectUser();
```

---

### Step 2b — React Native

> For a complete guide including file uploads, push notifications, AppState reconnection, and pitfalls, see **[docs/react-native.md](docs/react-native.md)**.

```bash
npm install socket.io-client
```

```js
import { RelayClient } from './sdk/relay-client';

const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');

// Connect with auto-refresh
await client.connectUser({ id: userId, name: userName }, async () => {
  const res = await fetch('https://yourapp.com/relay-token');
  const { token } = await res.json();
  return token;
});

// 1-on-1 DM
const channel = client.channel({ members: [userId, otherUserId] });
const { messages } = await channel.watch();

// Group chat
const group = client.groupChannel({ name: 'Design Team', members: [userId, 'u2', 'u3'] });
const { group: meta, messages } = await group.watch();

channel.on('message.new', ({ message }) => {
  setMessages(prev => [...prev, message]);
});

await channel.sendMessage({ text: 'Hello from React Native!' });
channel.markRead();

// Logout
await client.disconnectUser();
```

---

## Switching Between Relay and Stream

Only `getInstance()` changes. Everything else is identical:

```js
// Stream
import { StreamChat } from 'stream-chat';
const client = StreamChat.getInstance('API_KEY');

// Relay
import { RelayClient } from './sdk/relay-client';
const client = RelayClient.getInstance('http://localhost:3001', 'your-api-key');

// ↓ This code is identical regardless of which you use ↓
await client.connectUser({ id, name }, token);
const channel = client.channel({ members: [id1, id2] });
await channel.watch();
channel.on('message.new', handler);
await channel.sendMessage({ text });
```

---

## Admin API Reference

All admin endpoints require: `X-Relay-Admin-Key: <adminKey>`

| Method  | Path                            | Description                                                             |
|---------|---------------------------------|-------------------------------------------------------------------------|
| POST    | /v1/tenants                     | Provision a new tenant                                                  |
| GET     | /v1/tenants                     | List all tenants (no secrets)                                           |
| GET     | /v1/tenants/:id                 | Get a single tenant                                                     |
| PATCH   | /v1/tenants/:id                 | Update name or active status                                            |
| GET     | /v1/tenants/:id/usage           | Usage metrics for a tenant (MAU, message volume, active connections)    |
| POST    | /v1/tenants/:id/rotate-secret   | Rotate apiSecret — returns new secret once, invalidates old immediately |
| DELETE  | /v1/tenants/:id                 | Hard-delete tenant and all their data (GDPR)                            |
| GET     | /v1/tenants/:id/webhook         | View a tenant's webhook config (URL and events — no secret)             |
| DELETE  | /v1/tenants/:id/webhook         | Remove a tenant's webhook                                               |

### Secret rotation

When a tenant's `apiSecret` is compromised or needs cycling, the Relay operator calls `rotate-secret`. The new secret is returned **once** — store it immediately.

```bash
curl -X POST http://localhost:3001/v1/tenants/<tenantId>/rotate-secret \
  -H "X-Relay-Admin-Key: your-admin-key"
```

Response:
```json
{
  "tenant": {
    "id": "664f...",
    "name": "My Application",
    "apiKey": "a1b2c3d4...",
    "apiSecret": "9f8e7d6c...",
    "rotatedAt": "2026-05-27T10:00:00.000Z"
  }
}
```

**Effect timeline:**

| When | Behaviour |
|---|---|
| Immediately after rotation | New HTTP requests with tokens signed by the old secret are rejected (`INVALID_TOKEN`) |
| New socket connections | Must use a token signed by the new secret |
| Existing socket sessions | Continue working until disconnect — JWTs are verified only at connection time |

**Rotation workflow:**

1. Call `rotate-secret` — copy the new `apiSecret` from the response.
2. Update your backend's `RELAY_API_SECRET` environment variable.
3. Restart or hot-reload your backend so it signs new JWTs with the new secret.
4. Existing users' tokens expire naturally; new logins get tokens signed with the new secret.
5. If you need immediate invalidation of all active sessions, restart the backend **before** rotation so no tokens signed with the old secret remain in circulation.

### apiSecret recovery

If a tenant loses their `apiSecret` (e.g. it was never saved after provisioning), the Relay operator rotates it using `POST /v1/tenants/:id/rotate-secret` above. The new secret is returned once and must be deployed to the tenant's backend before users try to connect.

### Usage metrics

`GET /v1/tenants/:id/usage` returns usage metrics for any tenant (admin auth required):

```json
{
  "usage": {
    "tenantId": "664f...",
    "mau":               12,
    "totalMessages30d":  347,
    "messageVolume":     { "2026-05-01": 23, "2026-05-02": 41 },
    "activeConnections": 3
  }
}
```

`mau` counts distinct users who connected at least once in the rolling 30-day window (tracked via socket connect events). `messageVolume` is indexed by `YYYY-MM-DD`. `activeConnections` is per-process — all other metrics are global.

### Data deletion (GDPR)

`DELETE /v1/tenants/:id` permanently removes all tenant data (admin auth required):

```bash
curl -X DELETE http://localhost:3001/v1/tenants/<tenantId> \
  -H "X-Relay-Admin-Key: your-admin-key"
```

Response:
```json
{
  "deleted": true,
  "id":      "664f...",
  "name":    "My Application",
  "deletedCounts": { "messages": 1247, "conversations": 38 }
}
```

All active socket connections for the tenant are disconnected gracefully before data is deleted. The deletion is permanent and irreversible. A structured log entry with tenant metadata and deletion counts is written for audit purposes.

---

## Tenant Self-Service API

Tenants can manage their own account without contacting the Relay operator.  
Authentication uses the tenant's own `apiKey` and `apiSecret` — **not** the admin key and **not** a user JWT.

All self-service endpoints require:
- `X-Relay-Api-Key: <apiKey>`
- `X-Relay-Api-Secret: <apiSecret>`

| Method | Path                    | Description                                                          |
|--------|-------------------------|----------------------------------------------------------------------|
| GET    | /v1/account             | View own tenant record (no apiSecret in response)                    |
| PATCH  | /v1/account             | Update app name and/or allowed CORS origins — body: `{ name?, allowedOrigins? }` |
| GET    | /v1/account/usage       | Usage metrics (same format as admin usage endpoint)                  |
| POST   | /v1/account/webhook     | Register webhook — body: `{ url, events[] }` — returns secret once  |
| PATCH  | /v1/account/webhook     | Update URL and/or subscribed events (secret unchanged)               |
| GET    | /v1/account/webhook     | View webhook config (URL and events — secret never returned)         |
| DELETE | /v1/account/webhook     | Remove webhook — no further deliveries                               |

**Example — view account:**
```bash
curl http://localhost:3001/v1/account \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..."
```

**Example — update app name:**
```bash
curl -X PATCH http://localhost:3001/v1/account \
  -H "Content-Type: application/json" \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..." \
  -d '{ "name": "My New App Name" }'
```

**Example — register allowed CORS origins:**
```bash
curl -X PATCH http://localhost:3001/v1/account \
  -H "Content-Type: application/json" \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..." \
  -d '{ "allowedOrigins": ["https://app.acme.com", "https://staging.acme.com"] }'
```

Origins are normalised to `scheme://host[:port]` (path and query stripped). Pass `[]` to remove all tenant-specific origins. The `CORS_ORIGINS` env var continues to act as a global allowlist that applies to every tenant — per-tenant origins are additive on top of it.

Up to 20 origins per tenant. Changes take effect within the in-memory cache TTL (5 minutes across processes; immediate on the process that handled the `PATCH`).

**Example — usage metrics:**
```bash
curl http://localhost:3001/v1/account/usage \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..."
```

Response:
```json
{
  "usage": {
    "mau": 12,
    "totalMessages30d": 347,
    "messageVolume": { "2026-05-01": 23, "2026-05-02": 41 },
    "activeConnections": 3
  }
}
```

> `activeConnections` reflects the current process only in single-process mode. With the Redis adapter all processes share Socket.io routing, but the count is still per-process.

---

## Webhooks

Relay can POST events to your backend as they happen. You subscribe to individual event types — Relay only calls your endpoint for events you opted in to.

### Supported events

| Event            | When it fires                                                  |
|------------------|----------------------------------------------------------------|
| `message.new`    | A message is sent in any conversation                          |
| `message.updated`| A message is edited by its sender                             |
| `member.added`   | One or more users are added to a group                         |
| `member.removed` | One or more users are removed from (or leave) a group          |

All payloads carry a presence snapshot for every referenced user — captured at the moment the event fires, not at delivery time. The `online` field reflects whether the user had an active socket connection when the event was generated.

---

### Registration

Register a webhook endpoint and choose which events to receive. The signing secret is returned **only once** — save it immediately.

```bash
curl -X POST http://localhost:3001/v1/account/webhook \
  -H "Content-Type: application/json" \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..." \
  -d '{
    "url":    "https://yourapp.com/relay-webhooks",
    "events": ["message.new", "message.updated", "member.added", "member.removed"]
  }'
```

Response — **save the secret, it cannot be retrieved again:**
```json
{
  "webhook": {
    "url":    "https://yourapp.com/relay-webhooks",
    "secret": "a3f9b2c1...",
    "events": ["message.new", "message.updated", "member.added", "member.removed"]
  }
}
```

**Update** URL or events without rotating the secret:
```bash
curl -X PATCH http://localhost:3001/v1/account/webhook \
  -H "Content-Type: application/json" \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..." \
  -d '{ "events": ["message.new"] }'
```

**View** the current config (secret is never returned):
```bash
curl http://localhost:3001/v1/account/webhook \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..."
```

**Rotate** the signing secret — DELETE then POST:
```bash
curl -X DELETE http://localhost:3001/v1/account/webhook \
  -H "X-Relay-Api-Key: a1b2c3d4..." \
  -H "X-Relay-Api-Secret: 9f8e7d6c..."
# Then re-POST with your new URL + events
```

---

### Payload shapes

Every webhook POST has the same envelope:

| Field       | Type   | Description                              |
|-------------|--------|------------------------------------------|
| `event`     | string | Event type (e.g. `message.new`)          |
| `eventId`   | string | UUID — use for deduplication             |
| `timestamp` | string | ISO 8601 UTC time the event was generated|

#### `message.new`

```json
{
  "event":     "message.new",
  "eventId":   "018f2a3b-...",
  "timestamp": "2026-05-27T10:00:00.000Z",
  "message": {
    "_id":            "6645...",
    "conversationId": "6644...",
    "senderId":       "alice",
    "text":           "Hello!",
    "createdAt":      "2026-05-27T10:00:00.000Z"
  },
  "sender":     { "userId": "alice", "online": true  },
  "recipients": [
    { "userId": "bob",   "online": true  },
    { "userId": "carol", "online": false }
  ]
}
```

#### `message.updated`

```json
{
  "event":     "message.updated",
  "eventId":   "018f2a3c-...",
  "timestamp": "2026-05-27T10:05:00.000Z",
  "message": {
    "_id":            "6645...",
    "conversationId": "6644...",
    "senderId":       "alice",
    "text":           "Hello, edited!",
    "edits":          [{ "text": "Hello!", "editedAt": "2026-05-27T10:05:00.000Z" }],
    "createdAt":      "2026-05-27T10:00:00.000Z"
  },
  "sender": { "userId": "alice", "online": true }
}
```

#### `member.added`

```json
{
  "event":     "member.added",
  "eventId":   "018f2a3d-...",
  "timestamp": "2026-05-27T10:10:00.000Z",
  "groupId":   "6643...",
  "addedBy":   { "userId": "alice", "online": true },
  "added": [
    { "userId": "dave",  "online": false }
  ],
  "members":   ["alice", "bob", "carol", "dave"]
}
```

#### `member.removed`

```json
{
  "event":     "member.removed",
  "eventId":   "018f2a3e-...",
  "timestamp": "2026-05-27T10:15:00.000Z",
  "groupId":   "6643...",
  "removedBy": { "userId": "alice", "online": true },
  "removed": [
    { "userId": "dave",  "online": false }
  ],
  "members":   ["alice", "bob", "carol"]
}
```

---

### Signature verification

Every request Relay sends carries an `X-Relay-Signature` header. Verify it before processing the payload.

**Header format:**
```
X-Relay-Signature: t=1716800400,v1=3a9f2b1c...
```

`t` is the Unix timestamp (seconds) when the delivery was attempted. `v1` is HMAC-SHA256 over `${t}.${rawBody}`, keyed with your webhook secret.

**Node.js example:**
```js
const crypto = require('crypto');

function verifySignature(req, secret) {
  const header = req.headers['x-relay-signature'] || '';
  const [tPart, v1Part] = header.split(',');

  if (!tPart || !v1Part) return false;

  const timestamp = tPart.replace('t=', '');
  const signature = v1Part.replace('v1=', '');

  // Reject payloads older than 5 minutes to prevent replay attacks
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${req.rawBody}`)   // rawBody must be the raw Buffer/string
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(signature, 'hex')
  );
}
```

> Express strips the raw body before your handler sees it. Parse with `express.raw({ type: 'application/json' })` on your webhook route to retain it, then parse JSON manually — or use the `rawBody` middleware pattern from many webhook guides.

**Express webhook handler example:**
```js
const express = require('express');
const crypto  = require('crypto');
const app     = express();

// Parse raw body for signature verification
app.post('/relay-webhooks',
  express.raw({ type: 'application/json' }),
  (req, res) => {
    const rawBody = req.body.toString('utf8');

    if (!verifySignature(req, process.env.RELAY_WEBHOOK_SECRET, rawBody)) {
      return res.status(401).send('Unauthorized');
    }

    const event = JSON.parse(rawBody);

    switch (event.event) {
      case 'message.new':
        handleNewMessage(event);
        break;
      case 'message.updated':
        handleMessageUpdated(event);
        break;
      case 'member.added':
      case 'member.removed':
        handleMembershipChange(event);
        break;
    }

    res.status(200).end();  // respond quickly — Relay treats non-2xx as failure
  }
);

function verifySignature(req, secret, rawBody) {
  const header = req.headers['x-relay-signature'] || '';
  const [tPart, v1Part] = header.split(',');
  if (!tPart || !v1Part) return false;
  const timestamp = tPart.replace('t=', '');
  const signature = v1Part.replace('v1=', '');
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}
```

---

### Delivery guarantees

Relay uses an **at-least-once** delivery model backed by a MongoDB job queue. Deliveries are retried with exponential backoff up to 5 attempts.

**Retry schedule (from first attempt):**

| Attempt | Delay after previous attempt |
|---------|------------------------------|
| 1       | Immediate                    |
| 2       | 30 seconds                   |
| 3       | 5 minutes                    |
| 4       | 30 minutes                   |
| 5       | 2 hours                      |

After all 5 attempts fail the job is marked `failed` and no further delivery is attempted. Failed jobs remain in MongoDB for audit purposes.

**Important implications of at-least-once delivery:**
- Your endpoint may receive the same `eventId` more than once (e.g. if a delivery succeeds but Relay crashes before marking it delivered). Use the `eventId` UUID to deduplicate.
- Relay treats any non-2xx response as a failure and schedules a retry.
- Relay expects your endpoint to respond within a reasonable time — long-running processing should be deferred to a background queue. A timeout on Relay's end is treated as a failure.

**Multi-process safety:**  
The delivery worker uses MongoDB's `findOneAndUpdate` to atomically claim one job at a time. Multiple Relay processes can run simultaneously without delivering the same event twice in normal operation. Stale `processing` records (stuck for more than 2 minutes, indicating a process crash) are automatically reclaimed by the next worker pass.

**Presence snapshot timing:**  
The `online` field on each user in the payload reflects their presence at the time the event was *generated*, not at delivery time. By the time a retry fires (up to 2 hours later), a user's online status may have changed — the snapshot is locked to the moment the event occurred.

---

## Chat API Reference

All chat endpoints require:
- `Authorization: Bearer <userJwt>`
- `X-Relay-Api-Key: <tenantApiKey>`

### Conversations (DM + Group listing)

| Method | Path                              | Description                                         |
|--------|-----------------------------------|-----------------------------------------------------|
| GET    | /health                           | Health check (no auth)                              |
| GET    | /v1/conversations                 | List all conversations (DMs and groups) for user    |
| POST   | /v1/conversations                 | Find or create a 1-on-1 DM — body: `{ recipientId }`|
| GET    | /v1/conversations/unread          | Per-conversation unread counts + total for user     |
| GET    | /v1/conversations/:id             | Get a single conversation                           |
| GET    | /v1/conversations/:id/messages    | Paginated message history                           |

### Messages

| Method | Path                         | Description                                                          |
|--------|------------------------------|----------------------------------------------------------------------|
| PUT    | /v1/messages/:id             | Edit own message text — body: `{ text }` (sender only)              |
| DELETE | /v1/messages/:id             | Hard-delete own message (sender only, permanent)                     |
| POST   | /v1/messages/:id/reactions   | Toggle emoji reaction — body: `{ emoji }`                           |
| POST   | /v1/messages/:id/forward     | Forward to another conversation — body: `{ toConversationId }`      |

The previous text is saved to the message's `edits` array before the new text is written.
Only the original sender may edit; deleted messages cannot be edited.

`DELETE /v1/messages/:id` permanently removes the record from the database. Only the original sender may delete. A `message:deleted` socket event is broadcast to all members of the conversation so clients can remove the message from their UI immediately. The conversation's `lastMessage` field is updated to reflect the new most-recent non-deleted message.

`POST /v1/messages/:id/forward` copies the message's `text` and `attachments` into the target conversation. The caller must be a participant in both conversations. The forwarded message carries a `forwardedFrom: { messageId, conversationId, senderId }` field so clients can render a distinct forwarded-message bubble. A `message:new` socket event is broadcast to the target conversation room. Returns `403` if the caller is blocked by a recipient in the target DM.

### User Blocking

| Method | Path                   | Description                                           |
|--------|------------------------|-------------------------------------------------------|
| GET    | /v1/blocks             | List users the current user has blocked               |
| POST   | /v1/blocks             | Block a user — body: `{ userId }` (idempotent)        |
| DELETE | /v1/blocks/:userId     | Unblock a user (idempotent)                           |

Blocking is enforced at two points:

- **DM creation** (`POST /v1/conversations`): returns `403` if either participant has blocked the other.
- **`message:send` socket event** (DM conversations only): if the sender is blocked by any DM recipient, the message is silently dropped — no error is emitted to the sender so the block is not leaked.

Blocking does not affect group conversations. Users who share a group with someone they have blocked can still see each other's messages there.

### Groups

| Method | Path                              | Description                                         |
|--------|-----------------------------------|-----------------------------------------------------|
| POST   | /v1/groups                        | Create a group — body: `{ name, memberIds[] }`      |
| GET    | /v1/groups/:id                    | Get a group (member-only)                           |
| PATCH  | /v1/groups/:id/members            | Add/remove members — body: `{ add?: [], remove?: [] }` |

#### Group membership rules
- Any member can add new participants.
- Any member can remove **themselves** (leave group).
- Only the group **creator** can remove other members.
- A group must retain at least 2 participants at all times.

---

## Message Delivery Guarantees

Relay tracks a per-user, per-conversation delivery watermark (`lastDeliveredAt`) in MongoDB. This enables missed messages to be replayed automatically when a user reconnects after a disconnect.

### How it works

1. **First join** — when a user emits `conversation:join` for the first time, the server records `lastDeliveredAt = now`. Initial message history is loaded separately via `GET /v1/conversations/:id/messages`.

2. **Reconnect catchup** — on every subsequent `conversation:join`, the server fetches up to 50 messages created after `lastDeliveredAt` and emits them as a `messages:catchup` event to that socket only. If more than 50 were missed, `hasMore: true` is set and the client can fetch older pages via the REST API.

3. **Acknowledgement** — when the client receives `message:new` or `messages:catchup`, it emits `message:ack` with the message ID. The server advances `lastDeliveredAt` to that message's timestamp. **The SDK does this automatically** — no application code required.

### SDK usage

```js
// messages.catchup fires if messages were missed during a disconnect
channel.on('messages.catchup', ({ messages, hasMore }) => {
  messages.forEach(renderMessage);       // render in order (already chronological)
  if (hasMore) loadMoreViaRestApi();     // optional: fetch even older missed messages
});

// message.new fires for real-time messages — ack is sent automatically by the SDK
channel.on('message.new', ({ message }) => renderMessage(message));
```

### Reconnection state

The SDK handles reconnection automatically. When the socket drops and reconnects, two things happen without any application code:

1. **Room re-join** — the SDK re-emits `conversation:join` for every active (watched) channel, so the server resumes delivery to the correct Socket.io rooms.
2. **Catchup** — the server detects the re-join and emits `messages:catchup` with any messages sent during the outage (up to 50; `hasMore: true` if more).

Applications can react to the transition using the `connection.changed` event available on every channel:

```js
channel.on('connection.changed', ({ online }) => {
  if (!online) showBanner('Reconnecting…');
  else         hideBanner();
});
```

`connection.changed` fires only on **unexpected** drops (network loss, server restart). It does **not** fire when `client.disconnectUser()` is called intentionally.

### Delivery semantics

| Scenario | Behaviour |
|---|---|
| Socket connected, message arrives | `message:new` delivered; SDK auto-ACKs; watermark advances |
| Socket disconnected, messages sent | Next `conversation:join` triggers `messages:catchup` (up to 50) |
| `messages:catchup` socket drops mid-send | Watermark only advances after emit; next join re-sends |
| User never calls `conversation:join` for a channel | No catchup; watermark not set until first join |

---

## Socket.io Event Reference

> Full event catalogue with payload schemas and delivery guarantees: **[docs/socket-events.md](docs/socket-events.md)**

### Client → Server
| Event               | Payload                                                                                          |
|---------------------|--------------------------------------------------------------------------------------------------|
| `conversation:join` | `{ conversationId }`                                                                             |
| `conversation:leave`| `{ conversationId }`                                                                             |
| `message:send`      | `{ conversationId, text?, attachments?, replyTo?: { messageId }, mentions?: string[] }`          |
| `message:read`      | `{ conversationId }`                                                                             |
| `message:ack`       | `{ conversationId, messageId }`                                                                  |
| `typing:start`      | `{ conversationId }`                                                                             |
| `typing:stop`       | `{ conversationId }`                                                                             |

### Server → Client
| Event                  | Payload                                                                                        |
|------------------------|------------------------------------------------------------------------------------------------|
| `message:new`          | `{ message }`                                                                                  |
| `message:updated`      | `{ message }` — fired on edit, reaction, and after link previews are resolved                  |
| `message:deleted`      | `{ conversationId, messageId }` — broadcast to room when a message is hard-deleted             |
| `message:read`         | `{ conversationId, userId, messageIds, readAt }`                                               |
| `messages:catchup`     | `{ conversationId, messages: Message[], hasMore: boolean }`                                    |
| `typing:update`        | `{ conversationId, userId, isTyping }`                                                         |
| `presence:update`      | `{ userId, online }`                                                                           |
| `presence:snapshot`    | `{ presenceMap: { [userId]: boolean } }`                                                       |
| `group:member:updated` | `{ groupId, added: string[], removed: string[], members: string[] }`                           |
| `unread:update`        | `{ conversationId, count: number }` — sent to the recipient's personal room                    |
| `mention:received`     | `{ conversationId, messageId, fromUserId }` — sent to the mentioned user's personal room       |

---

## Data Model

### Conversation
| Field         | Type     | Notes                                         |
|---------------|----------|-----------------------------------------------|
| `tenantId`    | String   | Scopes data to a tenant                       |
| `type`        | String   | `'dm'` or `'group'`                           |
| `name`        | String   | Display name (groups only)                    |
| `createdBy`   | String   | User ID of creator (groups only)              |
| `participants`| String[] | 2 for DMs, 2+ for groups                      |
| `lastMessage` | Object   | Denormalised `{ text, sentAt, sentBy }`       |

### Message
| Field            | Type     | Notes                                                                                              |
|------------------|----------|----------------------------------------------------------------------------------------------------|
| `tenantId`       | String   | Scopes data to a tenant                                                                            |
| `conversationId` | ObjectId | Parent conversation                                                                                |
| `senderId`       | String   | User ID of the sender                                                                              |
| `text`           | String   | Current message text (max 5000 chars)                                                              |
| `attachments`    | Object[] | `[{ url, key?, name?, size?, mimeType? }]` — uploaded files attached to the message               |
| `edits`          | Object[] | Edit history: `[{ text, editedAt }]`, oldest first                                                 |
| `readBy`         | Object[] | Read receipts: `[{ userId, readAt }]`                                                              |
| `reactions`      | Object[] | `[{ emoji, userId, reactedAt }]` — one entry per (userId, emoji) pair                             |
| `deleted`        | Boolean  | Soft-delete flag                                                                                   |
| `replyTo`        | Object   | Snapshot: `{ messageId, senderId, text }` — set at send time, preserved through edits/deletes     |
| `mentions`       | String[] | User IDs explicitly @mentioned; triggers `mention:received` for each                              |
| `forwardedFrom`  | Object   | `{ messageId, conversationId, senderId }` — set when message is a forward, absent otherwise       |
| `linkPreviews`   | Object[] | `[{ url, title?, description?, imageUrl? }]` — populated asynchronously after send                |

### Block
| Field       | Type   | Notes                                    |
|-------------|--------|------------------------------------------|
| `tenantId`  | String | Scopes data to a tenant                  |
| `blockerId` | String | User who created the block               |
| `blockedId` | String | User who is blocked                      |

---

## Database Indexes

Relay creates all indexes automatically via Mongoose schema definitions. No manual index creation is required — they are applied the first time the process connects to MongoDB.

### tenants

| Index | Fields | Notes |
|---|---|---|
| `apiKey` (unique) | `{ apiKey: 1 }` | Looked up on every HTTP request and socket handshake to authenticate the tenant. The unique constraint prevents duplicate keys at the database level. |

### conversations

| Index | Fields | Purpose |
|---|---|---|
| `tenantId_1` | `{ tenantId: 1 }` | Base tenant isolation filter present on all conversation queries. |
| `tenantId_1_participants_1` | `{ tenantId: 1, participants: 1 }` | **DM find-or-create**: `findOne({ tenantId, type: 'dm', participants: { $all: [u1, u2], $size: 2 } })`. **Conversation list**: `find({ tenantId, participants: userId })` for `GET /v1/conversations`. |

### messages

| Index | Fields | Purpose |
|---|---|---|
| `tenantId_1` | `{ tenantId: 1 }` | Defence-in-depth tenant filter; present on every message query. |
| `tenantId_1_conversationId_1_createdAt_-1` | `{ tenantId: 1, conversationId: 1, createdAt: -1 }` | **Paginated history**: `find({ tenantId, conversationId, createdAt: { $lt: cursor } }).sort({ createdAt: -1 }).limit(N)`. The descending sort direction matches the index. **Missed-message catchup**: same index covers `createdAt: { $gt: lastDeliveredAt }`. **Unread counts**: aggregate `$match` on `{ tenantId, conversationId }`. |

### userconversationstates

| Index | Fields | Purpose |
|---|---|---|
| `tenantId_1_userId_1_conversationId_1` (unique) | `{ tenantId: 1, userId: 1, conversationId: 1 }` | **Delivery watermark lookup and upsert**: hit on every `conversation:join` and `message:ack`. The unique constraint prevents duplicate state documents — the upsert is idempotent. |

### useractivity

| Index | Fields | Purpose |
|---|---|---|
| `tenantId_1_userId_1` (unique) | `{ tenantId: 1, userId: 1 }` | **MAU upsert**: `findOneAndUpdate({ tenantId, userId }, { lastSeen: now }, { upsert: true })` on every socket connect. One document per user per tenant. |
| `tenantId_1_lastSeen_1` | `{ tenantId: 1, lastSeen: 1 }` | **MAU count**: `countDocuments({ tenantId, lastSeen: { $gte: 30daysAgo } })`. Without this index the query would scan all activity documents for the tenant. |

### Query patterns at a glance

| Operation | Collection | Index |
|---|---|---|
| Authenticate tenant (every request) | tenants | `apiKey` |
| Find or create DM | conversations | `tenantId_1_participants_1` |
| List user's conversations | conversations | `tenantId_1_participants_1` |
| Paginated message history | messages | `tenantId_1_conversationId_1_createdAt_-1` |
| Missed-message catchup on reconnect | messages | `tenantId_1_conversationId_1_createdAt_-1` |
| Per-conversation unread count | messages | `tenantId_1_conversationId_1_createdAt_-1` |
| Delivery watermark read / write | userconversationstates | `tenantId_1_userId_1_conversationId_1` |
| Track connection for MAU | useractivity | `tenantId_1_userId_1` |
| MAU count query | useractivity | `tenantId_1_lastSeen_1` |

### Archiving old messages

The `messages` collection is the largest and grows without bound.

**Soft-delete cleanup** — messages marked `deleted: true` still occupy storage. After a grace period, hard-delete them:

```js
await Message.deleteMany({
  deleted: true,
  updatedAt: { $lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
});
```

**Time-based archival** — move messages older than a cutoff to cold storage (S3, a separate cluster, etc.) and delete from the primary collection. Run in batches to avoid lock contention:

```js
const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000); // 180 days
const BATCH  = 5000;
let   deleted = 0;

do {
  const ids = await Message.find(
    { tenantId, createdAt: { $lt: cutoff } },
    { _id: 1 }
  ).limit(BATCH).lean();

  if (!ids.length) break;

  // → write ids (with full docs) to archive storage first
  const result = await Message.deleteMany({ _id: { $in: ids.map(d => d._id) } });
  deleted += result.deletedCount;
} while (deleted % BATCH === 0);
```

The compound `{ tenantId, conversationId, createdAt }` index makes the range scan efficient. After archival, clean up stale `userconversationstates` records for the affected range — a reconnecting user whose watermark points before the archive cutoff will receive an empty `messages:catchup`.

---

## Input Validation & Sanitization

All request bodies are validated before reaching route handlers. Oversized bodies are rejected at the Express layer before parsing.

### Body size limit

`express.json` is capped at **64 KB**. Requests exceeding this receive `HTTP 413`:
```json
{ "error": "Request body too large." }
```

Malformed JSON returns `HTTP 400`:
```json
{ "error": "Invalid JSON in request body." }
```

### REST endpoint validation

Every endpoint validates its body and query parameters. Validation errors return `HTTP 400` with the first failing message and a `details` array:
```json
{ "error": "name is required.", "details": ["name is required."] }
```

URL `:id` parameters are validated as MongoDB ObjectIds before the database is queried; an invalid format returns `HTTP 400` immediately.

| Endpoint | Validated fields |
|---|---|
| `POST /v1/tenants` | `name` — string, required, non-blank, max 200 chars |
| `PATCH /v1/tenants/:id` | `name` — string, non-blank, max 200; `active` — boolean |
| `POST /v1/conversations` | `recipientId` — string, required, non-blank, max 256 chars |
| `GET /v1/conversations` | `limit` — integer 1–50 (default 20); `before` — ISO date string cursor. Response includes `presenceMap: { [userId]: boolean }` for all participants in the page |
| `GET /v1/users/presence` | `userIds` — comma-separated user IDs (required, max 100). Returns `{ presenceMap: { [userId]: boolean }, statusMap: { [userId]: 'online'\|'busy'\|'away' } }` |
| `PUT /v1/users/me/status` | `status` — required, one of `online`, `busy`, `away`. Persists across reconnects; broadcasts `user:status:changed` to conversation partners. Returns `{ status }` |
| `GET /v1/conversations/:id/messages` | `limit` — integer 1–100; `before` — ISO date string |
| `POST /v1/groups` | `name` — string, required, non-blank, max 200; `memberIds` — string array, 1–100 items, each max 256 chars |
| `PATCH /v1/groups/:id/members` | `add` / `remove` — string arrays, max 100 items each |
| `PUT /v1/messages/:id` | `text` — string, required, non-blank, max 5000 chars |

### Socket.io payload validation

Every event payload is validated before processing. Invalid payloads that affect the sender (e.g. `message:send`) return an `error` event with `code: "INVALID_PAYLOAD"`; events that only affect others (e.g. `typing:start`) are silently dropped.

### Text sanitization

`sanitizeText` is applied to all user-supplied display text (message body, group name, tenant name) before it is stored. It strips null bytes (`\x00`) and C0/C1 control characters while preserving legitimate whitespace (`\t`, `\n`, `\r`).

---

## Rate Limiting

Relay ships with built-in rate limiting at two layers.

### REST API

| Route group      | Key          | Default window | Default max |
|------------------|--------------|----------------|-------------|
| Chat API         | Tenant API key | 15 min       | 300 req     |
| Admin API        | IP address   | 15 min         | 30 req      |

Breached requests receive `HTTP 429` with a `Retry-After` header (seconds) and body:
```json
{ "error": "Too many requests.", "code": "RATE_LIMITED" }
```

### Socket.io Events

| Event          | Key              | Default window | Default max |
|----------------|------------------|----------------|-------------|
| `message:send` | Per user/tenant  | 1 min          | 60 events   |
| `typing:start` | Per user/tenant  | 1 min          | 20 events   |

A breached `message:send` emits an `error` event to the sender:
```json
{ "event": "message:send", "code": "RATE_LIMITED", "message": "...", "retryAfter": 5 }
```
Breached `typing:start` events are silently dropped (no error).

### Connection Limit

Each tenant is capped at a maximum number of concurrent socket connections (default: 1000). Connections beyond the cap are rejected with error `CONNECTION_LIMIT_EXCEEDED`.

### Configuration

All limits are tunable via environment variables (see `.env.example`):

| Variable | Default | Description |
|---|---|---|
| `RATE_LIMIT_REST_WINDOW_MS` | `900000` | REST sliding window in ms |
| `RATE_LIMIT_REST_MAX` | `300` | Max REST requests per tenant per window |
| `RATE_LIMIT_ADMIN_MAX` | `30` | Max admin requests per IP per window |
| `RATE_LIMIT_MSG_WINDOW_MS` | `60000` | Message rate window in ms |
| `RATE_LIMIT_MSG_MAX` | `60` | Max `message:send` per user per window |
| `RATE_LIMIT_TYPING_WINDOW_MS` | `60000` | Typing rate window in ms |
| `RATE_LIMIT_TYPING_MAX` | `20` | Max `typing:start` per user per window |
| `RATE_LIMIT_MAX_CONNECTIONS` | `1000` | Max concurrent sockets per tenant |

---

## Scaling — Redis / Valkey

Relay supports two deployment modes controlled entirely by the `REDIS_URL` environment variable.

### Single-process mode (default)

Leave `REDIS_URL` unset. All state (Socket.io rooms, presence, typing timers) lives in the Node.js process. Works out of the box — no external dependencies.

### Multi-process mode

Set `REDIS_URL` to enable three shared-state layers:

| Layer | Implementation | Key convention |
|---|---|---|
| Socket.io adapter | `@socket.io/redis-adapter` | managed by the adapter |
| Presence store | Redis Sets | `relay:presence:{tenantId}:{userId}` |
| Typing timers | Redis keys + TTL + keyspace notifications | `relay:typing:{tenantId}:{conversationId}:{userId}` |

Socket.io events (messages, read receipts, presence, typing) are automatically fanned out across all Relay processes via the adapter. Presence and typing state are shared through Redis, so a user connected to Process A is correctly seen as online by a user connected to Process B.

Typing auto-expiry works via Redis keyspace notifications (`notify-keyspace-events Ex`). Relay sets this automatically at startup using `CONFIG SET`. If your Redis/Valkey instance disables `CONFIG` (e.g. some managed providers), set it manually in your server configuration and Relay will still work — auto-expiry broadcast just won't fire for crashed connections.

### Redis vs Valkey

Both are supported. Valkey is protocol-compatible with Redis; `ioredis` works with either without any code changes. Point `REDIS_URL` at whichever server you run.

```bash
# Redis
REDIS_URL=redis://localhost:6379

# Valkey (same protocol — no difference)
REDIS_URL=redis://localhost:6379

# With password
REDIS_URL=redis://:yourpassword@localhost:6379

# With TLS
REDIS_URL=rediss://localhost:6380

# Non-default database
REDIS_URL=redis://localhost:6379/1
```

### Architecture with Redis/Valkey

```
┌─────────────┐   ┌─────────────┐   ┌─────────────┐
│  Relay :3001│   │  Relay :3002│   │  Relay :3003│
└──────┬──────┘   └──────┬──────┘   └──────┬──────┘
       │                 │                 │
       └────────┬────────┘                 │
                │         Redis / Valkey   │
                └──────────────────────────┘
                   Socket.io adapter pub/sub
                   Presence Sets
                   Typing keys + TTL
```

> The connection count rate-limiter (`RATE_LIMIT_MAX_CONNECTIONS`) is per-process. All other limits and state are shared via Redis.

---

## Environment Variables

All variables are read at startup from `.env` (via [dotenv](https://github.com/motdotla/dotenv)) or from the process environment. Copy `.env.example` to `.env` to get started.

### Required

| Variable | Description |
|---|---|
| `MONGODB_URI` | MongoDB connection URI. Example: `mongodb://localhost:27017/relay` |
| `RELAY_ADMIN_KEY` | Secret key protecting the `/v1/tenants` admin API. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. **In production, if this variable still holds the default placeholder value the process refuses to start.** |
| `OPERATOR_JWT_SECRET` | Secret used to sign operator dashboard JWTs. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. **In production, if this variable still holds the default placeholder value the process refuses to start.** |

### Optional

| Variable | Type | Default | Description |
|---|---|---|---|
| `PORT` | integer | `3001` | TCP port Relay listens on |
| `NODE_ENV` | string | `development` | Set to `production` to enable production-mode startup validation and default log level to `info` |
| `CORS_ORIGINS` | string (CSV) | `http://localhost:3000` | Global allowlist of origins (comma-separated). Applied to every tenant — acts as a fallback before per-tenant `allowedOrigins` are checked. Typically used for the operator dashboard and demo origins. Example: `https://relay-admin.yourcompany.com,http://localhost:3000` |
| `REDIS_URL` | string | *(unset)* | Redis or Valkey connection URL. When unset, Relay runs in single-process in-memory mode. See [Scaling — Redis / Valkey](#scaling--redis--valkey) for format examples. |
| `LOG_LEVEL` | string | `debug` (dev) / `info` (prod) | Pino log level: `fatal`, `error`, `warn`, `info`, `debug`. Explicitly setting this variable overrides the `NODE_ENV` default. |

### Rate limiting

| Variable | Type | Default | Description |
|---|---|---|---|
| `RATE_LIMIT_REST_WINDOW_MS` | integer (ms) | `900000` | Sliding window for REST rate limiting (15 min) |
| `RATE_LIMIT_REST_MAX` | integer | `300` | Max REST requests per tenant per window |
| `RATE_LIMIT_ADMIN_MAX` | integer | `30` | Max admin requests per IP per window |
| `RATE_LIMIT_MSG_WINDOW_MS` | integer (ms) | `60000` | Sliding window for `message:send` rate limiting (1 min) |
| `RATE_LIMIT_MSG_MAX` | integer | `60` | Max `message:send` events per user per window |
| `RATE_LIMIT_TYPING_WINDOW_MS` | integer (ms) | `60000` | Sliding window for `typing:start` rate limiting (1 min) |
| `RATE_LIMIT_TYPING_MAX` | integer | `20` | Max `typing:start` events per user per window |
| `RATE_LIMIT_MAX_CONNECTIONS` | integer | `1000` | Max concurrent socket connections per tenant (per-process) |

### Startup validation

Three checks run before Relay accepts any connections:

1. **Admin key safety** — if `NODE_ENV=production` and `RELAY_ADMIN_KEY` is still the dev default (`dev_admin_key_replace_in_production`), the process exits immediately with a fatal log message. This prevents deploying Relay with a publicly known admin key.

2. **Operator JWT secret safety** — if `NODE_ENV=production` and `OPERATOR_JWT_SECRET` is still the dev default, the process exits immediately. Set it to a random secret before going to production.

3. **MongoDB connectivity** — `mongoose.connect()` is called before the HTTP server starts listening. A connection failure causes the process to exit with a non-zero code. MongoDB is a hard dependency; Relay cannot operate without it.

All other misconfigured variables (wrong type, empty string) fall back to their compiled defaults silently. If rate limits or connection caps behave unexpectedly, double-check variable names for typos — Node.js does not warn on unrecognised env vars.

---

## Reverse Proxy — nginx

### Why WebSocket headers are required

Socket.io opens a WebSocket connection after an HTTP upgrade handshake. nginx must forward the `Upgrade` and `Connection` headers — without them, nginx will silently drop the upgrade and Socket.io will fall back to HTTP long-polling, which breaks reconnection state and increases latency.

### Single-process (one Relay instance)

```nginx
server {
    listen      443 ssl;
    server_name relay.yourapp.com;

    ssl_certificate     /etc/ssl/certs/relay.crt;
    ssl_certificate_key /etc/ssl/private/relay.key;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;
    ssl_session_cache   shared:SSL:10m;

    location / {
        proxy_pass         http://127.0.0.1:3001;
        proxy_http_version 1.1;

        # Required for WebSocket upgrade
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";

        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;

        # WebSocket connections are long-lived — extend read/send timeouts
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}

server {
    listen      80;
    server_name relay.yourapp.com;
    return      301 https://$host$request_uri;
}
```

### Multi-process with Redis adapter

When `REDIS_URL` is set, any Relay process can handle any client — use `least_conn` (or `round_robin`) to distribute load:

```nginx
upstream relay_pool {
    least_conn;
    server relay-1.internal:3001;
    server relay-2.internal:3001;
    server relay-3.internal:3001;
    keepalive 32;
}

server {
    listen      443 ssl;
    server_name relay.yourapp.com;

    # ... ssl settings (same as above) ...

    location / {
        proxy_pass         http://relay_pool;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

### Multi-process without Redis adapter (sticky sessions)

If `REDIS_URL` is unset, each Relay process holds its own in-memory Socket.io state. A client must always reconnect to the same process, or room memberships and presence state are lost.

Use `ip_hash` to pin each client IP to one upstream:

```nginx
upstream relay_pool {
    ip_hash;   # pins each client IP to one upstream
    server relay-1.internal:3001;
    server relay-2.internal:3001;
}
```

> **Prefer the Redis adapter over sticky sessions.** Sticky sessions break silently when a process restarts — the client reconnects to a different process with no room memberships. The Redis adapter routes correctly regardless of which process handles a given connection.

### Health check probe

The `/health` endpoint requires no authentication. Use it for nginx upstream health checks or load-balancer probes:

```nginx
upstream relay_pool {
    least_conn;
    server relay-1.internal:3001;
    server relay-2.internal:3001;
    keepalive 32;

    # Remove an upstream from rotation when /health returns non-2xx
    # (requires nginx Plus or the open-source health_check module)
}
```

With a standard load balancer, poll `GET /health` and remove instances that return `503 degraded`.

---

## Structured Logging

Relay uses **[pino](https://getpino.io/)** for structured JSON logging. Every log line is a single JSON object — pipe the output to any log aggregator (Datadog, Loki, CloudWatch, etc.) without a parser.

### Log levels

| Level | When |
|-------|------|
| `fatal` | Uncaught exceptions, startup failures — process exits |
| `error` | Unhandled errors in route/socket handlers |
| `warn`  | Degraded conditions (e.g. Redis keyspace notifications unavailable) |
| `info`  | Server start, connections, normal lifecycle events |
| `debug` | Everything else; default in development, suppressed in production |

Set the level with `LOG_LEVEL=debug|info|warn|error`. Defaults to `debug` in development and `info` in production (`NODE_ENV=production`).

### Request tracing

[pino-http](https://github.com/pinojs/pino-http) middleware assigns every HTTP request a `reqId` (UUID) and logs the completed request at the appropriate level. After auth middleware resolves, `tenantId` and `userId` are bound into `req.log` so every subsequent log line from that request carries both fields automatically.

Example log line from a route handler error:
```json
{
  "level": "error",
  "time": "2026-05-26T12:00:00.000Z",
  "service": "relay",
  "reqId": "a1b2c3d4-...",
  "tenantId": "abc123",
  "userId": "alice",
  "err": { "type": "Error", "message": "...", "stack": "..." },
  "msg": "POST /conversations failed"
}
```

Socket event handler errors carry `tenantId`, `userId`, and `socketId` instead of `reqId`.

### Suppressed logs

Health check (`GET /health`) requests are excluded from the pino-http request log to avoid noise in high-frequency uptime monitoring.

---

## Health Check

`GET /health` performs a live connectivity check against every upstream dependency and returns a structured response.

### Healthy response — `200 OK`

```json
{
  "status": "ok",
  "service": "relay",
  "timestamp": "2026-05-26T12:00:00.000Z",
  "checks": {
    "mongodb": { "status": "ok", "responseTimeMs": 3 },
    "redis":   { "status": "ok", "responseTimeMs": 1 }
  }
}
```

When Redis is not configured: `"redis": { "status": "disabled" }`.

### Degraded response — `503 Service Unavailable`

Returned when MongoDB **or** Redis is unreachable:

```json
{
  "status": "degraded",
  "service": "relay",
  "timestamp": "2026-05-26T12:00:00.000Z",
  "checks": {
    "mongodb": { "status": "error", "responseTimeMs": 5001, "error": "ECONNREFUSED" },
    "redis":   { "status": "ok",    "responseTimeMs": 1 }
  }
}
```

Use the 503 status code in load-balancer health checks to automatically remove a degraded instance from the rotation.

---

## Error Format

All REST error responses use a consistent shape:

```json
{ "error": "<human-readable message>", "code": "<machine-readable code>", "details": [...] }
```

`details` is only present on validation errors (array of per-field messages).

Socket.io error events use:

```json
{ "event": "<originating event>", "code": "<machine-readable code>", "message": "<human-readable message>" }
```

### Error code registry

| Code | HTTP / Context | Meaning |
|------|---------------|---------|
| `MISSING_API_KEY` | 401 | `X-Relay-Api-Key` header absent |
| `MISSING_TOKEN` | 401 | `Authorization` header absent |
| `INVALID_API_KEY` | 401 | API key not found or tenant inactive |
| `INVALID_TOKEN` | 401 | JWT verification failed or expired |
| `INVALID_ADMIN_KEY` | 401 | Admin key incorrect |
| `VALIDATION_ERROR` | 400 | Request body / query failed schema validation |
| `INVALID_ID` | 400 | URL parameter is not a valid MongoDB ObjectId |
| `INVALID_JSON` | 400 | Request body is not valid JSON |
| `INVALID_PAYLOAD` | socket | Socket event payload failed validation |
| `INVALID_REQUEST` | 400 | Semantically invalid request (e.g. self-DM) |
| `NOT_FOUND` | 404 | Resource not found or access denied |
| `FORBIDDEN` | 403 | Authenticated but not authorised |
| `RATE_LIMITED` | 429 / socket | Rate limit exceeded |
| `CONNECTION_LIMIT` | socket | Per-tenant socket connection cap reached |
| `PAYLOAD_TOO_LARGE` | 413 | Body exceeds 64 KB limit |
| `INTERNAL_ERROR` | 500 / socket | Unexpected server error |

---

## Global Error Boundaries

Relay guards against crashes silently dropping functionality at two levels:

**Socket event handlers** — every handler is wrapped with `wrapHandler()`, which catches any uncaught throw, logs the error with full context (tenantId, userId, socketId, event name), and emits `{ event, code: "INTERNAL_ERROR", message: "Internal error." }` back to the client. Inner try/catch blocks still handle known errors with specific codes; `wrapHandler` is the outer safety net for anything unexpected.

**Process level** — two global handlers prevent silent failures:

```
unhandledRejection → logger.error (process continues)
uncaughtException  → logger.fatal + process.exit(1)
```

`uncaughtException` forces a restart (via a process manager like PM2 or a container restart policy) rather than leaving the process in an unknown state.
