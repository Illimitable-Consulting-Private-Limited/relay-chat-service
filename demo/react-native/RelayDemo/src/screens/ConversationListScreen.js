import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  AppState, RefreshControl, Alert,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { getClient, disconnectUser } from '../relay';
import { userDisplayName } from '../config';

export default function ConversationListScreen({ navigation, currentUser, onLogout }) {
  const [conversations, setConversations] = useState([]);
  const [unread,        setUnread]        = useState({});
  const [refreshing,    setRefreshing]    = useState(false);
  const appStateRef = useRef(AppState.currentState);
  const client      = getClient();
  const myId        = String(client._user.id);

  const load = useCallback(async () => {
    try {
      const [convRes, unreadRes] = await Promise.all([
        client.getConversations(),
        client.getUnreadCounts(),
      ]);
      setConversations(convRes.conversations);
      setUnread(unreadRes.unread);
    } catch {
      Alert.alert('Error', 'Failed to load conversations.');
    }
  }, [client]);

  // Reload whenever this screen is focused (e.g. after creating a new conversation)
  useFocusEffect(useCallback(() => { load(); }, [load]));

  useEffect(() => {
    const handler = ({ conversationId, count }) =>
      setUnread((prev) => ({ ...prev, [conversationId]: count }));

    client.on('unread.update', handler);

    const sub = AppState.addEventListener('change', (next) => {
      if (appStateRef.current.match(/inactive|background/) && next === 'active') load();
      appStateRef.current = next;
    });

    return () => {
      client.off('unread.update', handler);
      sub.remove();
    };
  }, [client, load]);

  useEffect(() => {
    navigation.setOptions({
      title: `Relay — ${currentUser.name}`,
      headerRight: () => (
        <TouchableOpacity onPress={handleLogout}>
          <Text style={styles.signOut}>Sign out</Text>
        </TouchableOpacity>
      ),
    });
  }, [navigation, currentUser]);

  async function handleLogout() {
    await disconnectUser();
    onLogout();
  }

  function getTitle(conv) {
    if (conv.type === 'group') return conv.name;
    const otherId = conv.participants.find((p) => p !== myId);
    return userDisplayName(otherId);
  }

  function openConversation(conv) {
    if (conv.type === 'group') {
      navigation.navigate('Chat', {
        conversationId: conv._id,
        title:          conv.name,
        isGroup:        true,
      });
    } else {
      const otherId = conv.participants.find((p) => p !== myId);
      navigation.navigate('Chat', {
        members: [myId, otherId],
        title:   userDisplayName(otherId),
      });
    }
  }

  function renderItem({ item }) {
    const count    = unread[item._id] || 0;
    const title    = getTitle(item);
    const subtitle = item.lastMessage?.text || 'No messages yet';

    return (
      <TouchableOpacity style={styles.item} onPress={() => openConversation(item)} activeOpacity={0.7}>
        <View style={[styles.avatar, item.type === 'group' && styles.groupAvatar]}>
          <Text style={styles.avatarText}>{title[0].toUpperCase()}</Text>
        </View>
        <View style={styles.itemBody}>
          <Text style={styles.itemTitle} numberOfLines={1}>{title}</Text>
          <Text style={styles.itemSub}   numberOfLines={1}>{subtitle}</Text>
        </View>
        {count > 0 && (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{count > 99 ? '99+' : String(count)}</Text>
          </View>
        )}
      </TouchableOpacity>
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={conversations}
        keyExtractor={(c) => c._id}
        renderItem={renderItem}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyText}>No conversations yet</Text>
            <Text style={styles.emptyHint}>Tap + DM or + Group to start one</Text>
          </View>
        }
        contentContainerStyle={conversations.length === 0 && styles.emptyContainer}
      />

      <View style={styles.fabs}>
        <TouchableOpacity style={[styles.fab, styles.fabSecondary]} onPress={() => navigation.navigate('NewGroup')}>
          <Text style={styles.fabText}>+ Group</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.fab, styles.fabPrimary]} onPress={() => navigation.navigate('NewDM')}>
          <Text style={styles.fabText}>+ DM</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container:      { flex: 1, backgroundColor: '#fff' },
  signOut:        { color: '#6366f1', fontSize: 15 },
  item:           { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  avatar:         { width: 46, height: 46, borderRadius: 23, backgroundColor: '#6366f1', alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  groupAvatar:    { backgroundColor: '#0ea5e9' },
  avatarText:     { color: '#fff', fontSize: 18, fontWeight: '700' },
  itemBody:       { flex: 1 },
  itemTitle:      { fontSize: 16, fontWeight: '600', color: '#1e293b' },
  itemSub:        { fontSize: 14, color: '#64748b', marginTop: 2 },
  badge:          { backgroundColor: '#6366f1', borderRadius: 10, minWidth: 20, height: 20, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  badgeText:      { color: '#fff', fontSize: 11, fontWeight: '700' },
  fabs:           { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, padding: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  fab:            { borderRadius: 22, paddingHorizontal: 20, paddingVertical: 10 },
  fabPrimary:     { backgroundColor: '#6366f1' },
  fabSecondary:   { backgroundColor: '#0ea5e9' },
  fabText:        { color: '#fff', fontSize: 15, fontWeight: '600' },
  empty:          { alignItems: 'center', paddingTop: 24 },
  emptyText:      { fontSize: 17, color: '#64748b', fontWeight: '600' },
  emptyHint:      { fontSize: 14, color: '#94a3b8', marginTop: 6 },
  emptyContainer: { flex: 1, justifyContent: 'center' },
});
