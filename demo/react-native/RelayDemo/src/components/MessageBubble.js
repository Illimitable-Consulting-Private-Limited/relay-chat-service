import React from 'react';
import {
  View, Text, TouchableOpacity, Image, Linking, StyleSheet,
} from 'react-native';
import { userDisplayName } from '../config';

export default function MessageBubble({ message, myId, isGroup, onLongPress }) {
  const isMine    = String(message.senderId) === String(myId);
  const isDeleted = message.deleted;

  // ── Reactions ──────────────────────────────────────────────────────────────
  function renderReactions() {
    if (!message.reactions?.length) return null;
    const grouped = {};
    message.reactions.forEach(({ emoji, userId }) => {
      if (!grouped[emoji]) grouped[emoji] = { count: 0, mine: false };
      grouped[emoji].count++;
      if (String(userId) === String(myId)) grouped[emoji].mine = true;
    });
    return (
      <View style={styles.reactions}>
        {Object.entries(grouped).map(([emoji, { count, mine }]) => (
          <View key={emoji} style={[styles.reactionPill, mine && styles.reactionPillMine]}>
            <Text style={styles.reactionEmoji}>{emoji}</Text>
            <Text style={styles.reactionCount}>{count}</Text>
          </View>
        ))}
      </View>
    );
  }

  // ── Attachments ────────────────────────────────────────────────────────────
  function renderAttachment(att, i) {
    if (att.mimeType?.startsWith('image/')) {
      return (
        <TouchableOpacity key={i} onPress={() => Linking.openURL(att.url)}>
          <Image source={{ uri: att.url }} style={styles.attachImage} resizeMode="cover" />
        </TouchableOpacity>
      );
    }
    return (
      <TouchableOpacity key={i} style={styles.attachFile} onPress={() => Linking.openURL(att.url)}>
        <Text style={styles.attachIcon}>📎</Text>
        <Text style={styles.attachName} numberOfLines={1}>{att.name || 'File'}</Text>
        {att.size != null && (
          <Text style={styles.attachSize}>{(att.size / 1024).toFixed(1)} KB</Text>
        )}
      </TouchableOpacity>
    );
  }

  const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onLongPress={() => !isDeleted && onLongPress(message)}
      style={[styles.row, isMine && styles.rowMine]}
    >
      <View style={[styles.bubble, isMine ? styles.bubbleMine : styles.bubbleOther, isDeleted && styles.bubbleDeleted]}>

        {/* Sender name (others' messages in groups) */}
        {!isMine && isGroup && !isDeleted && (
          <Text style={styles.senderName}>{userDisplayName(message.senderId)}</Text>
        )}

        {/* Forwarded banner */}
        {!isDeleted && message.forwardedFrom && (
          <Text style={styles.forwardedLabel}>↗ Forwarded</Text>
        )}

        {/* Reply quote */}
        {!isDeleted && message.replyTo && (
          <View style={styles.replyQuote}>
            <Text style={styles.replyQuoteText} numberOfLines={2}>
              {message.replyTo.text || '📎 Attachment'}
            </Text>
          </View>
        )}

        {/* Body */}
        {isDeleted ? (
          <Text style={styles.deletedText}>This message was deleted</Text>
        ) : (
          <>
            {message.text != null && (
              <Text style={[styles.text, isMine && styles.textMine]}>{message.text}</Text>
            )}
            {message.attachments?.map((att, i) => renderAttachment(att, i))}
          </>
        )}

        {/* Footer */}
        {!isDeleted && (
          <View style={styles.footer}>
            <Text style={[styles.time, isMine && styles.timeMine]}>
              {time}{message.editedAt ? ' · edited' : ''}
            </Text>
            {isMine && (
              <Text style={[styles.tick, isMine && styles.timeMine]}>
                {(message.readBy?.length ?? 0) > 1 ? ' ✓✓' : ' ✓'}
              </Text>
            )}
          </View>
        )}
      </View>

      {renderReactions()}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  row:              { marginVertical: 2, marginHorizontal: 12, alignItems: 'flex-start' },
  rowMine:          { alignItems: 'flex-end' },
  bubble:           { maxWidth: '78%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 },
  bubbleMine:       { backgroundColor: '#6366f1', borderBottomRightRadius: 4 },
  bubbleOther:      { backgroundColor: '#f1f5f9', borderBottomLeftRadius: 4 },
  bubbleDeleted:    { backgroundColor: '#f8fafc', borderWidth: StyleSheet.hairlineWidth, borderColor: '#e2e8f0' },
  senderName:       { fontSize: 12, fontWeight: '700', color: '#6366f1', marginBottom: 4 },
  forwardedLabel:   { fontSize: 12, color: '#94a3b8', fontStyle: 'italic', marginBottom: 4 },
  replyQuote:       { borderLeftWidth: 3, borderLeftColor: '#6366f1', paddingLeft: 8, marginBottom: 6, opacity: 0.75 },
  replyQuoteText:   { fontSize: 13, color: '#475569' },
  deletedText:      { fontSize: 14, color: '#94a3b8', fontStyle: 'italic' },
  text:             { fontSize: 15, color: '#1e293b', lineHeight: 22 },
  textMine:         { color: '#fff' },
  attachImage:      { width: 200, height: 150, borderRadius: 10, marginTop: 6 },
  attachFile:       { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.06)', borderRadius: 8, padding: 8, marginTop: 6 },
  attachIcon:       { fontSize: 16, marginRight: 8 },
  attachName:       { flex: 1, fontSize: 13, color: '#1e293b' },
  attachSize:       { fontSize: 11, color: '#64748b' },
  footer:           { flexDirection: 'row', alignItems: 'center', marginTop: 5 },
  time:             { fontSize: 11, color: '#94a3b8' },
  timeMine:         { color: 'rgba(255,255,255,0.6)' },
  tick:             { fontSize: 11 },
  reactions:        { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
  reactionPill:     { flexDirection: 'row', alignItems: 'center', backgroundColor: '#f1f5f9', borderRadius: 12, paddingHorizontal: 7, paddingVertical: 3, borderWidth: 1, borderColor: '#e2e8f0' },
  reactionPillMine: { borderColor: '#6366f1', backgroundColor: '#eef2ff' },
  reactionEmoji:    { fontSize: 13, marginRight: 3 },
  reactionCount:    { fontSize: 12, color: '#475569', fontWeight: '600' },
});
