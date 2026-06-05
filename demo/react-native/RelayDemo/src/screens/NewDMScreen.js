import React, { useState, useEffect } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert,
} from 'react-native';
import { getClient } from '../relay';
import { DEMO_USERS, userDisplayName } from '../config';

export default function NewDMScreen({ navigation }) {
  const client = getClient();
  const myId   = String(client._user.id);
  const others = DEMO_USERS.filter((u) => u.id !== myId);

  const [blockedIds, setBlockedIds] = useState([]);

  useEffect(() => {
    client._fetch('/v1/blocks')
      .then(({ blocks }) => setBlockedIds(blocks.map((b) => b.userId)))
      .catch(() => {});
  }, []);

  function startChat(user) {
    navigation.replace('Chat', {
      members: [myId, user.id],
      title:   user.name,
    });
  }

  async function toggleBlock(user) {
    const isBlocked = blockedIds.includes(user.id);
    try {
      if (isBlocked) {
        await client._fetch(`/v1/blocks/${user.id}`, { method: 'DELETE' });
        setBlockedIds((prev) => prev.filter((id) => id !== user.id));
      } else {
        await client._fetch('/v1/blocks', {
          method: 'POST',
          body:   JSON.stringify({ userId: user.id }),
        });
        setBlockedIds((prev) => [...prev, user.id]);
      }
    } catch (err) {
      Alert.alert('Error', err.message);
    }
  }

  function renderItem({ item }) {
    const isBlocked = blockedIds.includes(item.id);
    return (
      <View style={styles.item}>
        <TouchableOpacity
          style={styles.itemMain}
          onPress={() => startChat(item)}
          disabled={isBlocked}
          activeOpacity={0.7}
        >
          <View style={[styles.avatar, isBlocked && styles.avatarBlocked]}>
            <Text style={styles.avatarText}>{item.name[0]}</Text>
          </View>
          <View>
            <Text style={[styles.name, isBlocked && styles.nameBlocked]}>{item.name}</Text>
            {isBlocked && <Text style={styles.blockedLabel}>Blocked</Text>}
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.blockBtn, isBlocked && styles.unblockBtn]}
          onPress={() => toggleBlock(item)}
        >
          <Text style={styles.blockBtnText}>{isBlocked ? 'Unblock' : 'Block'}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <FlatList
      data={others}
      keyExtractor={(u) => u.id}
      renderItem={renderItem}
      style={styles.list}
      ItemSeparatorComponent={() => <View style={styles.sep} />}
    />
  );
}

const styles = StyleSheet.create({
  list:          { backgroundColor: '#fff' },
  item:          { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  itemMain:      { flex: 1, flexDirection: 'row', alignItems: 'center' },
  avatar:        { width: 46, height: 46, borderRadius: 23, backgroundColor: '#6366f1', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  avatarBlocked: { backgroundColor: '#cbd5e1' },
  avatarText:    { color: '#fff', fontSize: 20, fontWeight: '700' },
  name:          { fontSize: 17, fontWeight: '600', color: '#1e293b' },
  nameBlocked:   { color: '#94a3b8' },
  blockedLabel:  { fontSize: 12, color: '#ef4444', marginTop: 2 },
  blockBtn:      { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: '#fee2e2' },
  unblockBtn:    { backgroundColor: '#dcfce7' },
  blockBtnText:  { fontSize: 13, fontWeight: '600', color: '#374151' },
  sep:           { height: StyleSheet.hairlineWidth, backgroundColor: '#e2e8f0', marginLeft: 76 },
});
