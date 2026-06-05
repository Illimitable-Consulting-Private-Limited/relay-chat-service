# Android Integration Guide

This guide covers integrating Relay into a native Android app using either
**Kotlin** (coroutines) or **Java** (callbacks + `ExecutorService`).
There is no Android SDK — the app talks directly to Relay's REST API and
Socket.IO server.

Every code section shows both languages. Pick whichever matches your project.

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

Add to your module-level `build.gradle`:

**Kotlin projects:**
```groovy
dependencies {
    implementation 'io.socket:socket.io-client:2.1.0'
    implementation 'com.squareup.okhttp3:okhttp:4.12.0'
    implementation 'org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1'
}
```

**Java projects:**
```groovy
dependencies {
    implementation 'io.socket:socket.io-client:2.1.0'
    implementation 'com.squareup.okhttp3:okhttp:4.12.0'
}
```

Add the internet permission to `AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.INTERNET" />
```

---

## Backend: Token Endpoint

Relay authenticates users via JWT tokens signed with your tenant's `apiSecret`.
**Never embed `apiSecret` in your Android app.** Your own backend issues tokens:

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

Create a singleton that owns the OkHttp client and the Socket.IO socket.
Recreating these objects causes duplicate connections.

**Kotlin:**
```kotlin
// RelayClient.kt
import io.socket.client.IO
import io.socket.client.Socket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

object RelayClient {

    // ── Configuration ─────────────────────────────────────────────────────────
    private const val BASE_URL = "https://relay.yourhost.com"
    private const val API_KEY  = "your-tenant-api-key"

    // ── State ─────────────────────────────────────────────────────────────────
    var currentUserId: String? = null
        private set

    private var token: String? = null
    private var socket: Socket? = null

    private val http = OkHttpClient.Builder()
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    // ── HTTP helper ───────────────────────────────────────────────────────────

    suspend fun request(
        method: String,
        path: String,
        body: JSONObject? = null,
        query: Map<String, String> = emptyMap(),
    ): JSONObject = withContext(Dispatchers.IO) {
        val url = buildString {
            append(BASE_URL)
            append(path)
            if (query.isNotEmpty()) {
                append('?')
                append(query.entries.joinToString("&") { (k, v) ->
                    "${k.urlEncode()}=${v.urlEncode()}"
                })
            }
        }

        val requestBody = when {
            body != null -> body.toString()
                .toRequestBody("application/json; charset=utf-8".toMediaType())
            method != "GET" && method != "DELETE" ->
                "".toRequestBody("application/json".toMediaType())
            else -> null
        }

        val req = Request.Builder()
            .url(url)
            .header("X-Relay-Api-Key", API_KEY)
            .header("Authorization", "Bearer ${token ?: ""}")
            .method(method, requestBody)
            .build()

        val response = http.newCall(req).execute()
        val raw = response.body?.string() ?: "{}"
        val json = JSONObject(raw)

        if (!response.isSuccessful) {
            throw RelayException(json.optString("error", "Request failed"), response.code)
        }
        json
    }

    // ── Socket accessors ──────────────────────────────────────────────────────

    fun getSocket(): Socket? = socket

    fun onSocket(event: String, handler: (Array<Any>) -> Unit) {
        socket?.on(event) { args -> handler(args) }
    }

    fun offSocket(event: String) {
        socket?.off(event)
    }

    fun emitSocket(event: String, payload: JSONObject) {
        socket?.emit(event, payload)
    }

    // ── Connection ────────────────────────────────────────────────────────────

    fun connect(userId: String, userToken: String) {
        currentUserId = userId
        token         = userToken

        val opts = IO.Options().apply {
            auth         = mapOf("token" to userToken, "apiKey" to API_KEY)
            transports   = arrayOf("websocket")
            reconnection = true
        }

        socket?.disconnect()
        socket = IO.socket(BASE_URL, opts).also { it.connect() }
    }

    fun disconnect() {
        socket?.disconnect()
        socket        = null
        token         = null
        currentUserId = null
    }

    fun updateToken(newToken: String) {
        // Reconnect with the refreshed token; clears the old socket
        val userId = currentUserId ?: return
        connect(userId, newToken)
    }
}

class RelayException(message: String, val statusCode: Int) : Exception(message)

private fun String.urlEncode(): String =
    java.net.URLEncoder.encode(this, "UTF-8")
```

**Java:**
```java
// RelayClient.java
import io.socket.client.IO;
import io.socket.client.Socket;
import okhttp3.*;
import org.json.JSONObject;
import java.io.IOException;
import java.net.URLEncoder;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import android.os.Handler;
import android.os.Looper;

public class RelayClient {

    // ── Configuration ─────────────────────────────────────────────────────────
    private static final String BASE_URL = "https://relay.yourhost.com";
    private static final String API_KEY  = "your-tenant-api-key";

    // ── Singleton ─────────────────────────────────────────────────────────────
    private static volatile RelayClient INSTANCE;

    public static RelayClient getInstance() {
        if (INSTANCE == null) {
            synchronized (RelayClient.class) {
                if (INSTANCE == null) INSTANCE = new RelayClient();
            }
        }
        return INSTANCE;
    }

    // ── State ─────────────────────────────────────────────────────────────────
    private String currentUserId;
    private String token;
    private Socket socket;

    private final OkHttpClient http;
    private final ExecutorService executor;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private RelayClient() {
        http     = new OkHttpClient.Builder().callTimeout(30, TimeUnit.SECONDS).build();
        executor = Executors.newCachedThreadPool();
    }

    // ── Callback interface ────────────────────────────────────────────────────

    public interface Callback<T> {
        void onSuccess(T result);
        void onError(Exception error);
    }

    // ── HTTP helper ───────────────────────────────────────────────────────────

    public void request(String method, String path, JSONObject body,
                        Map<String, String> query, Callback<JSONObject> callback) {
        executor.execute(() -> {
            try {
                JSONObject result = requestSync(method, path, body, query);
                mainHandler.post(() -> callback.onSuccess(result));
            } catch (Exception e) {
                mainHandler.post(() -> callback.onError(e));
            }
        });
    }

    private JSONObject requestSync(String method, String path,
                                   JSONObject body, Map<String, String> query)
            throws IOException, RelayException {
        StringBuilder urlBuilder = new StringBuilder(BASE_URL).append(path);
        if (query != null && !query.isEmpty()) {
            urlBuilder.append('?');
            boolean first = true;
            for (Map.Entry<String, String> entry : query.entrySet()) {
                if (!first) urlBuilder.append('&');
                urlBuilder.append(URLEncoder.encode(entry.getKey(),   "UTF-8"))
                          .append('=')
                          .append(URLEncoder.encode(entry.getValue(), "UTF-8"));
                first = false;
            }
        }

        MediaType json = MediaType.get("application/json; charset=utf-8");
        RequestBody requestBody = null;
        if (body != null) {
            requestBody = RequestBody.create(body.toString(), json);
        } else if (!method.equals("GET") && !method.equals("DELETE")) {
            requestBody = RequestBody.create("", json);
        }

        Request req = new Request.Builder()
                .url(urlBuilder.toString())
                .header("X-Relay-Api-Key", API_KEY)
                .header("Authorization", "Bearer " + (token != null ? token : ""))
                .method(method, requestBody)
                .build();

        try (Response response = http.newCall(req).execute()) {
            String raw = response.body() != null ? response.body().string() : "{}";
            JSONObject result = new JSONObject(raw);
            if (!response.isSuccessful()) {
                throw new RelayException(result.optString("error", "Request failed"),
                                         response.code());
            }
            return result;
        }
    }

    // ── Socket accessors ──────────────────────────────────────────────────────

    public Socket getSocket() { return socket; }

    public void onSocket(String event, io.socket.emitter.Emitter.Listener listener) {
        if (socket != null) socket.on(event, listener);
    }

    public void offSocket(String event) {
        if (socket != null) socket.off(event);
    }

    public void emitSocket(String event, JSONObject payload) {
        if (socket != null) socket.emit(event, payload);
    }

    // ── Connection ────────────────────────────────────────────────────────────

    public void connect(String userId, String userToken) {
        currentUserId = userId;
        token         = userToken;

        try {
            IO.Options opts = new IO.Options();
            Map<String, String> auth = new HashMap<>();
            auth.put("token",  userToken);
            auth.put("apiKey", API_KEY);
            opts.auth         = auth;
            opts.transports   = new String[]{"websocket"};
            opts.reconnection = true;

            if (socket != null) socket.disconnect();
            socket = IO.socket(BASE_URL, opts);
            socket.connect();
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    public void disconnect() {
        if (socket != null) { socket.disconnect(); socket = null; }
        token         = null;
        currentUserId = null;
    }

    public void updateToken(String newToken) {
        // Reconnect with the refreshed token; clears the old socket
        if (currentUserId != null) connect(currentUserId, newToken);
    }

    public String getCurrentUserId() { return currentUserId; }

    // ── Exception ─────────────────────────────────────────────────────────────

    public static class RelayException extends Exception {
        public final int statusCode;
        public RelayException(String message, int statusCode) {
            super(message);
            this.statusCode = statusCode;
        }
    }
}
```

---

## Connecting a User

Fetch a token from your backend then call `RelayClient.connect()`.

**Kotlin:**
```kotlin
// In your ViewModel or Repository
suspend fun login(userId: String) {
    // 1. Fetch token from your backend
    val response = yourBackendClient.post("/relay-token") { /* auth headers */ }
    val token = response.body.token

    // 2. Connect to Relay
    RelayClient.connect(userId, token)

    // 3. Listen for auth errors (expired token)
    RelayClient.onSocket(Socket.EVENT_CONNECT_ERROR) { args ->
        val err = args.firstOrNull()?.toString() ?: ""
        if ("INVALID_TOKEN" in err) {
            coroutineScope.launch {
                val newToken = yourBackendClient.post("/relay-token").body.token
                RelayClient.updateToken(newToken)
            }
        }
    }
}

fun logout() {
    RelayClient.disconnect()
}
```

**Java:**
```java
void login(String userId) {
    // 1. Fetch token from your backend (example using OkHttp directly)
    fetchTokenFromBackend(token -> {
        // 2. Connect to Relay
        RelayClient.getInstance().connect(userId, token);

        // 3. Listen for auth errors (expired token)
        RelayClient.getInstance().onSocket(Socket.EVENT_CONNECT_ERROR, args -> {
            String err = args.length > 0 ? args[0].toString() : "";
            if (err.contains("INVALID_TOKEN")) {
                fetchTokenFromBackend(newToken ->
                    RelayClient.getInstance().updateToken(newToken)
                );
            }
        });
    });
}

void logout() {
    RelayClient.getInstance().disconnect();
}
```

---

## Conversation List

**Kotlin:**
```kotlin
// Fetch all conversations the user participates in
suspend fun getConversations(): JSONArray {
    val result = RelayClient.request("GET", "/v1/conversations")
    return result.getJSONArray("conversations")
}

// Find or create a DM with another user (idempotent)
suspend fun openDm(recipientId: String): JSONObject {
    val result = RelayClient.request(
        "POST",
        "/v1/conversations",
        JSONObject().put("recipientId", recipientId),
    )
    return result.getJSONObject("conversation")
}
```

**Java:**
```java
// Fetch all conversations
void getConversations(RelayClient.Callback<JSONArray> callback) {
    RelayClient.getInstance().request("GET", "/v1/conversations", null, null,
        new RelayClient.Callback<JSONObject>() {
            @Override public void onSuccess(JSONObject result) {
                callback.onSuccess(result.optJSONArray("conversations"));
            }
            @Override public void onError(Exception e) { callback.onError(e); }
        });
}

// Find or create a DM with another user (idempotent)
void openDm(String recipientId, RelayClient.Callback<JSONObject> callback) {
    try {
        JSONObject body = new JSONObject().put("recipientId", recipientId);
        RelayClient.getInstance().request("POST", "/v1/conversations", body, null,
            new RelayClient.Callback<JSONObject>() {
                @Override public void onSuccess(JSONObject result) {
                    callback.onSuccess(result.optJSONObject("conversation"));
                }
                @Override public void onError(Exception e) { callback.onError(e); }
            });
    } catch (Exception e) { callback.onError(e); }
}
```

---

## Opening a Channel

"Opening a channel" means joining a Socket.IO room for a conversation and
loading its message history.

**Kotlin:**
```kotlin
class ChatViewModel(private val conversationId: String) : ViewModel() {

    private val _messages = MutableStateFlow<List<JSONObject>>(emptyList())
    val messages: StateFlow<List<JSONObject>> = _messages

    private val seenIds = mutableSetOf<String>()

    fun open() {
        // 1. Join the Socket.IO room
        RelayClient.emitSocket(
            "conversation:join",
            JSONObject().put("conversationId", conversationId),
        )

        // 2. Bind real-time events
        RelayClient.onSocket("message:new") { args ->
            val msg = (args[0] as JSONObject).getJSONObject("message")
            if (msg.getString("conversationId") == conversationId) addMessage(msg)
        }

        RelayClient.onSocket("messages:catchup") { args ->
            val data = args[0] as JSONObject
            if (data.getString("conversationId") == conversationId) {
                val batch = data.getJSONArray("messages")
                for (i in 0 until batch.length()) addMessage(batch.getJSONObject(i))
                if (batch.length() > 0) {
                    val lastId = batch.getJSONObject(batch.length() - 1).getString("_id")
                    RelayClient.emitSocket(
                        "message:ack",
                        JSONObject().put("conversationId", conversationId)
                                   .put("messageId", lastId),
                    )
                }
            }
        }

        RelayClient.onSocket("message:updated") { args ->
            val msg = (args[0] as JSONObject).getJSONObject("message")
            if (msg.getString("conversationId") == conversationId) updateMessage(msg)
        }

        RelayClient.onSocket("message:deleted") { args ->
            val data = args[0] as JSONObject
            if (data.getString("conversationId") == conversationId)
                deleteMessage(data.getString("messageId"))
        }

        // 3. Load initial history
        viewModelScope.launch { loadHistory() }

        // 4. Mark read
        RelayClient.emitSocket("message:read", JSONObject().put("conversationId", conversationId))
    }

    suspend fun loadHistory(before: String? = null) {
        val query = buildMap {
            put("limit", "30")
            before?.let { put("before", it) }
        }
        val result = RelayClient.request("GET", "/v1/conversations/$conversationId/messages", query = query)
        val history = result.getJSONArray("messages")
        for (i in 0 until history.length()) addMessage(history.getJSONObject(i))
    }

    private fun addMessage(msg: JSONObject) {
        val id = msg.getString("_id")
        if (seenIds.add(id)) {
            _messages.update { current -> listOf(msg) + current }
        }
    }

    private fun updateMessage(updated: JSONObject) {
        val id = updated.getString("_id")
        _messages.update { current ->
            current.map { if (it.getString("_id") == id) updated else it }
        }
    }

    private fun deleteMessage(messageId: String) {
        _messages.update { current -> current.filter { it.getString("_id") != messageId } }
    }

    override fun onCleared() {
        super.onCleared()
        RelayClient.emitSocket("conversation:leave", JSONObject().put("conversationId", conversationId))
        RelayClient.offSocket("message:new")
        RelayClient.offSocket("messages:catchup")
        RelayClient.offSocket("message:updated")
        RelayClient.offSocket("message:deleted")
    }
}
```

**Java:**
```java
public class ChatViewModel extends ViewModel {

    private final String conversationId;
    private final MutableLiveData<List<JSONObject>> messages = new MutableLiveData<>(new ArrayList<>());
    private final Set<String> seenIds = Collections.synchronizedSet(new HashSet<>());

    public ChatViewModel(String conversationId) {
        this.conversationId = conversationId;
    }

    public LiveData<List<JSONObject>> getMessages() { return messages; }

    public void open() {
        RelayClient relay = RelayClient.getInstance();

        // 1. Join the Socket.IO room
        try {
            relay.emitSocket("conversation:join",
                new JSONObject().put("conversationId", conversationId));
        } catch (Exception ignored) {}

        // 2. Bind real-time events
        relay.onSocket("message:new", args -> {
            try {
                JSONObject msg = ((JSONObject) args[0]).getJSONObject("message");
                if (conversationId.equals(msg.getString("conversationId"))) addMessage(msg);
            } catch (Exception ignored) {}
        });

        relay.onSocket("messages:catchup", args -> {
            try {
                JSONObject data = (JSONObject) args[0];
                if (!conversationId.equals(data.getString("conversationId"))) return;
                JSONArray batch = data.getJSONArray("messages");
                for (int i = 0; i < batch.length(); i++) addMessage(batch.getJSONObject(i));
                if (batch.length() > 0) {
                    String lastId = batch.getJSONObject(batch.length() - 1).getString("_id");
                    relay.emitSocket("message:ack", new JSONObject()
                        .put("conversationId", conversationId)
                        .put("messageId", lastId));
                }
            } catch (Exception ignored) {}
        });

        relay.onSocket("message:updated", args -> {
            try {
                JSONObject msg = ((JSONObject) args[0]).getJSONObject("message");
                if (conversationId.equals(msg.getString("conversationId"))) updateMessage(msg);
            } catch (Exception ignored) {}
        });

        relay.onSocket("message:deleted", args -> {
            try {
                JSONObject data = (JSONObject) args[0];
                if (conversationId.equals(data.getString("conversationId")))
                    deleteMessage(data.getString("messageId"));
            } catch (Exception ignored) {}
        });

        // 3. Load initial history
        loadHistory(null);

        // 4. Mark read
        try {
            relay.emitSocket("message:read",
                new JSONObject().put("conversationId", conversationId));
        } catch (Exception ignored) {}
    }

    public void loadHistory(String before) {
        Map<String, String> query = new HashMap<>();
        query.put("limit", "30");
        if (before != null) query.put("before", before);

        RelayClient.getInstance().request(
            "GET", "/v1/conversations/" + conversationId + "/messages",
            null, query,
            new RelayClient.Callback<JSONObject>() {
                @Override public void onSuccess(JSONObject result) {
                    try {
                        JSONArray history = result.getJSONArray("messages");
                        for (int i = 0; i < history.length(); i++)
                            addMessage(history.getJSONObject(i));
                    } catch (Exception ignored) {}
                }
                @Override public void onError(Exception e) { /* handle */ }
            });
    }

    private void addMessage(JSONObject msg) {
        try {
            String id = msg.getString("_id");
            if (!seenIds.add(id)) return;
            List<JSONObject> current = messages.getValue();
            List<JSONObject> updated = new ArrayList<>();
            updated.add(msg);
            if (current != null) updated.addAll(current);
            messages.postValue(updated);
        } catch (Exception ignored) {}
    }

    private void updateMessage(JSONObject updated) {
        try {
            String id = updated.getString("_id");
            List<JSONObject> current = messages.getValue();
            if (current == null) return;
            List<JSONObject> next = new ArrayList<>(current);
            for (int i = 0; i < next.size(); i++) {
                if (id.equals(next.get(i).getString("_id"))) { next.set(i, updated); break; }
            }
            messages.postValue(next);
        } catch (Exception ignored) {}
    }

    private void deleteMessage(String messageId) {
        List<JSONObject> current = messages.getValue();
        if (current == null) return;
        List<JSONObject> next = new ArrayList<>();
        for (JSONObject msg : current) {
            try { if (!messageId.equals(msg.getString("_id"))) next.add(msg); }
            catch (Exception ignored) { next.add(msg); }
        }
        messages.postValue(next);
    }

    @Override
    protected void onCleared() {
        super.onCleared();
        RelayClient relay = RelayClient.getInstance();
        try {
            relay.emitSocket("conversation:leave",
                new JSONObject().put("conversationId", conversationId));
        } catch (Exception ignored) {}
        relay.offSocket("message:new");
        relay.offSocket("messages:catchup");
        relay.offSocket("message:updated");
        relay.offSocket("message:deleted");
    }
}
```

---

## Sending Messages

**Kotlin:**
```kotlin
// Plain text
RelayClient.emitSocket(
    "message:send",
    JSONObject().put("conversationId", conversationId).put("text", "Hello!"),
)

// With reply
RelayClient.emitSocket(
    "message:send",
    JSONObject()
        .put("conversationId", conversationId)
        .put("text", "Agreed")
        .put("replyTo", JSONObject().put("messageId", originalMessageId)),
)

// With attachment (upload first — see File Uploads)
RelayClient.emitSocket(
    "message:send",
    JSONObject()
        .put("conversationId", conversationId)
        .put("attachments", JSONArray().put(attachmentObject)),
)
```

**Java:**
```java
// Plain text
try {
    RelayClient.getInstance().emitSocket("message:send",
        new JSONObject().put("conversationId", conversationId).put("text", "Hello!"));
} catch (Exception ignored) {}

// With reply
try {
    RelayClient.getInstance().emitSocket("message:send", new JSONObject()
        .put("conversationId", conversationId)
        .put("text", "Agreed")
        .put("replyTo", new JSONObject().put("messageId", originalMessageId)));
} catch (Exception ignored) {}

// With attachment
try {
    RelayClient.getInstance().emitSocket("message:send", new JSONObject()
        .put("conversationId", conversationId)
        .put("attachments", new JSONArray().put(attachmentObject)));
} catch (Exception ignored) {}
```

At least one of `text` or `attachments` is required. The server broadcasts
`message:new` to all room members on success. Rate limit: 60 messages/minute.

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
| `presence:snapshot` | Snapshot on join | `presenceMap: { userId: boolean }` |
| `group:member:updated` | Member added/removed | `groupId`, `added[]`, `removed[]`, `members[]` |
| `unread:update` | Unread count changed | `conversationId`, `count` |
| `mention:received` | Current user @mentioned | `conversationId`, `messageId`, `fromUserId` |
| `error` | Server rejected an event | `event`, `code`, `message` |

See [docs/socket-events.md](socket-events.md) for full payload shapes.

---

## File Uploads

Upload files with a multipart `POST /v1/upload` before sending the message.

**Kotlin:**
```kotlin
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File

suspend fun uploadFile(file: File, mimeType: String): JSONObject =
    withContext(Dispatchers.IO) {
        val requestBody = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("file", file.name, file.asRequestBody(mimeType.toMediaType()))
            .build()

        val req = Request.Builder()
            .url("$BASE_URL/v1/upload")
            .header("X-Relay-Api-Key", API_KEY)
            .header("Authorization", "Bearer ${token ?: ""}")
            .post(requestBody)
            .build()

        val response = http.newCall(req).execute()
        val raw = response.body?.string() ?: "{}"
        val json = JSONObject(raw)
        if (!response.isSuccessful) throw RelayException(json.optString("error"), response.code)
        json.getJSONObject("attachment")
        // { url, name, mimeType, size }
    }

// Then send:
val attachment = uploadFile(selectedFile, "image/jpeg")
RelayClient.emitSocket(
    "message:send",
    JSONObject().put("conversationId", conversationId)
               .put("attachments", JSONArray().put(attachment)),
)
```

**Java:**
```java
void uploadFile(File file, String mimeType, RelayClient.Callback<JSONObject> callback) {
    RelayClient.getInstance().getExecutor().execute(() -> {
        try {
            RequestBody fileBody = RequestBody.create(file, MediaType.get(mimeType));
            RequestBody multipart = new MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("file", file.getName(), fileBody)
                .build();

            Request req = new Request.Builder()
                .url(BASE_URL + "/v1/upload")
                .header("X-Relay-Api-Key", API_KEY)
                .header("Authorization", "Bearer " + (token != null ? token : ""))
                .post(multipart)
                .build();

            try (Response response = http.newCall(req).execute()) {
                String raw = response.body() != null ? response.body().string() : "{}";
                JSONObject json = new JSONObject(raw);
                if (!response.isSuccessful())
                    throw new RelayClient.RelayException(json.optString("error"), response.code());
                JSONObject attachment = json.getJSONObject("attachment");
                mainHandler.post(() -> callback.onSuccess(attachment));
            }
        } catch (Exception e) {
            mainHandler.post(() -> callback.onError(e));
        }
    });
}

// Expose executor and http from RelayClient (add public getters):
// public ExecutorService getExecutor() { return executor; }
// public OkHttpClient getHttp() { return http; }

// Then send:
uploadFile(selectedFile, "image/jpeg", new RelayClient.Callback<JSONObject>() {
    @Override public void onSuccess(JSONObject attachment) {
        try {
            RelayClient.getInstance().emitSocket("message:send", new JSONObject()
                .put("conversationId", conversationId)
                .put("attachments", new JSONArray().put(attachment)));
        } catch (Exception ignored) {}
    }
    @Override public void onError(Exception e) { /* handle */ }
});
```

---

## Typing Indicators

**Kotlin:**
```kotlin
private var typingJob: Job? = null
private val TYPING_STOP_MS = 3_000L

fun onTextChanged(text: String) {
    if (text.isNotEmpty()) {
        RelayClient.emitSocket("typing:start", JSONObject().put("conversationId", conversationId))
        typingJob?.cancel()
        typingJob = viewModelScope.launch {
            delay(TYPING_STOP_MS)
            RelayClient.emitSocket("typing:stop", JSONObject().put("conversationId", conversationId))
        }
    } else {
        typingJob?.cancel()
        RelayClient.emitSocket("typing:stop", JSONObject().put("conversationId", conversationId))
    }
}

// Listen for others' typing
RelayClient.onSocket("typing:update") { args ->
    val data     = args[0] as JSONObject
    if (data.getString("conversationId") != conversationId) return@onSocket
    val userId   = data.getString("userId")
    val isTyping = data.getBoolean("isTyping")
    _typingUsers.update { if (isTyping) it + userId else it - userId }
}
```

**Java:**
```java
private final Handler typingHandler = new Handler(Looper.getMainLooper());
private Runnable stopTypingRunnable;

public void onTextChanged(String text) {
    try {
        if (!text.isEmpty()) {
            RelayClient.getInstance().emitSocket("typing:start",
                new JSONObject().put("conversationId", conversationId));
            typingHandler.removeCallbacks(stopTypingRunnable);
            stopTypingRunnable = () -> {
                try {
                    RelayClient.getInstance().emitSocket("typing:stop",
                        new JSONObject().put("conversationId", conversationId));
                } catch (Exception ignored) {}
            };
            typingHandler.postDelayed(stopTypingRunnable, 3000);
        } else {
            typingHandler.removeCallbacks(stopTypingRunnable);
            RelayClient.getInstance().emitSocket("typing:stop",
                new JSONObject().put("conversationId", conversationId));
        }
    } catch (Exception ignored) {}
}

// Listen for others' typing
RelayClient.getInstance().onSocket("typing:update", args -> {
    try {
        JSONObject data = (JSONObject) args[0];
        if (!conversationId.equals(data.getString("conversationId"))) return;
        String userId   = data.getString("userId");
        boolean isTyping = data.getBoolean("isTyping");
        // update your typingUsers set and refresh UI
        if (isTyping) typingUsers.add(userId); else typingUsers.remove(userId);
        updateTypingIndicator();
    } catch (Exception ignored) {}
});
```

---

## Unread Counts

**Kotlin:**
```kotlin
// Fetch on startup
suspend fun getUnreadCounts(): JSONObject {
    return RelayClient.request("GET", "/v1/conversations/unread")
    // { unread: { conversationId: count }, total, mentions, totalMentions }
}

// Keep in sync in real time
RelayClient.onSocket("unread:update") { args ->
    val data           = args[0] as JSONObject
    val conversationId = data.getString("conversationId")
    val count          = data.getInt("count")
    updateBadge(conversationId, count)
}
```

**Java:**
```java
// Fetch on startup
void getUnreadCounts(RelayClient.Callback<JSONObject> callback) {
    RelayClient.getInstance().request("GET", "/v1/conversations/unread",
        null, null, callback);
}

// Keep in sync in real time
RelayClient.getInstance().onSocket("unread:update", args -> {
    try {
        JSONObject data    = (JSONObject) args[0];
        String convId      = data.getString("conversationId");
        int count          = data.getInt("count");
        updateBadge(convId, count);
    } catch (Exception ignored) {}
});
```

---

## Group Channels

**Kotlin:**
```kotlin
// Create a new group (always creates — not idempotent)
suspend fun createGroup(name: String, memberIds: List<String>): JSONObject {
    return RelayClient.request(
        "POST", "/v1/groups",
        JSONObject().put("name", name).put("memberIds", JSONArray(memberIds)),
    )
    // response: { group: { _id, conversationId, name, members, createdBy } }
}

// Get group details
suspend fun getGroup(groupId: String): JSONObject =
    RelayClient.request("GET", "/v1/groups/$groupId")

// Add or remove members
suspend fun updateMembers(groupId: String, add: List<String>, remove: List<String>) {
    RelayClient.request(
        "PATCH", "/v1/groups/$groupId/members",
        JSONObject().put("add", JSONArray(add)).put("remove", JSONArray(remove)),
    )
}
```

**Java:**
```java
// Create a new group (always creates — not idempotent)
void createGroup(String name, List<String> memberIds,
                 RelayClient.Callback<JSONObject> callback) {
    try {
        JSONObject body = new JSONObject()
            .put("name", name)
            .put("memberIds", new JSONArray(memberIds));
        RelayClient.getInstance().request("POST", "/v1/groups", body, null,
            new RelayClient.Callback<JSONObject>() {
                @Override public void onSuccess(JSONObject r) {
                    callback.onSuccess(r.optJSONObject("group"));
                }
                @Override public void onError(Exception e) { callback.onError(e); }
            });
    } catch (Exception e) { callback.onError(e); }
}

// Get group details
void getGroup(String groupId, RelayClient.Callback<JSONObject> callback) {
    RelayClient.getInstance().request("GET", "/v1/groups/" + groupId, null, null,
        new RelayClient.Callback<JSONObject>() {
            @Override public void onSuccess(JSONObject r) {
                callback.onSuccess(r.optJSONObject("group"));
            }
            @Override public void onError(Exception e) { callback.onError(e); }
        });
}

// Add or remove members
void updateMembers(String groupId, List<String> add, List<String> remove,
                   RelayClient.Callback<JSONObject> callback) {
    try {
        JSONObject body = new JSONObject()
            .put("add",    new JSONArray(add))
            .put("remove", new JSONArray(remove));
        RelayClient.getInstance().request("PATCH", "/v1/groups/" + groupId + "/members",
            body, null, callback);
    } catch (Exception e) { callback.onError(e); }
}
```

A group has a `conversationId` — open a channel for it using the same
`conversation:join` flow as a DM. The `group:member:updated` socket event
fires when members change.

---

## Background Reconnection

Android kills socket connections when the app goes to the background.
Use `DefaultLifecycleObserver` to reconnect when the user returns.

**Kotlin:**
```kotlin
// In Application.onCreate() or your main Activity
ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
    override fun onStart(owner: LifecycleOwner) {
        val socket = RelayClient.getSocket() ?: return
        if (!socket.connected()) socket.connect()
        activeConversationIds.forEach { id ->
            RelayClient.emitSocket("conversation:join", JSONObject().put("conversationId", id))
        }
    }
})
```

**Java:**
```java
// In Application.onCreate() or your main Activity
ProcessLifecycleOwner.get().getLifecycle().addObserver(new DefaultLifecycleObserver() {
    @Override
    public void onStart(@NonNull LifecycleOwner owner) {
        Socket socket = RelayClient.getInstance().getSocket();
        if (socket == null) return;
        if (!socket.connected()) socket.connect();
        for (String id : activeConversationIds) {
            try {
                RelayClient.getInstance().emitSocket("conversation:join",
                    new JSONObject().put("conversationId", id));
            } catch (Exception ignored) {}
        }
    }
});
```

The server fires `messages:catchup` automatically after each
`conversation:join` for any messages missed while the socket was gone.
Deduplicate by `_id` with the `seenIds` set shown in the channel section —
catchup and live events can overlap briefly when reconnecting.

---

## Pitfalls and Gotchas

| # | Symptom | Cause | Fix |
|---|---------|-------|-----|
| 1 | `CLEARTEXT communication not permitted` | HTTP blocked by Android 9+ network policy | Use `https://` for your Relay URL, or add a `network_security_config.xml` for local dev |
| 2 | Socket connects but no events arrive | Forgot `conversation:join` after connecting | Emit `conversation:join` with the `conversationId` after the socket connects |
| 3 | Duplicate messages after returning from background | `message:new` and `messages:catchup` overlap | Deduplicate by `_id` with a `seenIds` set |
| 4 | `INVALID_TOKEN` error on reconnect | JWT expired while app was backgrounded | Catch `Socket.EVENT_CONNECT_ERROR`, refresh token, call `updateToken()` |
| 5 | File upload returns 400 | `Content-Type` set manually without boundary | Use `MultipartBody.Builder` — OkHttp sets the correct `Content-Type` header automatically |
| 6 | Socket events update UI and crash | Socket.IO client fires callbacks off the main thread | Kotlin: use `withContext(Dispatchers.Main)`; Java: use `mainHandler.post(...)` |
| 7 | `messages:catchup` never fires on first join | First-ever join initialises watermark to now | Load initial history via `GET /v1/conversations/:id/messages` instead |
| 8 | Group creation makes a duplicate group | `POST /v1/groups` is not idempotent | Cache the `conversationId` after creation; use `conversation:join` to reopen it |
| 9 | Reactions or edits not reflected in message list | Only listening to `message:new`, not `message:updated` | Bind `message:updated` and replace the message in your list by `_id` |
| 10 | Typing indicator never clears | `typing:stop` not emitted on submit/clear/unmount | Kotlin: cancel the coroutine job; Java: `removeCallbacks` — both in `onCleared`/`onDestroy` |
