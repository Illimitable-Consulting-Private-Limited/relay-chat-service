import { RELAY_URL, RELAY_API_KEY } from './config';

// The SDK lives at the repo root — Metro is configured to watch that directory.
const {
  RelayClient,
  RelayChannel,
  RelayGroupChannel,
} = require('../../../../sdk/relay-client');

// ── Singleton access ───────────────────────────────────────────────────────────

export function getClient() {
  return RelayClient._instance;
}

export async function connectUser(user, token) {
  RelayClient._instance = null; // reset any leftover singleton from a previous login
  const client = RelayClient.getInstance(RELAY_URL, RELAY_API_KEY);
  await client.connectUser(user, token);
  return client;
}

export async function disconnectUser() {
  const client = RelayClient._instance;
  if (client) await client.disconnectUser();
}

// ── Active channel store ───────────────────────────────────────────────────────
// Stored here rather than in route params so the channel object (which contains
// sockets and Sets) is never serialised by React Navigation.

let _activeChannel = null;

export function setActiveChannel(ch) { _activeChannel = ch; }
export function getActiveChannel()   { return _activeChannel; }

// ── Open an existing conversation without re-creating it ───────────────────────
// groupChannel.watch() calls POST /v1/groups (always creates a new group), so
// for conversations opened from the list we bypass watch() and configure the
// channel handle manually instead.
//
// Note: this touches SDK internals (_conversationId, _watched, _bindSocketEvents)
// which is acceptable in a demo context.

export function openExistingConversation(conversationId, isGroup = false) {
  const client = getClient();
  const ch = isGroup
    ? new RelayGroupChannel(client, {})
    : new RelayChannel(client, {});

  ch._conversationId = conversationId;
  ch._watched        = true;
  client._registerChannel(ch);
  ch._bindSocketEvents();
  client._socket.emit('conversation:join', { conversationId });
  return ch;
}
