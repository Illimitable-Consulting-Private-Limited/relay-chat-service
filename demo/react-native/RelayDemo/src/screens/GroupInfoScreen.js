import React, { useState, useEffect } from 'react';
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet, Alert, ScrollView,
} from 'react-native';
import { getClient, getActiveChannel } from '../relay';
import { DEMO_USERS, userDisplayName } from '../config';

export default function GroupInfoScreen({ route }) {
  const { conversationId } = route.params;
  const client  = getClient();
  const channel = getActiveChannel();
  const myId    = String(client._user.id);

  const [members,   setMembers]   = useState([]);
  const [groupName, setGroupName] = useState('');
  const [createdBy, setCreatedBy] = useState(null);

  useEffect(() => {
    client._fetch(`/v1/groups/${conversationId}`)
      .then(({ group }) => {
        setMembers(group.participants);
        setGroupName(group.name);
        setCreatedBy(group.createdBy);
      })
      .catch(() => Alert.alert('Error', 'Could not load group info.'));

    if (channel) {
      channel.on('member.added',   ({ members: m }) => setMembers(m));
      channel.on('member.removed', ({ members: m }) => setMembers(m));
    }
  }, []);

  async function addMember(userId) {
    try {
      await channel.addMembers([userId]);
    } catch (err) {
      Alert.alert('Error', err.message);
    }
  }

  function confirmRemove(userId) {
    Alert.alert(
      'Remove member',
      `Remove ${userDisplayName(userId)} from this group?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove', style: 'destructive',
          onPress: async () => {
            try { await channel.removeMembers([userId]); }
            catch (err) { Alert.alert('Error', err.message); }
          },
        },
      ]
    );
  }

  const nonMembers = DEMO_USERS.filter((u) => !members.includes(u.id));
  const amCreator  = createdBy === myId;

  return (
    <ScrollView style={styles.container}>
      <View style={styles.header}>
        <View style={styles.groupAvatar}>
          <Text style={styles.groupAvatarText}>{groupName[0] ?? '?'}</Text>
        </View>
        <Text style={styles.groupName}>{groupName}</Text>
        <Text style={styles.memberCount}>{members.length} members</Text>
      </View>

      <Text style={styles.sectionLabel}>Members</Text>
      {members.map((userId) => {
        const name      = userDisplayName(userId);
        const isMe      = userId === myId;
        const canRemove = isMe || amCreator;
        return (
          <View key={userId} style={styles.item}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{name[0]}</Text>
            </View>
            <View style={styles.itemBody}>
              <Text style={styles.name}>{name}{isMe ? ' (you)' : ''}</Text>
              {userId === createdBy && <Text style={styles.creatorLabel}>Creator</Text>}
            </View>
            {!isMe && canRemove && (
              <TouchableOpacity style={styles.removeBtn} onPress={() => confirmRemove(userId)}>
                <Text style={styles.removeBtnText}>Remove</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      })}

      {nonMembers.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>Add to group</Text>
          {nonMembers.map((user) => (
            <TouchableOpacity key={user.id} style={styles.item} onPress={() => addMember(user.id)} activeOpacity={0.7}>
              <View style={[styles.avatar, { backgroundColor: '#0ea5e9' }]}>
                <Text style={styles.avatarText}>{user.name[0]}</Text>
              </View>
              <Text style={[styles.name, { flex: 1 }]}>{user.name}</Text>
              <Text style={styles.addLabel}>+ Add</Text>
            </TouchableOpacity>
          ))}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:      { flex: 1, backgroundColor: '#fff' },
  header:         { alignItems: 'center', paddingVertical: 28, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  groupAvatar:    { width: 72, height: 72, borderRadius: 36, backgroundColor: '#0ea5e9', alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  groupAvatarText:{ color: '#fff', fontSize: 32, fontWeight: '700' },
  groupName:      { fontSize: 22, fontWeight: '700', color: '#1e293b' },
  memberCount:    { fontSize: 14, color: '#64748b', marginTop: 4 },
  sectionLabel:   { fontSize: 12, fontWeight: '700', color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#f8fafc', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  item:           { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  avatar:         { width: 44, height: 44, borderRadius: 22, backgroundColor: '#6366f1', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  avatarText:     { color: '#fff', fontSize: 18, fontWeight: '700' },
  itemBody:       { flex: 1 },
  name:           { fontSize: 16, color: '#1e293b' },
  creatorLabel:   { fontSize: 12, color: '#6366f1', marginTop: 2 },
  removeBtn:      { paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#fee2e2', borderRadius: 8 },
  removeBtnText:  { fontSize: 13, color: '#ef4444', fontWeight: '600' },
  addLabel:       { fontSize: 14, color: '#6366f1', fontWeight: '600' },
});
