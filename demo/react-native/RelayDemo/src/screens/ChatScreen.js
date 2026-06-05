import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  StyleSheet, Alert, Modal, KeyboardAvoidingView,
  Platform, ActivityIndicator, AppState,
} from 'react-native';
import * as ImagePicker   from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { getClient, openExistingConversation, setActiveChannel } from '../relay';
import { RELAY_URL, RELAY_API_KEY, userDisplayName } from '../config';
import MessageBubble   from '../components/MessageBubble';
import TypingIndicator from '../components/TypingIndicator';
import ReactionBar     from '../components/ReactionBar';

const TYPING_STOP_MS = 3000;

export default function ChatScreen({ route, navigation }) {
  const {
    // Existing conversation opened from the list
    conversationId: existingId,
    isGroup  = false,
    // New DM
    members,
    // New group (from NewGroupScreen)
    isNewGroup,
    groupName,
    memberIds,
    // Header
    title,
  } = route.params;

  const client      = getClient();
  const myId        = String(client._user.id);
  const channelRef  = useRef(null);
  const typingTimer = useRef(null);
  const appStateRef = useRef(AppState.currentState);

  // ── Core state ──────────────────────────────────────────────────────────────
  const [ready,        setReady]        = useState(false);
  const [messages,     setMessages]     = useState([]);   // newest first (inverted list)
  const [nextCursor,   setNextCursor]   = useState(null);
  const [loadingMore,  setLoadingMore]  = useState(false);
  const [typingUsers,  setTypingUsers]  = useState(new Set());
  const [presenceMap,  setPresenceMap]  = useState({});
  const [offline,      setOffline]      = useState(false);
  const [groupMembers, setGroupMembers] = useState([]);

  // ── Input state ─────────────────────────────────────────────────────────────
  const [inputText,  setInputText]  = useState('');
  const [replyTo,    setReplyTo]    = useState(null);   // message being replied to
  const [editingMsg, setEditingMsg] = useState(null);   // message being edited

  // ── Action sheet ────────────────────────────────────────────────────────────
  const [actionTarget,   setActionTarget]   = useState(null);
  const [showReactBar,   setShowReactBar]   = useState(false);

  // ── Forward modal ───────────────────────────────────────────────────────────
  const [forwardMsg,   setForwardMsg]   = useState(null);
  const [forwardConvs, setForwardConvs] = useState([]);
  const [forwardOpen,  setForwardOpen]  = useState(false);

  // ── @mention autocomplete (groups) ─────────────────────────────────────────
  const [mentionQuery, setMentionQuery] = useState(null);

  // ── Setup: open / create conversation ──────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    async function setup() {
      try {
        let ch;

        if (existingId) {
          // Re-open an existing conversation without POST-ing to create it again.
          ch = openExistingConversation(existingId, isGroup);
          const hist = await client._fetch(`/v1/conversations/${existingId}/messages`);
          if (!cancelled) {
            setMessages(hist.messages.slice().reverse());
            setNextCursor(hist.nextCursor ?? null);
          }
          if (isGroup) {
            const g = await client._fetch(`/v1/groups/${existingId}`);
            if (!cancelled) setGroupMembers(g.group.participants);
          }
        } else if (isNewGroup) {
          ch = client.groupChannel({ name: groupName, members: memberIds });
          const { group, messages: msgs, nextCursor: nc } = await ch.watch();
          if (!cancelled) {
            setMessages(msgs.slice().reverse());
            setNextCursor(nc ?? null);
            setGroupMembers(group.participants);
          }
        } else {
          // DM — findOrCreate is idempotent, safe to call on every open.
          ch = client.channel({ members });
          const { messages: msgs, nextCursor: nc } = await ch.watch();
          if (!cancelled) {
            setMessages(msgs.slice().reverse());
            setNextCursor(nc ?? null);
          }
        }

        if (!cancelled) {
          channelRef.current = ch;
          setActiveChannel(ch);
          bindEvents(ch);
          ch.markRead();
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) Alert.alert('Error', err.message || 'Failed to open conversation.');
      }
    }

    setup();

    return () => {
      cancelled = true;
      clearTimeout(typingTimer.current);
      channelRef.current?.stopTyping?.();
      channelRef.current?.leave();
    };
  }, []);

  // ── Header ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    const showGroup = isGroup || isNewGroup;
    navigation.setOptions({
      headerTitle: () =>
        showGroup ? (
          <TouchableOpacity
            onPress={() =>
              channelRef.current &&
              navigation.navigate('GroupInfo', {
                conversationId: channelRef.current._conversationId,
              })
            }
          >
            <Text style={styles.headerTitle}>{title} ›</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.headerDm}>
            <Text style={styles.headerTitle}>{title}</Text>
            <Text style={[styles.headerPresence, presenceMap[members?.find((m) => m !== myId)] && styles.headerPresenceOnline]}>
              {presenceMap[members?.find((m) => m !== myId)] ? 'Online' : 'Offline'}
            </Text>
          </View>
        ),
    });
  }, [navigation, presenceMap, title]);

  // ── AppState: re-join room on foreground ────────────────────────────────────
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (appStateRef.current.match(/inactive|background/) && next === 'active') {
        const cid = channelRef.current?._conversationId;
        if (cid) client._socket.emit('conversation:join', { conversationId: cid });
      }
      appStateRef.current = next;
    });
    return () => sub.remove();
  }, []);

  // ── Event binding ───────────────────────────────────────────────────────────
  function bindEvents(ch) {
    ch.on('message.new', ({ message }) => {
      setMessages((prev) => {
        if (prev.some((m) => m._id === message._id)) return prev;
        return [message, ...prev];
      });
      ch.markRead();
    });

    ch.on('messages.catchup', ({ messages: msgs }) => {
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m._id));
        const fresh = msgs.filter((m) => !seen.has(m._id));
        return [...prev, ...fresh.reverse()];
      });
    });

    ch.on('message.updated', ({ message }) =>
      setMessages((prev) => prev.map((m) => (m._id === message._id ? message : m)))
    );

    ch.on('message.deleted', ({ messageId }) =>
      setMessages((prev) =>
        prev.map((m) => (m._id === messageId ? { ...m, deleted: true } : m))
      )
    );

    ch.on('message.reaction', ({ messageId, reactions }) =>
      setMessages((prev) =>
        prev.map((m) => (m._id === messageId ? { ...m, reactions } : m))
      )
    );

    ch.on('message.read', () =>
      // Mark all our sent messages as read (optimistic)
      setMessages((prev) =>
        prev.map((m) =>
          m.senderId === myId
            ? { ...m, readBy: [{ userId: myId }, { userId: 'other' }] }
            : m
        )
      )
    );

    ch.on('typing.start', ({ userId }) => {
      if (userId === myId) return;
      setTypingUsers((prev) => new Set([...prev, userId]));
    });

    ch.on('typing.stop', ({ userId }) =>
      setTypingUsers((prev) => { const n = new Set(prev); n.delete(userId); return n; })
    );

    ch.on('presence.snapshot', ({ presenceMap: map }) => setPresenceMap(map));
    ch.on('presence.update',   ({ userId, online })   => setPresenceMap((p) => ({ ...p, [userId]: online })));

    ch.on('member.added',   ({ members: m }) => setGroupMembers(m));
    ch.on('member.removed', ({ members: m }) => setGroupMembers(m));

    ch.on('connection.changed', ({ online }) => setOffline(!online));
  }

  // ── Typing ──────────────────────────────────────────────────────────────────
  function onChangeText(text) {
    setInputText(text);

    // @mention detection: trigger autocomplete when user types @
    const match = text.match(/@(\w*)$/);
    setMentionQuery(match ? match[1].toLowerCase() : null);

    if (!channelRef.current) return;
    channelRef.current.startTyping();
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => channelRef.current?.stopTyping(), TYPING_STOP_MS);
  }

  // ── Send / edit ─────────────────────────────────────────────────────────────
  async function send() {
    const text = inputText.trim();
    if (!text || !channelRef.current) return;

    setInputText('');
    setMentionQuery(null);
    clearTimeout(typingTimer.current);
    channelRef.current.stopTyping();

    const wasEditing = editingMsg;
    const wasReply   = replyTo;
    setEditingMsg(null);
    setReplyTo(null);

    try {
      if (wasEditing) {
        await channelRef.current.editMessage({ messageId: wasEditing._id, text });
      } else {
        const mentions = extractMentions(text);
        await channelRef.current.sendMessage({
          text,
          ...(wasReply  ? { replyTo:  { messageId: wasReply._id } } : {}),
          ...(mentions.length ? { mentions } : {}),
        });
      }
    } catch (err) {
      Alert.alert('Send failed', err.message);
    }
  }

  function extractMentions(text) {
    return [...new Set((text.match(/@(u-\w+)/g) ?? []).map((m) => m.slice(1)))];
  }

  // ── File upload ─────────────────────────────────────────────────────────────
  async function uploadToRelay(uri, mimeType, fileName) {
    const form = new FormData();
    // React Native's fetch accepts { uri, name, type } as a file entry
    form.append('file', { uri, name: fileName || 'upload', type: mimeType || 'application/octet-stream' });
    const res = await fetch(`${RELAY_URL}/v1/upload`, {
      method:  'POST',
      headers: {
        Authorization:     `Bearer ${client._token}`,
        'X-Relay-Api-Key': RELAY_API_KEY,
      },
      body: form,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data.attachment;
  }

  async function pickImage() {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      return Alert.alert('Permission needed', 'Allow media library access to send photos.');
    }
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.85 });
    if (result.canceled) return;
    const asset = result.assets[0];
    try {
      const att = await uploadToRelay(asset.uri, asset.mimeType ?? 'image/jpeg', asset.fileName ?? 'photo.jpg');
      await channelRef.current.sendMessage({ attachments: [att] });
    } catch (err) {
      Alert.alert('Upload failed', err.message);
    }
  }

  async function pickDocument() {
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    try {
      const att = await uploadToRelay(asset.uri, asset.mimeType, asset.name);
      await channelRef.current.sendMessage({ attachments: [att] });
    } catch (err) {
      Alert.alert('Upload failed', err.message);
    }
  }

  function showAttachPicker() {
    Alert.alert('Attach file', undefined, [
      { text: 'Photo',    onPress: pickImage    },
      { text: 'Document', onPress: pickDocument },
      { text: 'Cancel',   style: 'cancel'       },
    ]);
  }

  // ── Load more (pagination) ──────────────────────────────────────────────────
  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || !channelRef.current) return;
    setLoadingMore(true);
    try {
      const { messages: older, nextCursor: nc } = await channelRef.current.getHistory({ before: nextCursor });
      setMessages((prev) => [...prev, ...older.slice().reverse()]);
      setNextCursor(nc ?? null);
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore]);

  // ── Action sheet ────────────────────────────────────────────────────────────
  function closeActionSheet() {
    setActionTarget(null);
    setShowReactBar(false);
  }

  async function handleAction(action) {
    const msg = actionTarget;

    if (action === 'react') {
      setShowReactBar(true);
      return;
    }

    closeActionSheet();

    switch (action) {
      case 'reply':
        setReplyTo(msg);
        setEditingMsg(null);
        break;

      case 'edit':
        setEditingMsg(msg);
        setReplyTo(null);
        setInputText(msg.text ?? '');
        break;

      case 'delete':
        Alert.alert('Delete message', 'This cannot be undone.', [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete', style: 'destructive',
            onPress: async () => {
              try { await channelRef.current.deleteMessage({ messageId: msg._id }); }
              catch (err) { Alert.alert('Error', err.message); }
            },
          },
        ]);
        break;

      case 'forward':
        setForwardMsg(msg);
        try {
          const { conversations } = await client.getConversations();
          setForwardConvs(conversations.filter((c) => c._id !== channelRef.current._conversationId));
          setForwardOpen(true);
        } catch {
          Alert.alert('Error', 'Could not load conversations.');
        }
        break;
    }
  }

  async function onReact(emoji) {
    const msg = actionTarget;
    closeActionSheet();
    try {
      await channelRef.current.reactToMessage({ messageId: msg._id, emoji });
    } catch (err) {
      Alert.alert('Error', err.message);
    }
  }

  async function doForward(toConversationId) {
    setForwardOpen(false);
    try {
      await channelRef.current.forwardMessage({ messageId: forwardMsg._id, toConversationId });
      Alert.alert('Forwarded', 'Message forwarded.');
    } catch (err) {
      Alert.alert('Error', err.message);
    }
  }

  // ── @mention autocomplete ───────────────────────────────────────────────────
  const mentionSuggestions = mentionQuery !== null
    ? groupMembers
        .filter((id) => id !== myId && userDisplayName(id).toLowerCase().startsWith(mentionQuery))
        .slice(0, 5)
    : [];

  function insertMention(userId) {
    setInputText((t) => t.replace(/@\w*$/, `@${userId} `));
    setMentionQuery(null);
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  if (!ready) {
    return <View style={styles.loading}><ActivityIndicator size="large" color="#6366f1" /></View>;
  }

  const actionIsMine = actionTarget ? String(actionTarget.senderId) === myId : false;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={88}
    >
      {/* Offline banner */}
      {offline && (
        <View style={styles.offlineBanner}>
          <Text style={styles.offlineText}>No connection — reconnecting…</Text>
        </View>
      )}

      {/* Message list */}
      <FlatList
        data={messages}
        keyExtractor={(m) => m._id}
        renderItem={({ item }) => (
          <MessageBubble
            message={item}
            myId={myId}
            isGroup={isGroup || isNewGroup}
            onLongPress={setActionTarget}
          />
        )}
        inverted
        contentContainerStyle={styles.messageList}
        onEndReached={loadMore}
        onEndReachedThreshold={0.3}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ margin: 12 }} /> : null}
      />

      {/* Typing indicator */}
      <TypingIndicator typingUsers={typingUsers} userDisplayName={userDisplayName} />

      {/* @mention autocomplete */}
      {mentionSuggestions.length > 0 && (
        <View style={styles.mentionList}>
          {mentionSuggestions.map((userId) => (
            <TouchableOpacity key={userId} style={styles.mentionItem} onPress={() => insertMention(userId)}>
              <Text style={styles.mentionText}>@{userDisplayName(userId)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {/* Reply / edit preview */}
      {(replyTo || editingMsg) && (
        <View style={[styles.previewBar, editingMsg && styles.previewBarEdit]}>
          <View style={[styles.previewAccent, editingMsg && styles.previewAccentEdit]} />
          <View style={styles.previewBody}>
            <Text style={[styles.previewLabel, editingMsg && styles.previewLabelEdit]}>
              {editingMsg ? 'Editing message' : `Replying to ${userDisplayName((replyTo).senderId)}`}
            </Text>
            <Text style={styles.previewText} numberOfLines={1}>
              {(editingMsg ?? replyTo).text || '📎 Attachment'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.previewClose}
            onPress={() => { setReplyTo(null); setEditingMsg(null); setInputText(''); }}
          >
            <Text style={styles.previewCloseText}>✕</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Input bar */}
      <View style={styles.inputBar}>
        <TouchableOpacity style={styles.attachBtn} onPress={showAttachPicker}>
          <Text style={styles.attachBtnText}>+</Text>
        </TouchableOpacity>
        <TextInput
          style={styles.input}
          value={inputText}
          onChangeText={onChangeText}
          placeholder={editingMsg ? 'Edit message…' : 'Message…'}
          placeholderTextColor="#94a3b8"
          multiline
          maxLength={4000}
        />
        <TouchableOpacity
          style={[styles.sendBtn, !inputText.trim() && styles.sendBtnDisabled]}
          onPress={send}
          disabled={!inputText.trim()}
        >
          <Text style={styles.sendBtnText}>{editingMsg ? '✓' : '↑'}</Text>
        </TouchableOpacity>
      </View>

      {/* Action sheet */}
      <Modal
        visible={actionTarget !== null}
        transparent
        animationType="slide"
        onRequestClose={closeActionSheet}
      >
        <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={closeActionSheet}>
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            {showReactBar ? (
              <ReactionBar onSelect={onReact} />
            ) : (
              <>
                <TouchableOpacity style={styles.sheetItem} onPress={() => handleAction('react')}>
                  <Text style={styles.sheetItemText}>😊  React</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.sheetItem} onPress={() => handleAction('reply')}>
                  <Text style={styles.sheetItemText}>↩  Reply</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.sheetItem} onPress={() => handleAction('forward')}>
                  <Text style={styles.sheetItemText}>↗  Forward</Text>
                </TouchableOpacity>
                {actionIsMine && (
                  <TouchableOpacity style={styles.sheetItem} onPress={() => handleAction('edit')}>
                    <Text style={styles.sheetItemText}>✏️  Edit</Text>
                  </TouchableOpacity>
                )}
                {actionIsMine && (
                  <TouchableOpacity style={styles.sheetItem} onPress={() => handleAction('delete')}>
                    <Text style={[styles.sheetItemText, styles.destructiveText]}>🗑  Delete</Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Forward picker */}
      <Modal
        visible={forwardOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setForwardOpen(false)}
      >
        <View style={styles.overlay}>
          <View style={styles.forwardSheet}>
            <Text style={styles.forwardTitle}>Forward to…</Text>
            <FlatList
              data={forwardConvs}
              keyExtractor={(c) => c._id}
              renderItem={({ item }) => {
                const convTitle = item.type === 'group'
                  ? item.name
                  : userDisplayName(item.participants.find((p) => p !== myId));
                return (
                  <TouchableOpacity style={styles.sheetItem} onPress={() => doForward(item._id)}>
                    <Text style={styles.sheetItemText}>{convTitle}</Text>
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                <Text style={styles.forwardEmpty}>No other conversations to forward to.</Text>
              }
            />
            <TouchableOpacity style={styles.forwardCancel} onPress={() => setForwardOpen(false)}>
              <Text style={styles.forwardCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container:        { flex: 1, backgroundColor: '#f8fafc' },
  loading:          { flex: 1, alignItems: 'center', justifyContent: 'center' },
  offlineBanner:    { backgroundColor: '#fef2f2', paddingVertical: 6, alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#fecaca' },
  offlineText:      { color: '#dc2626', fontSize: 13, fontWeight: '500' },
  messageList:      { paddingVertical: 8 },
  mentionList:      { backgroundColor: '#fff', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  mentionItem:      { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#f1f5f9' },
  mentionText:      { fontSize: 15, color: '#6366f1', fontWeight: '500' },
  previewBar:       { flexDirection: 'row', alignItems: 'center', backgroundColor: '#f1f5f9', paddingVertical: 8, paddingRight: 8 },
  previewBarEdit:   { backgroundColor: '#fffbeb' },
  previewAccent:    { width: 3, alignSelf: 'stretch', backgroundColor: '#6366f1', marginRight: 10, borderRadius: 2 },
  previewAccentEdit:{ backgroundColor: '#f59e0b' },
  previewBody:      { flex: 1 },
  previewLabel:     { fontSize: 12, fontWeight: '600', color: '#6366f1', marginBottom: 2 },
  previewLabelEdit: { color: '#f59e0b' },
  previewText:      { fontSize: 13, color: '#64748b' },
  previewClose:     { padding: 8 },
  previewCloseText: { color: '#94a3b8', fontSize: 18 },
  inputBar:         { flexDirection: 'row', alignItems: 'flex-end', padding: 10, gap: 8, backgroundColor: '#fff', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  attachBtn:        { width: 36, height: 36, borderRadius: 18, backgroundColor: '#e2e8f0', alignItems: 'center', justifyContent: 'center', marginBottom: 1 },
  attachBtnText:    { fontSize: 22, color: '#64748b', lineHeight: 28, marginTop: -2 },
  input:            { flex: 1, maxHeight: 120, fontSize: 16, color: '#1e293b', paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#f1f5f9', borderRadius: 20, lineHeight: 22 },
  sendBtn:          { width: 36, height: 36, borderRadius: 18, backgroundColor: '#6366f1', alignItems: 'center', justifyContent: 'center', marginBottom: 1 },
  sendBtnDisabled:  { backgroundColor: '#cbd5e1' },
  sendBtnText:      { color: '#fff', fontSize: 18, fontWeight: '800', lineHeight: 22 },
  overlay:          { flex: 1, backgroundColor: 'rgba(0,0,0,0.42)', justifyContent: 'flex-end' },
  sheet:            { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: 36, paddingTop: 10, alignItems: 'center' },
  sheetHandle:      { width: 36, height: 4, backgroundColor: '#e2e8f0', borderRadius: 2, marginBottom: 10 },
  sheetItem:        { width: '100%', paddingHorizontal: 24, paddingVertical: 15, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#f1f5f9' },
  sheetItemText:    { fontSize: 17, color: '#1e293b' },
  destructiveText:  { color: '#ef4444' },
  forwardSheet:     { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '60%', paddingBottom: 32 },
  forwardTitle:     { fontSize: 17, fontWeight: '700', textAlign: 'center', paddingVertical: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  forwardEmpty:     { padding: 24, textAlign: 'center', color: '#94a3b8', fontSize: 15 },
  forwardCancel:    { paddingVertical: 16, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  forwardCancelText:{ color: '#ef4444', fontSize: 16 },
  headerTitle:      { fontSize: 16, fontWeight: '700', color: '#1e293b' },
  headerDm:         { alignItems: 'center' },
  headerPresence:   { fontSize: 12, color: '#94a3b8' },
  headerPresenceOnline: { color: '#10b981' },
});
