/**
 * Relay Client SDK  v2.0
 * ───────────────────────
 * Drop-in multi-tenant chat client for the Relay service.
 * Method signatures are identical to v1 — only getInstance() gains an apiKey.
 *
 * Works in:
 *   - Plain JavaScript / jQuery (browser — via <script> tag or bundler)
 *   - React Native (npm install socket.io-client, then import)
 *
 * Usage:
 *   // 1. Init once with your tenant's apiKey
 *   const client = RelayClient.getInstance('https://relay.yourhost.com', 'your-api-key');
 *
 *   // 2. Connect user (after your app's own login)
 *   await client.connectUser({ id: '123', name: 'Alice' }, jwtToken);
 *
 *   // 3a. Open a 1-on-1 channel
 *   const channel = client.channel({ members: ['123', '456'] });
 *   const { messages } = await channel.watch();
 *
 *   // 3b. Open a group channel (2+ other members)
 *   const group = client.groupChannel({ name: 'Team Chat', members: ['456', '789'] });
 *   const { group: meta, messages } = await group.watch();
 *   group.on('member.added', ({ userIds, members }) => refresh());
 *   await group.addMembers(['999']);
 *   await group.removeMembers(['456']);
 *
 *   // 4. Use it (same API for DMs and groups)
 *   channel.on('message.new', ({ message }) => render(message));
 *   await channel.sendMessage({ text: 'Hello!' });
 *   channel.startTyping();
 *   channel.markRead();
 *
 *   // 5. Logout
 *   await client.disconnectUser();
 */

'use strict';

const getIO = () => {
  if (typeof require !== 'undefined') {
    try { return require('socket.io-client'); } catch (_) {}
  }
  if (typeof io !== 'undefined') return io;
  throw new Error(
    '[Relay] socket.io-client not found. ' +
    'Run: npm install socket.io-client'
  );
};

// ─── RelayChannel ─────────────────────────────────────────────────────────────

class RelayChannel {
  constructor(client, opts = {}) {
    this._client         = client;
    this._members        = opts.members || [];
    this._handlers       = {};
    this._conversationId = null;
    this._watched        = false;
  }

  // ── Event system ─────────────────────────────────────────────────────────

  _emit(event, payload) {
    const handlers = this._handlers[event];
    if (!handlers) return;
    handlers.forEach((fn) => {
      try { fn(payload); }
      catch (err) { console.error(`[Relay] Handler error ("${event}"):`, err); }
    });
  }

  _bindSocketEvents() {
    const socket = this._client._socket;
    const cid    = String(this._conversationId);

    socket.on('message:new', (data) => {
      if (String(data.message?.conversationId) !== cid) return;
      this._emit('message.new', { message: data.message });
      // Auto-acknowledge delivery so server advances lastDeliveredAt
      socket.emit('message:ack', { conversationId: cid, messageId: String(data.message._id) });
    });

    socket.on('messages:catchup', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('messages.catchup', { messages: data.messages, hasMore: data.hasMore });
      // ACK the last message in the batch to advance the watermark
      if (data.messages.length > 0) {
        const last = data.messages[data.messages.length - 1];
        socket.emit('message:ack', { conversationId: cid, messageId: String(last._id) });
      }
    });

    socket.on('message:read', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.read', data);
    });

    socket.on('message:updated', (data) => {
      if (String(data.message?.conversationId) !== cid) return;
      this._emit('message.updated', { message: data.message });
    });

    socket.on('message:deleted', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.deleted', { messageId: data.messageId, conversationId: data.conversationId });
    });

    socket.on('message:reaction', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.reaction', data);
    });

    socket.on('typing:update', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit(data.isTyping ? 'typing.start' : 'typing.stop', {
        userId: data.userId,
      });
    });

    socket.on('presence:update',   (data) => this._emit('presence.update',   data));
    socket.on('presence:snapshot', (data) => this._emit('presence.snapshot', data));

    socket.on('mention:received', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('mention.received', data);
    });

    // Server-emitted error events: { event, code, message }
    // These are socket-level (not scoped to a conversation), so all active
    // channels on the same socket receive them.
    socket.on('error', (data) => this._emit('error', data));
  }

  // ── Public API — identical signatures to v1 ───────────────────────────────

  /**
   * on
   * Register a handler for a channel event.
   *
   * Available events:
   *   'message.new'        { message }
   *   'message.updated'    { message }
   *   'message.deleted'    { messageId, conversationId }
   *   'message.reaction'   { conversationId, messageId, emoji, userId, action, reactions }
   *   'message.read'       { conversationId, userId, messageIds, readAt }
   *   'messages.catchup'   { messages: Message[], hasMore: boolean }
   *   'typing.start'       { userId }
   *   'typing.stop'        { userId }
   *   'presence.update'    { userId, online: boolean }
   *   'presence.snapshot'  { presenceMap: { [userId]: boolean } }
   *   'mention.received'   { conversationId, messageId, fromUserId } — current user was @mentioned
   *   'connection.changed' { online: boolean } — fires on unexpected drop/reconnect
   *   'error'              { event, code, message } — server-side handler error
   */
  on(event, handler) {
    if (!this._handlers[event]) this._handlers[event] = new Set();
    this._handlers[event].add(handler);
    return this;
  }

  /** off — remove a handler */
  off(event, handler) {
    if (this._handlers[event]) this._handlers[event].delete(handler);
    return this;
  }

  /**
   * watch
   * Activates the channel:
   *   1. Finds or creates the conversation via REST
   *   2. Joins the Socket.io room
   *   3. Returns the first page of message history
   *
   * @returns {{ conversation, messages, nextCursor }}
   */
  async watch() {
    if (!this._client._connected) {
      throw new Error('[Relay] Call connectUser() before channel.watch()');
    }

    const myId = String(this._client._user.id);
    const recipientId = this._members.find((m) => String(m) !== myId);
    if (!recipientId) {
      throw new Error('[Relay] channel members must include two different user IDs');
    }

    const convRes = await this._client._fetch('/v1/conversations', {
      method: 'POST',
      body: JSON.stringify({ recipientId }),
    });

    this._conversationId = convRes.conversation._id;
    this._watched        = true;
    this._client._registerChannel(this);

    this._client._socket.emit('conversation:join', {
      conversationId: this._conversationId,
    });

    this._bindSocketEvents();

    const histRes = await this._client._fetch(
      `/v1/conversations/${this._conversationId}/messages`
    );

    return {
      conversation: convRes.conversation,
      messages:     histRes.messages,
      nextCursor:   histRes.nextCursor,
    };
  }

  /**
   * getHistory
   * Load an older page of messages (infinite scroll / load more).
   *
   * @param {{ before?: string, limit?: number }}
   * @returns {{ messages, nextCursor }}
   */
  async getHistory({ before, limit } = {}) {
    this._assertWatched();
    const params = new URLSearchParams();
    if (before) params.set('before', before);
    if (limit)  params.set('limit', String(limit));
    return this._client._fetch(
      `/v1/conversations/${this._conversationId}/messages?${params}`
    );
  }

  /**
   * sendMessage
   * Send a text message, file attachments, or both.
   * Call uploadFile() first to obtain attachment objects, then pass them here.
   *
   * @param {{ text?: string, attachments?: Attachment[], replyTo?: { messageId: string }, mentions?: string[] }}
   *   Attachment: { url, key?, name?, size?, mimeType? }
   *   replyTo: quote-reply to an existing message in this conversation
   *   mentions: array of userId strings for @mentioned participants
   *   At least one of text or attachments is required.
   */
  async sendMessage({ text, attachments, replyTo, mentions } = {}) {
    this._assertWatched();
    if (!text?.trim() && !attachments?.length) throw new Error('[Relay] Provide text, attachments, or both.');
    this._client._socket.emit('message:send', {
      conversationId: this._conversationId,
      ...(text?.trim() ? { text: text.trim() } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(mentions?.length ? { mentions } : {}),
    });
  }

  /**
   * uploadFile
   * Upload a file and receive an attachment descriptor ready to pass to sendMessage.
   * Accepts a browser File / Blob or a Node.js Buffer (with name + mimeType).
   *
   * Browser example:
   *   const { attachment } = await channel.uploadFile(fileInputEl.files[0]);
   *   await channel.sendMessage({ attachments: [attachment] });
   *
   * @param {File|Blob|Buffer} file
   * @param {{ name?: string, mimeType?: string }} [meta]  required when file is a Buffer
   * @returns {{ attachment: { url, key, name, size, mimeType } }}
   */
  async uploadFile(file, meta = {}) {
    this._assertWatched();
    const form = new FormData();
    if (typeof Blob !== 'undefined' && file instanceof Blob) {
      form.append('file', file, meta.name || file.name || 'upload');
    } else {
      // Node.js Buffer path (e.g. tests, React Native with polyfill)
      const { Blob: NodeBlob } = require('buffer');
      const blob = new NodeBlob([file], { type: meta.mimeType || 'application/octet-stream' });
      form.append('file', blob, meta.name || 'upload');
    }
    const res = await fetch(`${this._client._baseUrl}/v1/upload`, {
      method:  'POST',
      headers: {
        'Authorization':   `Bearer ${this._client._token}`,
        'X-Relay-Api-Key': this._client._apiKey,
      },
      body: form,
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(`[Relay] Upload failed: ${data.error || 'Unknown error'}`);
      err.code = data.code;
      throw err;
    }
    return data;
  }

  /**
   * editMessage
   * Edit a previously sent message. Only the sender can edit their own messages.
   * Triggers a message:updated socket event to all channel members.
   *
   * @param {{ messageId: string, text: string }}
   * @returns {{ message }} — updated message with edits history
   */
  async editMessage({ messageId, text } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!text?.trim()) throw new Error('[Relay] message text is required');
    return this._client._fetch(`/v1/messages/${messageId}`, {
      method: 'PUT',
      body: JSON.stringify({ text: text.trim() }),
    });
  }

  /**
   * deleteMessage
   * Hard-deletes a message the current user sent.
   * Only the sender can delete their own messages.
   * Triggers a message:deleted socket event to all channel members.
   *
   * @param {{ messageId: string }}
   * @returns {{ deleted: true, messageId: string }}
   */
  async deleteMessage({ messageId } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    return this._client._fetch(`/v1/messages/${messageId}`, { method: 'DELETE' });
  }

  /**
   * reactToMessage
   * Toggle an emoji reaction on a message. Any conversation participant may react.
   * If the caller already has this emoji on the message it is removed; otherwise added.
   * Triggers a message:reaction socket event with updated grouped counts.
   *
   * @param {{ messageId: string, emoji: string }}
   * @returns {{ message }} — updated message with reactions array
   */
  async reactToMessage({ messageId, emoji } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!emoji?.trim()) throw new Error('[Relay] emoji is required');
    return this._client._fetch(`/v1/messages/${messageId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ emoji: emoji.trim() }),
    });
  }

  /**
   * forwardMessage
   * Copies a message (text + attachments) into another conversation.
   * The new message carries a forwardedFrom field for distinct UI rendering.
   *
   * @param {{ messageId: string, toConversationId: string }}
   * @returns {{ message }} — the newly created forwarded message
   */
  async forwardMessage({ messageId, toConversationId } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!toConversationId) throw new Error('[Relay] toConversationId is required');
    return this._client._fetch(`/v1/messages/${messageId}/forward`, {
      method: 'POST',
      body: JSON.stringify({ toConversationId }),
    });
  }

  /**
   * markRead
   * Marks all unread messages in this channel as read.
   * Call when the user opens or focuses the conversation.
   */
  markRead() {
    this._assertWatched();
    this._client._socket.emit('message:read', {
      conversationId: this._conversationId,
    });
  }

  /** startTyping — call on every keypress */
  startTyping() {
    this._assertWatched();
    this._client._socket.emit('typing:start', {
      conversationId: this._conversationId,
    });
  }

  /** stopTyping — call on blur or after send */
  stopTyping() {
    this._assertWatched();
    this._client._socket.emit('typing:stop', {
      conversationId: this._conversationId,
    });
  }

  /** leave — call when navigating away from the conversation */
  leave() {
    if (!this._conversationId) return;
    this._client._socket.emit('conversation:leave', {
      conversationId: this._conversationId,
    });
    this._watched = false;
    this._client._unregisterChannel(this);
  }

  _assertWatched() {
    if (!this._watched) throw new Error('[Relay] Call channel.watch() first.');
  }
}

// ─── RelayGroupChannel ────────────────────────────────────────────────────────

/**
 * RelayGroupChannel
 * A handle to a group conversation (2+ participants).
 * Same event API as RelayChannel, plus member management methods.
 *
 * Usage:
 *   const group = client.groupChannel({ name: 'Team Chat', members: ['u1', 'u2', 'u3'] });
 *   const { group: meta, messages } = await group.watch();
 *
 *   group.on('message.new',      ({ message }) => render(message));
 *   group.on('member.added',     ({ userIds }) => refresh());
 *   group.on('member.removed',   ({ userIds }) => refresh());
 *
 *   await group.addMembers(['u4']);
 *   await group.removeMembers(['u2']);
 */
class RelayGroupChannel {
  constructor(client, opts = {}) {
    this._client         = client;
    this._name           = opts.name || '';
    this._members        = (opts.members || []).map(String);
    this._handlers       = {};
    this._conversationId = null;
    this._watched        = false;
  }

  // ── Event system ─────────────────────────────────────────────────────────

  _emit(event, payload) {
    const handlers = this._handlers[event];
    if (!handlers) return;
    handlers.forEach((fn) => {
      try { fn(payload); }
      catch (err) { console.error(`[Relay] Handler error ("${event}"):`, err); }
    });
  }

  _bindSocketEvents() {
    const socket = this._client._socket;
    const cid    = String(this._conversationId);

    socket.on('message:new', (data) => {
      if (String(data.message?.conversationId) !== cid) return;
      this._emit('message.new', { message: data.message });
      socket.emit('message:ack', { conversationId: cid, messageId: String(data.message._id) });
    });

    socket.on('messages:catchup', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('messages.catchup', { messages: data.messages, hasMore: data.hasMore });
      if (data.messages.length > 0) {
        const last = data.messages[data.messages.length - 1];
        socket.emit('message:ack', { conversationId: cid, messageId: String(last._id) });
      }
    });

    socket.on('message:read', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.read', data);
    });

    socket.on('message:updated', (data) => {
      if (String(data.message?.conversationId) !== cid) return;
      this._emit('message.updated', { message: data.message });
    });

    socket.on('message:deleted', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.deleted', { messageId: data.messageId, conversationId: data.conversationId });
    });

    socket.on('message:reaction', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('message.reaction', data);
    });

    socket.on('typing:update', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit(data.isTyping ? 'typing.start' : 'typing.stop', {
        userId: data.userId,
      });
    });

    socket.on('presence:update',   (data) => this._emit('presence.update',   data));
    socket.on('presence:snapshot', (data) => this._emit('presence.snapshot', data));

    socket.on('group:member:updated', (data) => {
      if (String(data.groupId) !== cid) return;
      if (data.added?.length)   this._emit('member.added',   { userIds: data.added,   members: data.members });
      if (data.removed?.length) this._emit('member.removed', { userIds: data.removed, members: data.members });
    });

    socket.on('mention:received', (data) => {
      if (String(data.conversationId) !== cid) return;
      this._emit('mention.received', data);
    });

    socket.on('error', (data) => this._emit('error', data));
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * on
   * Register a handler for a channel event.
   *
   * Available events:
   *   'message.new'        { message }
   *   'message.updated'    { message }
   *   'message.deleted'    { messageId, conversationId }
   *   'message.reaction'   { conversationId, messageId, emoji, userId, action, reactions }
   *   'message.read'       { conversationId, userId, messageIds, readAt }
   *   'messages.catchup'   { messages: Message[], hasMore: boolean }
   *   'typing.start'       { userId }
   *   'typing.stop'        { userId }
   *   'presence.update'    { userId, online: boolean }
   *   'presence.snapshot'  { presenceMap: { [userId]: boolean } }
   *   'member.added'       { userIds, members }
   *   'member.removed'     { userIds, members }
   *   'mention.received'   { conversationId, messageId, fromUserId } — current user was @mentioned
   *   'connection.changed' { online: boolean } — fires on unexpected drop/reconnect
   *   'error'              { event, code, message } — server-side handler error
   */
  on(event, handler) {
    if (!this._handlers[event]) this._handlers[event] = new Set();
    this._handlers[event].add(handler);
    return this;
  }

  off(event, handler) {
    if (this._handlers[event]) this._handlers[event].delete(handler);
    return this;
  }

  /**
   * watch
   * Creates the group conversation (if not yet created) and activates the channel.
   *   1. POST /v1/groups
   *   2. Join the Socket.io room
   *   3. Return first page of message history
   *
   * @returns {{ group, messages, nextCursor }}
   */
  async watch() {
    if (!this._client._connected) {
      throw new Error('[Relay] Call connectUser() before groupChannel.watch()');
    }

    const myId = String(this._client._user.id);
    const others = this._members.filter((m) => m !== myId);

    if (others.length === 0) {
      throw new Error('[Relay] groupChannel members must include at least one other user');
    }

    const groupRes = await this._client._fetch('/v1/groups', {
      method: 'POST',
      body: JSON.stringify({ name: this._name, memberIds: this._members }),
    });

    this._conversationId = groupRes.group._id;
    this._watched        = true;
    this._client._registerChannel(this);

    this._client._socket.emit('conversation:join', {
      conversationId: this._conversationId,
    });

    this._bindSocketEvents();

    const histRes = await this._client._fetch(
      `/v1/conversations/${this._conversationId}/messages`
    );

    return {
      group:      groupRes.group,
      messages:   histRes.messages,
      nextCursor: histRes.nextCursor,
    };
  }

  /**
   * getHistory
   * Load an older page of messages (infinite scroll / load more).
   */
  async getHistory({ before, limit } = {}) {
    this._assertWatched();
    const params = new URLSearchParams();
    if (before) params.set('before', before);
    if (limit)  params.set('limit', String(limit));
    return this._client._fetch(
      `/v1/conversations/${this._conversationId}/messages?${params}`
    );
  }

  /**
   * sendMessage
   * Send a text message, file attachments, or both.
   * @param {{ text?: string, attachments?: Attachment[], replyTo?: { messageId: string }, mentions?: string[] }}
   *   replyTo: quote-reply to an existing message in this conversation
   *   mentions: array of userId strings for @mentioned participants
   */
  async sendMessage({ text, attachments, replyTo, mentions } = {}) {
    this._assertWatched();
    if (!text?.trim() && !attachments?.length) throw new Error('[Relay] Provide text, attachments, or both.');
    this._client._socket.emit('message:send', {
      conversationId: this._conversationId,
      ...(text?.trim() ? { text: text.trim() } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(mentions?.length ? { mentions } : {}),
    });
  }

  /**
   * uploadFile
   * Upload a file and receive an attachment descriptor ready to pass to sendMessage.
   * @param {File|Blob|Buffer} file
   * @param {{ name?: string, mimeType?: string }} [meta]
   * @returns {{ attachment: { url, key, name, size, mimeType } }}
   */
  async uploadFile(file, meta = {}) {
    this._assertWatched();
    const form = new FormData();
    if (typeof Blob !== 'undefined' && file instanceof Blob) {
      form.append('file', file, meta.name || file.name || 'upload');
    } else {
      const { Blob: NodeBlob } = require('buffer');
      const blob = new NodeBlob([file], { type: meta.mimeType || 'application/octet-stream' });
      form.append('file', blob, meta.name || 'upload');
    }
    const res = await fetch(`${this._client._baseUrl}/v1/upload`, {
      method:  'POST',
      headers: {
        'Authorization':   `Bearer ${this._client._token}`,
        'X-Relay-Api-Key': this._client._apiKey,
      },
      body: form,
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(`[Relay] Upload failed: ${data.error || 'Unknown error'}`);
      err.code = data.code;
      throw err;
    }
    return data;
  }

  /**
   * editMessage
   * Edit a previously sent message (sender only).
   * @param {{ messageId: string, text: string }}
   */
  async editMessage({ messageId, text } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!text?.trim()) throw new Error('[Relay] message text is required');
    return this._client._fetch(`/v1/messages/${messageId}`, {
      method: 'PUT',
      body: JSON.stringify({ text: text.trim() }),
    });
  }

  /**
   * deleteMessage
   * Hard-deletes a message the current user sent (sender only).
   * @param {{ messageId: string }}
   */
  async deleteMessage({ messageId } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    return this._client._fetch(`/v1/messages/${messageId}`, { method: 'DELETE' });
  }

  /**
   * reactToMessage
   * Toggle an emoji reaction on a message. Any conversation participant may react.
   * If the caller already has this emoji on the message it is removed; otherwise added.
   * Triggers a message:reaction socket event with updated grouped counts.
   *
   * @param {{ messageId: string, emoji: string }}
   * @returns {{ message }} — updated message with reactions array
   */
  async reactToMessage({ messageId, emoji } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!emoji?.trim()) throw new Error('[Relay] emoji is required');
    return this._client._fetch(`/v1/messages/${messageId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ emoji: emoji.trim() }),
    });
  }

  /**
   * forwardMessage
   * Copies a message (text + attachments) into another conversation.
   * The new message carries a forwardedFrom field for distinct UI rendering.
   *
   * @param {{ messageId: string, toConversationId: string }}
   * @returns {{ message }} — the newly created forwarded message
   */
  async forwardMessage({ messageId, toConversationId } = {}) {
    this._assertWatched();
    if (!messageId) throw new Error('[Relay] messageId is required');
    if (!toConversationId) throw new Error('[Relay] toConversationId is required');
    return this._client._fetch(`/v1/messages/${messageId}/forward`, {
      method: 'POST',
      body: JSON.stringify({ toConversationId }),
    });
  }

  /** markRead — marks all unread messages as read */
  markRead() {
    this._assertWatched();
    this._client._socket.emit('message:read', {
      conversationId: this._conversationId,
    });
  }

  /** startTyping — call on every keypress */
  startTyping() {
    this._assertWatched();
    this._client._socket.emit('typing:start', {
      conversationId: this._conversationId,
    });
  }

  /** stopTyping — call on blur or after send */
  stopTyping() {
    this._assertWatched();
    this._client._socket.emit('typing:stop', {
      conversationId: this._conversationId,
    });
  }

  /** leave — call when navigating away */
  leave() {
    if (!this._conversationId) return;
    this._client._socket.emit('conversation:leave', {
      conversationId: this._conversationId,
    });
    this._watched = false;
    this._client._unregisterChannel(this);
  }

  /**
   * addMembers
   * Add one or more users to the group.
   * @param {string[]} memberIds
   */
  async addMembers(memberIds) {
    this._assertWatched();
    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      throw new Error('[Relay] memberIds must be a non-empty array');
    }
    return this._client._fetch(`/v1/groups/${this._conversationId}/members`, {
      method: 'PATCH',
      body: JSON.stringify({ add: memberIds }),
    });
  }

  /**
   * removeMembers
   * Remove one or more users from the group.
   * Any member can remove themselves; only the creator can remove others.
   * @param {string[]} memberIds
   */
  async removeMembers(memberIds) {
    this._assertWatched();
    if (!Array.isArray(memberIds) || memberIds.length === 0) {
      throw new Error('[Relay] memberIds must be a non-empty array');
    }
    return this._client._fetch(`/v1/groups/${this._conversationId}/members`, {
      method: 'PATCH',
      body: JSON.stringify({ remove: memberIds }),
    });
  }

  _assertWatched() {
    if (!this._watched) throw new Error('[Relay] Call groupChannel.watch() first.');
  }
}

// ─── RelayClient ──────────────────────────────────────────────────────────────

class RelayClient {
  /**
   * @param {string} baseUrl  URL of the Relay service
   * @param {string} apiKey   Your tenant's public API key
   */
  constructor(baseUrl, apiKey) {
    if (!baseUrl) throw new Error('[Relay] baseUrl is required.');
    if (!apiKey)  throw new Error('[Relay] apiKey is required.');

    this._baseUrl        = baseUrl.replace(/\/$/, '');
    this._apiKey         = apiKey;
    this._token          = null;
    this._user           = null;
    this._socket         = null;
    this._connected      = false;
    this._tokenProvider  = null;
    this._activeChannels = new Set();
    this._handlers       = {};
  }

  // ── Singleton ─────────────────────────────────────────────────────────────

  static _instance = null;

  /**
   * getInstance
   * Returns the singleton RelayClient for this process.
   *
   * @param {string} baseUrl  Relay service URL
   * @param {string} apiKey   Your tenant's public API key (from tenant provisioning)
   */
  static getInstance(baseUrl, apiKey) {
    if (!RelayClient._instance) {
      RelayClient._instance = new RelayClient(baseUrl, apiKey);
    }
    return RelayClient._instance;
  }

  // ── Connection ────────────────────────────────────────────────────────────

  /**
   * connectUser
   * Opens a connection to Relay for the current user.
   * Call once after your app's own login.
   *
   * @param {object} user   { id: string, name: string }
   * @param {string|Function} tokenOrProvider
   *   string   → a JWT signed by your backend using your tenant's apiSecret
   *   Function → async () => string   (called automatically on token refresh)
   *
   * Example — static token:
   *   await client.connectUser({ id: '123', name: 'Alice' }, token);
   *
   * Example — auto-refresh:
   *   await client.connectUser({ id: '123', name: 'Alice' }, async () => {
   *     const { token } = await fetch('/relay-token').then(r => r.json());
   *     return token;
   *   });
   */
  async connectUser(user, tokenOrProvider) {
    if (this._connected) return;

    this._user = user;

    if (typeof tokenOrProvider === 'function') {
      this._tokenProvider = tokenOrProvider;
      this._token = await tokenOrProvider();
    } else {
      this._token = tokenOrProvider;
    }

    const ioLib = getIO();
    const connect = typeof ioLib === 'function' ? ioLib : (ioLib.io || ioLib);

    this._socket = connect(this._baseUrl, {
      auth:              { token: this._token, apiKey: this._apiKey },
      transports:        ['websocket'],
      reconnection:      true,
      reconnectionDelay: 1000,
      reconnectionAttempts: 10,
    });

    await new Promise((resolve, reject) => {
      this._socket.once('connect',       resolve);
      this._socket.once('connect_error', reject);
    });

    this._connected = true;

    // Refresh token on reconnect if a provider was given
    if (this._tokenProvider) {
      this._socket.on('reconnect_attempt', async () => {
        try {
          this._token = await this._tokenProvider();
          this._socket.auth.token = this._token;
        } catch (err) {
          console.error('[Relay] Token refresh failed:', err);
        }
      });
    }

    // Route user-scoped events to client-level handlers
    this._socket.on('unread:update',         (data) => this._emit('unread.update',          data));
    this._socket.on('mention:received',      (data) => this._emit('mention.received',       data));
    this._socket.on('user:presence:changed', (data) => this._emit('user.presence.changed',  data));
    this._socket.on('user:status:changed',   (data) => this._emit('user.status.changed',    data));

    // Notify channels when the connection drops unexpectedly
    this._socket.on('disconnect', (reason) => {
      if (reason === 'io client disconnect') return;
      this._activeChannels.forEach(ch => ch._emit('connection.changed', { online: false }));
    });

    // On reconnect: re-join all watched rooms and notify channels
    this._socket.on('reconnect', () => {
      this._activeChannels.forEach(ch => {
        if (ch._conversationId) {
          this._socket.emit('conversation:join', { conversationId: ch._conversationId });
        }
        ch._emit('connection.changed', { online: true });
      });
    });
  }

  /**
   * disconnectUser
   * Closes the connection and resets state.
   * Call on logout.
   */
  async disconnectUser() {
    if (this._socket) {
      this._socket.disconnect();
      this._socket = null;
    }
    this._token          = null;
    this._user           = null;
    this._connected      = false;
    this._activeChannels.clear();
    RelayClient._instance = null;
  }

  /**
   * on / off — client-level event listener for user-scoped events.
   *
   * Available events:
   *   'unread.update'          { conversationId, count } — fired when unread count changes
   *   'mention.received'       { conversationId, messageId, fromUserId } — current user was @mentioned
   *   'user.presence.changed'  { userId, online: boolean } — any conversation partner comes online/offline
   *   'user.status.changed'    { userId, status: 'online'|'busy'|'away' } — partner changed their manual status
   */
  on(event, handler) {
    if (!this._handlers[event]) this._handlers[event] = new Set();
    this._handlers[event].add(handler);
    return this;
  }

  off(event, handler) {
    if (this._handlers[event]) this._handlers[event].delete(handler);
    return this;
  }

  _emit(event, payload) {
    const handlers = this._handlers[event];
    if (!handlers) return;
    handlers.forEach((fn) => {
      try { fn(payload); }
      catch (err) { console.error(`[Relay] Client handler error ("${event}"):`, err); }
    });
  }

  /**
   * getUnreadCounts
   * Returns per-conversation unread message counts and mention counts for the current user.
   *
   * @returns {{ unread: { [conversationId]: number }, total: number, mentions: { [conversationId]: number }, totalMentions: number }}
   */
  async getUnreadCounts() {
    return this._fetch('/v1/conversations/unread');
  }

  _registerChannel(channel) {
    this._activeChannels.add(channel);
  }

  _unregisterChannel(channel) {
    this._activeChannels.delete(channel);
  }

  // ── Channel factory ───────────────────────────────────────────────────────

  /**
   * channel
   * Creates a channel handle. Call channel.watch() to activate it.
   *
   * @param {{ members: string[] }} opts  Array of exactly two user IDs
   * @returns {RelayChannel}
   */
  channel(opts = {}) {
    return new RelayChannel(this, opts);
  }

  /**
   * getConversations
   * Returns conversations for the current user, sorted by most recently active.
   *
   * @param {{ limit?: number, before?: string }} [opts]
   *   limit  — conversations per page (default 20, max 50)
   *   before — nextCursor value from a previous call to load the next page
   * @returns {{ conversations: Conversation[], nextCursor: string | null }}
   */
  async getConversations({ limit, before } = {}) {
    const params = new URLSearchParams();
    if (limit)  params.set('limit', String(limit));
    if (before) params.set('before', before);
    const qs = params.toString();
    return this._fetch(`/v1/conversations${qs ? `?${qs}` : ''}`);
  }

  /**
   * setStatus
   * Set the current user's manual status. Persists across reconnects.
   * Broadcasts 'user.status.changed' to all conversation partners.
   *
   * @param {'online'|'busy'|'away'} status
   * @returns {{ status: string }}
   */
  async setStatus(status) {
    return this._fetch('/v1/users/me/status', {
      method: 'PUT',
      body:   JSON.stringify({ status }),
    });
  }

  /**
   * getUserPresence
   * Returns the online/offline state for a list of user IDs.
   * Equivalent to Stream Chat's queryUsers() with { presence: true }.
   *
   * Use this to populate online indicators in your chat list on load,
   * then keep them live by listening to 'user.presence.changed' events.
   *
   * @param {string[]} userIds — up to 100 user IDs
   * @returns {{ presenceMap: { [userId]: boolean } }}
   */
  async getUserPresence(userIds) {
    const qs = userIds.join(',');
    return this._fetch(`/v1/users/presence?userIds=${encodeURIComponent(qs)}`);
  }

  /**
   * groupChannel
   * Creates a group channel handle. Call groupChannel.watch() to activate it.
   *
   * @param {{ name: string, members: string[] }} opts
   *   name    — display name for the group
   *   members — user IDs to include (current user added automatically)
   * @returns {RelayGroupChannel}
   */
  groupChannel(opts = {}) {
    return new RelayGroupChannel(this, opts);
  }

  // ── Internal HTTP helper ──────────────────────────────────────────────────

  async _fetch(path, opts = {}) {
    const res = await fetch(`${this._baseUrl}${path}`, {
      ...opts,
      headers: {
        'Content-Type':    'application/json',
        'Authorization':   `Bearer ${this._token}`,
        'X-Relay-Api-Key': this._apiKey,        // identifies the tenant
        ...(opts.headers || {}),
      },
    });

    const data = await res.json();

    if (!res.ok) {
      const err = new Error(
        `[Relay] ${opts.method || 'GET'} ${path} → ${res.status}: ${data.error || 'Unknown error'}`
      );
      err.code    = data.code;
      err.details = data.details;
      throw err;
    }

    return data;
  }
}

// ─── Exports ──────────────────────────────────────────────────────────────────
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RelayClient, RelayChannel, RelayGroupChannel };
}
if (typeof window !== 'undefined') {
  window.RelayClient        = RelayClient;
  window.RelayChannel       = RelayChannel;
  window.RelayGroupChannel  = RelayGroupChannel;
}
