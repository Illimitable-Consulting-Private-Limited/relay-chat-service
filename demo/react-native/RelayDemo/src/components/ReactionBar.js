import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';

const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

export default function ReactionBar({ onSelect }) {
  return (
    <View style={styles.row}>
      {EMOJIS.map((emoji) => (
        <TouchableOpacity key={emoji} style={styles.btn} onPress={() => onSelect(emoji)}>
          <Text style={styles.emoji}>{emoji}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 8 },
  btn:   { paddingHorizontal: 10, paddingVertical: 6 },
  emoji: { fontSize: 26 },
});
