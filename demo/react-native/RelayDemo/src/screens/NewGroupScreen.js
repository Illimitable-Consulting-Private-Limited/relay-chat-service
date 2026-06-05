import React, { useState } from 'react';
import {
  View, Text, TextInput, FlatList, TouchableOpacity,
  StyleSheet, Alert, ActivityIndicator,
} from 'react-native';
import { getClient } from '../relay';
import { DEMO_USERS } from '../config';

export default function NewGroupScreen({ navigation }) {
  const client = getClient();
  const myId   = String(client._user.id);
  const others = DEMO_USERS.filter((u) => u.id !== myId);

  const [groupName, setGroupName] = useState('');
  const [selected,  setSelected]  = useState(new Set());
  const [creating,  setCreating]  = useState(false);

  function toggleUser(userId) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId); else next.add(userId);
      return next;
    });
  }

  function create() {
    if (!groupName.trim())  return Alert.alert('Name required', 'Enter a group name.');
    if (selected.size === 0) return Alert.alert('Members required', 'Select at least one other member.');
    setCreating(true);
    // Pass to ChatScreen in new-group mode; it calls groupChannel.watch() to create the group.
    navigation.replace('Chat', {
      isNewGroup: true,
      groupName:  groupName.trim(),
      memberIds:  [myId, ...selected],
      title:      groupName.trim(),
      isGroup:    true,
    });
  }

  function renderItem({ item }) {
    const on = selected.has(item.id);
    return (
      <TouchableOpacity style={styles.item} onPress={() => toggleUser(item.id)} activeOpacity={0.7}>
        <View style={[styles.avatar, on && styles.avatarOn]}>
          <Text style={styles.avatarText}>{item.name[0]}</Text>
        </View>
        <Text style={styles.name}>{item.name}</Text>
        <View style={[styles.check, on && styles.checkOn]}>
          {on && <Text style={styles.checkMark}>✓</Text>}
        </View>
      </TouchableOpacity>
    );
  }

  const disabled = creating || !groupName.trim() || selected.size === 0;

  return (
    <View style={styles.container}>
      <View style={styles.nameSection}>
        <Text style={styles.label}>Group name</Text>
        <TextInput
          style={styles.input}
          value={groupName}
          onChangeText={setGroupName}
          placeholder="e.g. Team Chat"
          maxLength={100}
          returnKeyType="done"
        />
      </View>

      <Text style={styles.membersLabel}>Add members</Text>
      <FlatList
        data={others}
        keyExtractor={(u) => u.id}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
      />

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.createBtn, disabled && styles.createBtnDisabled]}
          onPress={create}
          disabled={disabled}
        >
          {creating
            ? <ActivityIndicator color="#fff" />
            : <Text style={styles.createBtnText}>
                Create group ({selected.size + 1} member{selected.size + 1 !== 1 ? 's' : ''})
              </Text>
          }
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: '#fff' },
  nameSection:     { padding: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2e8f0' },
  label:           { fontSize: 12, fontWeight: '700', color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
  input:           { fontSize: 16, borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, color: '#1e293b' },
  membersLabel:    { fontSize: 12, fontWeight: '700', color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, paddingHorizontal: 16, paddingVertical: 12 },
  item:            { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  avatar:          { width: 44, height: 44, borderRadius: 22, backgroundColor: '#cbd5e1', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  avatarOn:        { backgroundColor: '#6366f1' },
  avatarText:      { color: '#fff', fontSize: 18, fontWeight: '700' },
  name:            { flex: 1, fontSize: 16, color: '#1e293b' },
  check:           { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: '#cbd5e1', alignItems: 'center', justifyContent: 'center' },
  checkOn:         { backgroundColor: '#6366f1', borderColor: '#6366f1' },
  checkMark:       { color: '#fff', fontSize: 13, fontWeight: '700' },
  sep:             { height: StyleSheet.hairlineWidth, backgroundColor: '#e2e8f0', marginLeft: 74 },
  footer:          { padding: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' },
  createBtn:       { backgroundColor: '#6366f1', borderRadius: 12, padding: 15, alignItems: 'center' },
  createBtnDisabled: { backgroundColor: '#cbd5e1' },
  createBtnText:   { color: '#fff', fontSize: 16, fontWeight: '700' },
});
