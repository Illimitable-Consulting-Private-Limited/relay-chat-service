# React Native Integration Guide

This guide covers integrating the Relay chat SDK into a React Native app (Expo or bare workflow).

---

## Table of Contents

1. [Installation](#installation)
2. [Backend: Token Endpoint](#backend-token-endpoint)
3. [SDK Singleton](#sdk-singleton)
4. [Connecting and Disconnecting](#connecting-and-disconnecting)
5. [Conversation List Screen](#conversation-list-screen)
6. [Chat Screen](#chat-screen)
7. [Sending Messages](#sending-messages)
8. [File and Image Uploads](#file-and-image-uploads)
9. [Background Reconnection with AppState](#background-reconnection-with-appstate)
10. [Push Notifications](#push-notifications)
11. [Pitfalls and Gotchas](#pitfalls-and-gotchas)

---

## Installation

```bash
npm install @illimitable-consulting/relay-client socket.io-client
```

```js
import { RelayClient } from '@illimitable-consulting/relay-client';
```

**Expo managed workflow** requires one additional polyfill because the global `URL` constructor is not fully available on older React Native versions:

```bash
npx expo install react-native-url-polyfill
```

Add this as the **very first import** in your entry file (`App.js` or `index.js`):

```js
import 'react-native-url-polyfill/auto';
```

If you skip this you will see `TypeError: Invalid URL` errors from the SDK's origin normaliser.

---

## Backend: Token Endpoint

Relay authenticates users via JWT tokens signed with your tenant's `apiSecret`. **Never ship `apiSecret` in your mobile app.** Your own backend must issue tokens:

```js
// Express example — your backend (not Relay)
const jwt = require('jsonwebtoken');

app.post('/api/relay-token', requireAuth, (req, res) => {
  const token = jwt.sign(
    { id: req.user.id, name: req.user.displayName },
    process.env.RELAY_API_SECRET,
    { expiresIn: '1h' }
  );
  res.json({ token });
});
```

The `id` claim becomes the user's ID inside Relay. It must be stable and unique within your tenant.

---

## SDK Singleton

Create a module that holds a single `RelayClient` instance across your app. Recreating the client on every render causes duplicate socket connections.

```js
// src/lib/relay.js
import RelayClient from './relay-client';

let _client = null;

export function getRelayClient() {
  if (!_client) {
    _client = RelayClient.getInstance(
      'https://relay.yourhost.com',  // your Relay server URL
      'your-tenant-api-key'          // apiKey (public — safe to bundle)
    );
  }
  return _client;
}
```

---

## Connecting and Disconnecting

Connect after your app's own authentication succeeds. Pass a **token provider function** — not a token string — so the SDK can silently refresh the token when it reconnects after a background kill.

```js
import { getRelayClient } from '../lib/relay';

async function connectRelay(user) {
  const client = getRelayClient();
  await client.connectUser(
    { id: user.id, name: user.displayName },
    async () => {
      // Called on initial connect AND every reconnect
      const res = await fetch('https://your-backend.com/api/relay-token', {
        method:  'POST',
        headers: { Authorization: `Bearer ${getMyAppToken()}` },
      });
      const { token } = await res.json();
      return token;
    }
  );
}

async function disconnectRelay() {
  const client = getRelayClient();
  await client.disconnectUser();
}
```

Call `connectRelay` after login, `disconnectRelay` on logout.

---

## Conversation List Screen

```jsx
import React, { useEffect, useState } from 'react';
import { FlatList, Text, TouchableOpacity, View } from 'react-native';
import { getRelayClient } from '../lib/relay';

export default function ConversationListScreen({ navigation }) {
  const [conversations, setConversations] = useState([]);

  useEffect(() => {
    const client = getRelayClient();

    client.getConversations().then(({ conversations }) => {
      setConversations(conversations);
    });

    // Real-time new message updates the list order and preview
    const handler = ({ message }) => {
      setConversations(prev => {
        const idx = prev.findIndex(c => String(c._id) === String(message.conversationId));
        if (idx === -1) return prev;
        const updated = { ...prev[idx], lastMessage: message };
        return [updated, ...prev.filter((_, i) => i !== idx)];
      });
    };

    client.on('message:new', handler);
    return () => client.off('message:new', handler);
  }, []);

  return (
    <FlatList
      data={conversations}
      keyExtractor={item => String(item._id)}
      renderItem={({ item }) => (
        <TouchableOpacity onPress={() => navigation.navigate('Chat', { conversation: item })}>
          <View>
            <Text>{item.participant?.name ?? 'Chat'}</Text>
            <Text numberOfLines={1}>{item.lastMessage?.text ?? ''}</Text>
          </View>
        </TouchableOpacity>
      )}
    />
  );
}
```

---

## Chat Screen

```jsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { getRelayClient } from '../lib/relay';

export default function ChatScreen({ route }) {
  const { conversation } = route.params;
  const otherUserId = conversation.participantIds.find(id => id !== getRelayClient()._user.id);

  const [messages, setMessages]         = useState([]);
  const [nextCursor, setNextCursor]     = useState(null);
  const [loadingMore, setLoadingMore]   = useState(false);
  const [typingUsers, setTypingUsers]   = useState(new Set());
  const [inputText, setInputText]       = useState('');
  const channelRef                      = useRef(null);
  const seenIds                         = useRef(new Set());

  // Deduplicate helper — prevents duplicates from catchup + real-time overlap
  const addMessages = useCallback((incoming, prepend = false) => {
    const fresh = incoming.filter(m => !seenIds.current.has(String(m._id)));
    fresh.forEach(m => seenIds.current.add(String(m._id)));
    setMessages(prev => prepend ? [...prev, ...fresh] : [...fresh, ...prev]);
  }, []);

  useEffect(() => {
    const client = getRelayClient();
    const channel = client.channel({ members: [client._user.id, otherUserId] });
    channelRef.current = channel;

    channel.watch().then(({ messages: history, nextCursor: cursor }) => {
      setNextCursor(cursor);
      addMessages(history);
    });

    channel.on('message.new',      ({ message })  => addMessages([message]));
    channel.on('messages.catchup', ({ messages }) => addMessages(messages));

    channel.on('typing.start', ({ userId }) =>
      setTypingUsers(prev => new Set([...prev, userId]))
    );
    channel.on('typing.stop', ({ userId }) =>
      setTypingUsers(prev => { const s = new Set(prev); s.delete(userId); return s; })
    );

    channel.markRead();

    return () => {
      channel.stopWatch?.();
    };
  }, [otherUserId, addMessages]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const { messages: older, nextCursor: cursor } = await channelRef.current.getHistory({ before: nextCursor });
    setNextCursor(cursor);
    addMessages(older, true); // prepend = true (older messages go to end of inverted list)
    setLoadingMore(false);
  };

  const send = async () => {
    const text = inputText.trim();
    if (!text) return;
    setInputText('');
    await channelRef.current.sendMessage({ text });
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <FlatList
        inverted
        data={messages}
        keyExtractor={item => String(item._id)}
        onEndReached={loadMore}
        onEndReachedThreshold={0.3}
        renderItem={({ item }) => (
          <View>
            <Text>{item.sender?.name}: {item.text}</Text>
          </View>
        )}
      />
      {typingUsers.size > 0 && <Text>Someone is typing…</Text>}
      <View style={{ flexDirection: 'row' }}>
        <TextInput
          value={inputText}
          onChangeText={text => {
            setInputText(text);
            if (text.length > 0) channelRef.current?.startTyping();
            else channelRef.current?.stopTyping();
          }}
          placeholder="Message"
          style={{ flex: 1 }}
        />
        <TouchableOpacity onPress={send}>
          <Text>Send</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}
```

**Why `inverted`?** A `FlatList` with `inverted` renders newest messages at the bottom and makes `onEndReached` fire when the user scrolls *up* — the standard pattern for chat. The trade-off is that your data array must also be newest-first.

---

## Sending Messages

```js
// Plain text
await channel.sendMessage({ text: 'Hello!' });

// With attachment (see File Uploads section for how to get the attachment object)
await channel.sendMessage({ attachments: [attachment] });

// With @mention
await channel.sendMessage({ text: 'Hey @alice', mentions: [aliceUserId] });

// Reply to a message
await channel.sendMessage({ text: 'Agreed', replyTo: { messageId: originalMessage._id } });
```

---

## File and Image Uploads

React Native's image picker returns objects of the form `{ uri, name, type }` — not `Blob` or `File`. The SDK's `channel.uploadFile()` checks `instanceof Blob` and takes a different code path for Node/Buffer, **neither of which matches the RN picker format**.

Upload files directly instead:

```js
import * as ImagePicker from 'expo-image-picker'; // or react-native-image-picker

async function pickAndSend(channel, client) {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'] });
  if (result.canceled) return;

  const asset = result.assets[0];

  // Build FormData with the RN-style object — do NOT set Content-Type manually
  const form = new FormData();
  form.append('file', {
    uri:  asset.uri,
    name: asset.fileName ?? 'photo.jpg',
    type: asset.mimeType ?? 'image/jpeg',
  });

  const res = await fetch(`https://relay.yourhost.com/v1/upload`, {
    method:  'POST',
    headers: {
      Authorization:    `Bearer ${client._token}`,
      'X-Relay-Api-Key': client._apiKey,
      // DO NOT set Content-Type here — React Native sets it automatically
      // including the correct multipart boundary
    },
    body: form,
  });

  const data = await res.json();
  if (!res.ok) throw new Error(data.error);

  await channel.sendMessage({ attachments: [data.attachment] });
}
```

Setting `Content-Type: multipart/form-data` manually **without** the boundary string causes the server to reject the request with a parse error. Leave it unset and let the RN `fetch` implementation add the correct header.

---

## Background Reconnection with AppState

iOS and Android close socket connections when your app goes to background. Use `AppState` to reconnect when the user returns:

```js
import { AppState } from 'react-native';
import { getRelayClient } from '../lib/relay';

// Call this once near your app root (e.g. inside App.js useEffect)
export function setupAppStateHandler() {
  const subscription = AppState.addEventListener('change', async nextState => {
    if (nextState !== 'active') return;

    const client = getRelayClient();
    if (!client._socket?.connected) {
      // Socket is gone — reconnect. The token provider function handles refresh.
      client._socket?.connect();
    }

    // Re-join any active channel rooms and request missed messages
    for (const channel of client._channels?.values() ?? []) {
      if (channel._conversationId) {
        client._socket.emit('conversation:join', {
          conversationId: channel._conversationId,
        });
      }
    }
  });

  return () => subscription.remove();
}
```

The `messages:catchup` event fires automatically after `conversation:join` for any messages missed while disconnected. Your `channel.on('messages.catchup', ...)` handler (which deduplicates by `_id`) handles these.

---

## Push Notifications

When a user is not in the foreground, push is the only delivery mechanism. Relay can call your webhook on `message.new`; your webhook then forwards to FCM/APNs.

### 1. Configure your webhook

```bash
curl -X POST https://relay.yourhost.com/v1/account/webhook \
  -H "X-Relay-Api-Key: your-api-key" \
  -H "X-Relay-Api-Secret: your-api-secret" \
  -H "Content-Type: application/json" \
  -d '{
    "url":    "https://your-backend.com/webhooks/relay",
    "events": ["message.new"]
  }'
```

The response includes a `secret` generated by the server — store it in your backend env as `RELAY_WEBHOOK_SECRET`. It is shown only once.

### 2. Webhook handler

The `X-Relay-Signature` header has the format `t={unix_ts},v1={hmac_hex}`. The HMAC is computed over `${timestamp}.${rawBody}`.

```js
app.post('/webhooks/relay', express.raw({ type: 'application/json' }), (req, res) => {
  // Verify HMAC-SHA256 signature
  const sigHeader = req.headers['x-relay-signature'] ?? '';
  const body      = req.body.toString();

  const [tPart, v1Part] = sigHeader.split(',');
  const timestamp = tPart?.slice(2);           // strip "t="
  const v1        = v1Part?.slice(3);          // strip "v1="

  const expected = crypto
    .createHmac('sha256', process.env.RELAY_WEBHOOK_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex');

  const sigBuf = Buffer.from(v1 ?? '',      'hex');
  const expBuf = Buffer.from(expected,      'hex');
  if (sigBuf.length === 0 || sigBuf.length !== expBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return res.status(401).send('Bad signature');
  }

  const event = JSON.parse(body);
  if (event.event !== 'message.new') return res.sendStatus(200);

  const { message } = event;

  // Look up the recipient's FCM/APNs token from your database
  // then forward via firebase-admin or apn
  sendPushToUser(message.recipientId, {
    title: message.sender.name,
    body:  message.text ?? '📎 Attachment',
    data:  { conversationId: String(message.conversationId) },
  });

  res.sendStatus(200);
});
```

### 3. Handle notification tap in RN

```js
import messaging from '@react-native-firebase/messaging';

messaging().onNotificationOpenedApp(remoteMessage => {
  const { conversationId } = remoteMessage.data;
  navigation.navigate('Chat', { conversationId });
});
```

---

## Pitfalls and Gotchas

| # | Symptom | Cause | Fix |
|---|---------|-------|-----|
| 1 | `Network request failed` when connecting | Using `localhost` as the Relay URL | Use your machine's LAN IP (`192.168.x.x`) or an ngrok tunnel during development |
| 2 | `TypeError: Invalid URL` from SDK | `URL` global not available in older RN | Add `react-native-url-polyfill/auto` as first import in entry file |
| 3 | File upload returns 400 / `Unexpected end of form` | Manually setting `Content-Type: multipart/form-data` without boundary | Remove the `Content-Type` header from the `fetch` call — RN sets it automatically |
| 4 | `channel.uploadFile(asset)` fails | SDK checks `instanceof Blob`; RN picker objects are plain `{ uri, name, type }` | Bypass `channel.uploadFile` and build `FormData` manually as shown above |
| 5 | No CORS errors but still blocked | CORS does not apply to React Native — RN makes direct TCP connections, not browser requests | Ignore CORS. If blocked, check your `Authorization` / `X-Relay-Api-Key` headers instead |
| 6 | Messages arrive out of order or duplicated after foreground | `messages:catchup` and `message:new` overlap during reconnect window | Always deduplicate by `_id` before adding to state (use the `seenIds` ref pattern above) |
| 7 | Token expired — socket silently drops | Socket.io reconnects using the original handshake query, which carries the stale token | Pass a **function** to `connectUser`, not a token string, so it is called fresh on every reconnect |
| 8 | Keyboard covers the input on iOS | `KeyboardAvoidingView` without correct offset | Use `behavior="padding"` on iOS with `keyboardVerticalOffset` matching your header height |
| 9 | `URLSearchParams` not available | Not polyfilled in all RN environments | Use the same `react-native-url-polyfill` package (it polyfills both `URL` and `URLSearchParams`) |
| 10 | Messages not updating the conversation list in real time | Listening on `client.on('message:new', …)` after the socket event name changed | The client-level event is `'message:new'` (colon, server event name); the channel-level is `'message.new'` (dot). They are different. Use `channel.on('message.new', …)` inside the chat screen and `client.on` at the list level only if the client exposes it |
| 11 | Typing indicator never clears | `stopTyping` not called when input is cleared or screen unmounts | Call `channel.stopTyping()` in your `onChangeText` when text becomes empty and in `useEffect` cleanup |
| 12 | App crashes with `Cannot read properties of null` after logout | Calling SDK methods while `_socket` is `null` after `disconnectUser()` | Guard with `if (!client._connected) return` or check `client._socket?.connected` before emitting |
