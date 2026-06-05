# iOS Integration Guide

This guide covers integrating Relay into a native iOS app using Swift.
There is no iOS SDK — the app talks directly to Relay's REST API and
Socket.IO server.

---

## Table of Contents

1. [Dependencies](#dependencies)
2. [Backend: Token Endpoint](#backend-token-endpoint)
3. [RelayClient Singleton](#relayclient-singleton)
4. [Connecting a User](#connecting-a-user)
5. [Conversation List](#conversation-list)
6. [Opening a Channel](#opening-a-channel)
7. [Sending Messages](#sending-messages)
8. [Real-Time Events](#real-time-events)
9. [File Uploads](#file-uploads)
10. [Typing Indicators](#typing-indicators)
11. [Unread Counts](#unread-counts)
12. [Group Channels](#group-channels)
13. [Background Reconnection](#background-reconnection)
14. [Pitfalls and Gotchas](#pitfalls-and-gotchas)

---

## Dependencies

**Swift Package Manager** — add in Xcode via *File → Add Package Dependencies*:

```
https://github.com/socketio/socket.io-client-swift
```

Choose version **≥ 16.0.0** (Socket.IO 4.x protocol).

No extra HTTP library is needed — `URLSession` handles all REST calls.

**Minimum deployment target:** iOS 15 (for `async`/`await` URLSession API).
If you need iOS 13/14, replace the async helpers with completion handlers.

---

## Backend: Token Endpoint

Relay authenticates users via JWT tokens signed with your tenant's `apiSecret`.
**Never embed `apiSecret` in your iOS app.** Your own backend issues tokens:

```js
// Node.js / Express — your backend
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

The `id` claim becomes the user's ID inside Relay. It must be stable and
unique within your tenant.

---

## RelayClient Singleton

Create a singleton that owns the `URLSession` configuration and the Socket.IO
manager. Never recreate these objects per view.

```swift
// RelayClient.swift
import Foundation
import SocketIO

// MARK: - Errors

enum RelayError: Error {
    case badURL
    case httpError(Int, String)
    case decodingError
}

// MARK: - Client

final class RelayClient {

    static let shared = RelayClient()

    // ── Configuration ─────────────────────────────────────────────────────────
    private let baseURL = "https://relay.yourhost.com"
    private let apiKey  = "your-tenant-api-key"

    // ── State ─────────────────────────────────────────────────────────────────
    private(set) var currentUserId: String?
    private var token: String?

    private var manager: SocketManager?
    private(set) var socket: SocketIOClient?

    private let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config)
    }()

    private init() {}

    // MARK: - HTTP

    func request(
        method: String,
        path: String,
        body: [String: Any]? = nil,
        query: [String: String] = [:]
    ) async throws -> [String: Any] {
        var components = URLComponents(string: baseURL + path)!
        if !query.isEmpty {
            components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        guard let url = components.url else { throw RelayError.badURL }

        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue(apiKey,                       forHTTPHeaderField: "X-Relay-Api-Key")
        req.setValue("Bearer \(token ?? "")",      forHTTPHeaderField: "Authorization")

        if let body {
            req.setValue("application/json",       forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let (data, response) = try await session.data(for: req)
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]

        guard (200..<300).contains(statusCode) else {
            let message = json["error"] as? String ?? "Request failed"
            throw RelayError.httpError(statusCode, message)
        }
        return json
    }

    // MARK: - Socket accessors

    func on(_ event: String, callback: @escaping NormalCallback) {
        socket?.on(event, callback: callback)
    }

    func off(_ event: String) {
        socket?.off(event)
    }

    func emit(_ event: String, _ payload: [String: Any]) {
        socket?.emit(event, payload)
    }

    // MARK: - Connect / disconnect

    func connect(userId: String, userToken: String) {
        currentUserId = userId
        token         = userToken

        manager = SocketManager(
            socketURL: URL(string: baseURL)!,
            config: [.log(false), .compress, .reconnects(true), .reconnectWait(2)]
        )
        socket = manager?.defaultSocket

        // Auth is sent as the Socket.IO handshake payload (→ socket.handshake.auth on server)
        socket?.connect(withPayload: ["token": userToken, "apiKey": apiKey])
    }

    func disconnect() {
        socket?.disconnect()
        socket        = nil
        manager       = nil
        token         = nil
        currentUserId = nil
    }

    // ── Token refresh (call before reconnect on auth errors) ──────────────────

    func updateToken(_ newToken: String) {
        token = newToken
    }
}
```

---

## Connecting a User

```swift
// In your AuthViewModel or similar
func login() async throws {
    // 1. Fetch a token from your backend
    let (data, _) = try await URLSession.shared.data(for: yourBackendTokenRequest())
    let json = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    let token = json["token"] as! String

    // 2. Connect to Relay
    RelayClient.shared.connect(userId: myUserId, userToken: token)

    // 3. Handle auth errors (expired token, etc.)
    RelayClient.shared.on(SocketClientEvent.error.rawValue) { [weak self] data, _ in
        let message = (data.first as? String) ?? ""
        if message.contains("INVALID_TOKEN") {
            Task {
                let newToken = try await self?.refreshToken()
                RelayClient.shared.updateToken(newToken ?? "")
                RelayClient.shared.socket?.connect(withPayload: [
                    "token": newToken ?? "",
                    "apiKey": "your-tenant-api-key",
                ])
            }
        }
    }
}

func logout() {
    RelayClient.shared.disconnect()
}
```

---

## Conversation List

```swift
// Fetch all conversations the user participates in
func getConversations() async throws -> [[String: Any]] {
    let result = try await RelayClient.shared.request(method: "GET", path: "/v1/conversations")
    return result["conversations"] as? [[String: Any]] ?? []
}

// Find or create a DM with another user (idempotent)
func openDM(recipientId: String) async throws -> [String: Any] {
    let result = try await RelayClient.shared.request(
        method: "POST",
        path:   "/v1/conversations",
        body:   ["recipientId": recipientId]
    )
    return result["conversation"] as? [String: Any] ?? [:]
}
```

---

## Opening a Channel

"Opening a channel" means joining a Socket.IO room for a conversation and
loading its message history.

```swift
// ChatViewModel.swift
import Combine

@MainActor
final class ChatViewModel: ObservableObject {

    let conversationId: String

    @Published var messages: [[String: Any]] = []
    private var seenIds = Set<String>()

    init(conversationId: String) {
        self.conversationId = conversationId
    }

    func open() {
        // 1. Join the Socket.IO room
        RelayClient.shared.emit("conversation:join", ["conversationId": conversationId])

        // 2. Bind real-time events
        RelayClient.shared.on("message:new") { [weak self] data, _ in
            guard let self,
                  let payload  = data.first as? [String: Any],
                  let message  = payload["message"] as? [String: Any],
                  message["conversationId"] as? String == self.conversationId
            else { return }
            self.addMessage(message)
            // ACK delivery so watermark advances
            if let msgId = message["_id"] as? String {
                RelayClient.shared.emit("message:ack", [
                    "conversationId": self.conversationId,
                    "messageId":      msgId,
                ])
            }
        }

        RelayClient.shared.on("messages:catchup") { [weak self] data, _ in
            guard let self,
                  let payload  = data.first as? [String: Any],
                  payload["conversationId"] as? String == self.conversationId,
                  let messages = payload["messages"] as? [[String: Any]]
            else { return }
            messages.forEach { self.addMessage($0) }
            // ACK the last message
            if let lastId = messages.last?["_id"] as? String {
                RelayClient.shared.emit("message:ack", [
                    "conversationId": self.conversationId,
                    "messageId":      lastId,
                ])
            }
        }

        RelayClient.shared.on("message:updated") { [weak self] data, _ in
            guard let self,
                  let payload = data.first as? [String: Any],
                  let message = payload["message"] as? [String: Any],
                  message["conversationId"] as? String == self.conversationId
            else { return }
            self.updateMessage(message)
        }

        RelayClient.shared.on("message:deleted") { [weak self] data, _ in
            guard let self,
                  let payload = data.first as? [String: Any],
                  payload["conversationId"] as? String == self.conversationId,
                  let msgId   = payload["messageId"] as? String
            else { return }
            self.deleteMessage(id: msgId)
        }

        // 3. Load initial history
        Task { await loadHistory() }

        // 4. Mark read
        RelayClient.shared.emit("message:read", ["conversationId": conversationId])
    }

    func close() {
        RelayClient.shared.emit("conversation:leave", ["conversationId": conversationId])
        RelayClient.shared.off("message:new")
        RelayClient.shared.off("messages:catchup")
        RelayClient.shared.off("message:updated")
        RelayClient.shared.off("message:deleted")
    }

    // Paginated history — pass the previous nextCursor to load older pages
    func loadHistory(before: String? = nil) async {
        var query: [String: String] = ["limit": "30"]
        if let before { query["before"] = before }
        guard let result = try? await RelayClient.shared.request(
            method: "GET",
            path:   "/v1/conversations/\(conversationId)/messages",
            query:  query
        ) else { return }
        let history = result["messages"] as? [[String: Any]] ?? []
        history.forEach { addMessage($0) }
        // store result["nextCursor"] as? String for pagination
    }

    private func addMessage(_ msg: [String: Any]) {
        guard let id = msg["_id"] as? String, seenIds.insert(id).inserted else { return }
        messages.insert(msg, at: 0)
    }

    private func updateMessage(_ updated: [String: Any]) {
        guard let id = updated["_id"] as? String else { return }
        if let idx = messages.firstIndex(where: { $0["_id"] as? String == id }) {
            messages[idx] = updated
        }
    }

    private func deleteMessage(id: String) {
        messages.removeAll { $0["_id"] as? String == id }
    }
}
```

---

## Sending Messages

```swift
// Plain text
RelayClient.shared.emit("message:send", [
    "conversationId": conversationId,
    "text":           "Hello!",
])

// With reply
RelayClient.shared.emit("message:send", [
    "conversationId": conversationId,
    "text":           "Agreed",
    "replyTo":        ["messageId": originalMessageId],
])

// With @mention
RelayClient.shared.emit("message:send", [
    "conversationId": conversationId,
    "text":           "Hey @alice",
    "mentions":       [aliceUserId],
])

// With attachment (upload first — see File Uploads)
RelayClient.shared.emit("message:send", [
    "conversationId": conversationId,
    "attachments":    [attachmentDict],
])
```

At least one of `text` or `attachments` is required. Rate limit: 60 messages/minute.

---

## Real-Time Events

| Socket.IO event | When | Key payload fields |
|-----------------|------|--------------------|
| `message:new` | New message arrives | `message` — full message object |
| `message:updated` | Edit, reaction, link preview | `message` — full updated object |
| `message:deleted` | Message hard-deleted | `conversationId`, `messageId` |
| `message:read` | Participant marked read | `conversationId`, `userId`, `messageIds`, `readAt` |
| `message:reaction` | Reaction added/removed | `messageId`, `emoji`, `userId`, `action`, `reactions` |
| `messages:catchup` | Missed messages on rejoin | `conversationId`, `messages[]`, `hasMore` |
| `typing:update` | Typing state changed | `conversationId`, `userId`, `isTyping` |
| `presence:update` | User connected/disconnected | `userId`, `online` |
| `presence:snapshot` | Snapshot on join | `presenceMap: [userId: Bool]` |
| `group:member:updated` | Member added/removed | `groupId`, `added[]`, `removed[]`, `members[]` |
| `unread:update` | Unread count changed | `conversationId`, `count` |
| `mention:received` | Current user @mentioned | `conversationId`, `messageId`, `fromUserId` |
| `error` | Server rejected an event | `event`, `code`, `message` |

See [docs/socket-events.md](socket-events.md) for full payload shapes.

---

## File Uploads

Upload files with a multipart `POST /v1/upload` before attaching them to a message.

```swift
func uploadFile(fileURL: URL, mimeType: String) async throws -> [String: Any] {
    let boundary = UUID().uuidString
    var req = URLRequest(url: URL(string: "\(baseURL)/v1/upload")!)
    req.httpMethod = "POST"
    req.setValue("your-tenant-api-key",          forHTTPHeaderField: "X-Relay-Api-Key")
    req.setValue("Bearer \(token ?? "")",         forHTTPHeaderField: "Authorization")
    req.setValue("multipart/form-data; boundary=\(boundary)",
                                                  forHTTPHeaderField: "Content-Type")

    let fileData = try Data(contentsOf: fileURL)
    var body = Data()
    let nl = "\r\n"
    body.append("--\(boundary)\(nl)".data(using: .utf8)!)
    body.append("Content-Disposition: form-data; name=\"file\"; filename=\"\(fileURL.lastPathComponent)\"\(nl)".data(using: .utf8)!)
    body.append("Content-Type: \(mimeType)\(nl)\(nl)".data(using: .utf8)!)
    body.append(fileData)
    body.append("\(nl)--\(boundary)--\(nl)".data(using: .utf8)!)
    req.httpBody = body

    let (data, response) = try await session.data(for: req)
    let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
    let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    guard (200..<300).contains(statusCode) else {
        throw RelayError.httpError(statusCode, json["error"] as? String ?? "Upload failed")
    }
    return json["attachment"] as? [String: Any] ?? [:]
    // { url, name, mimeType, size }
}
```

Then pass the result in `message:send`:

```swift
let attachment = try await uploadFile(fileURL: pickedURL, mimeType: "image/jpeg")
RelayClient.shared.emit("message:send", [
    "conversationId": conversationId,
    "attachments":    [attachment],
])
```

---

## Typing Indicators

```swift
private var typingStopTask: Task<Void, Never>?
private let typingStopDelay: Duration = .seconds(3)

func onTextChanged(_ text: String) {
    if !text.isEmpty {
        RelayClient.shared.emit("typing:start", ["conversationId": conversationId])
        typingStopTask?.cancel()
        typingStopTask = Task {
            try? await Task.sleep(for: typingStopDelay)
            guard !Task.isCancelled else { return }
            RelayClient.shared.emit("typing:stop", ["conversationId": conversationId])
        }
    } else {
        typingStopTask?.cancel()
        RelayClient.shared.emit("typing:stop", ["conversationId": conversationId])
    }
}
```

Listen for others' typing state:

```swift
RelayClient.shared.on("typing:update") { [weak self] data, _ in
    guard let self,
          let payload      = data.first as? [String: Any],
          payload["conversationId"] as? String == self.conversationId,
          let userId       = payload["userId"]   as? String,
          let isTyping     = payload["isTyping"]  as? Bool
    else { return }

    if isTyping {
        self.typingUsers.insert(userId)
    } else {
        self.typingUsers.remove(userId)
    }
}
```

---

## Unread Counts

```swift
// Fetch on startup
func getUnreadCounts() async throws -> [String: Any] {
    return try await RelayClient.shared.request(method: "GET", path: "/v1/conversations/unread")
    // { unread: [conversationId: Int], total: Int, mentions: [conversationId: Int], totalMentions: Int }
}

// Keep in sync in real time
RelayClient.shared.on("unread:update") { [weak self] data, _ in
    guard let payload        = data.first as? [String: Any],
          let conversationId = payload["conversationId"] as? String,
          let count          = payload["count"] as? Int
    else { return }
    self?.updateBadge(conversationId: conversationId, count: count)
}
```

---

## Group Channels

```swift
// Create a new group (always creates — not idempotent)
func createGroup(name: String, memberIds: [String]) async throws -> [String: Any] {
    let result = try await RelayClient.shared.request(
        method: "POST",
        path:   "/v1/groups",
        body:   ["name": name, "memberIds": memberIds]
    )
    return result["group"] as? [String: Any] ?? [:]
    // { _id, conversationId, name, members, createdBy }
}

// Get group details
func getGroup(groupId: String) async throws -> [String: Any] {
    let result = try await RelayClient.shared.request(method: "GET", path: "/v1/groups/\(groupId)")
    return result["group"] as? [String: Any] ?? [:]
}

// Add or remove members
func updateMembers(groupId: String, add: [String] = [], remove: [String] = []) async throws {
    try await RelayClient.shared.request(
        method: "PATCH",
        path:   "/v1/groups/\(groupId)/members",
        body:   ["add": add, "remove": remove]
    )
}
```

A group has a `conversationId` — open a channel for it using the same
`conversation:join` flow as a DM. The `group:member:updated` socket event
fires when members change.

---

## Background Reconnection

iOS suspends socket connections when the app goes to the background.
Use `NotificationCenter` to reconnect when the app returns to the foreground.

```swift
// In AppDelegate or SceneDelegate
NotificationCenter.default.addObserver(
    forName: UIApplication.willEnterForegroundNotification,
    object: nil,
    queue: .main
) { _ in
    guard let socket = RelayClient.shared.socket else { return }

    if socket.status != .connected {
        // Reconnect — withPayload re-sends the auth token
        socket.connect(withPayload: [
            "token":  RelayClient.shared.currentToken ?? "",
            "apiKey": "your-tenant-api-key",
        ])
    }

    // Re-join active rooms so catchup fires for missed messages
    for conversationId in activeConversationIds {
        RelayClient.shared.emit("conversation:join", ["conversationId": conversationId])
    }
}
```

The server fires `messages:catchup` automatically after each
`conversation:join` for messages missed while the socket was suspended.
Your `message:new` handler should deduplicate by `_id` (use the `seenIds`
set in `ChatViewModel`) since catchup and live events can overlap briefly.

> **Expose `currentToken`** — add `private(set) var currentToken: String?` to
> `RelayClient` and assign it alongside `token` in `connect()` and
> `updateToken()` so the foreground handler can read it.

---

## Pitfalls and Gotchas

| # | Symptom | Cause | Fix |
|---|---------|-------|-----|
| 1 | `App Transport Security` blocks connection | ATS requires HTTPS by default | Use `https://` for your Relay URL. For local dev, add an ATS exception in `Info.plist` |
| 2 | Socket connects but no events arrive | Forgot `conversation:join` after connecting | Emit `conversation:join` with the `conversationId` once the socket is connected |
| 3 | Duplicate messages after returning from background | `message:new` and `messages:catchup` overlap | Deduplicate by `_id` with a `seenIds` set |
| 4 | `INVALID_TOKEN` error on reconnect | JWT expired while app was backgrounded | Catch `SocketClientEvent.error`, refresh token, call `updateToken()` and reconnect with new payload |
| 5 | File upload crashes or returns 400 | `Content-Type` boundary mismatch | Build the multipart body manually as shown above — do not let URLSession set Content-Type when you set `httpBody` directly |
| 6 | Socket callbacks update UI off main thread | Socket.IO-Client-Swift fires callbacks on a background queue | Wrap UI updates in `DispatchQueue.main.async { }` or mark the function `@MainActor` |
| 7 | `messages:catchup` never fires on first join | First-ever join initialises watermark to now | Load initial history via `GET /v1/conversations/:id/messages` on first open |
| 8 | Group creation creates a duplicate group | `POST /v1/groups` is not idempotent | Cache the `conversationId` after creation; use `conversation:join` to reopen it |
| 9 | Reactions or edits not reflected in message list | Only listening for `message:new`, not `message:updated` | Bind `message:updated` and replace the message in your array by `_id` |
| 10 | Typing indicator never clears | `typing:stop` not emitted on submit, clear, or view disappear | Call `typing:stop` when text is cleared, message is sent, and in `close()` / `deinit` |
| 11 | Push token not delivered on simulator | APNs does not work on the iOS Simulator | Test push notifications on a physical device |
