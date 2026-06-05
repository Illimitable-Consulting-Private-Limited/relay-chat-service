import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity, ActivityIndicator,
  StyleSheet, Alert, ScrollView,
} from 'react-native';
import { connectUser } from '../relay';
import { TOKEN_SERVER_URL, DEMO_USERS } from '../config';

const CARD_COLORS = ['#6366f1', '#0ea5e9', '#10b981'];

export default function LoginScreen({ onLogin }) {
  const [loading, setLoading] = useState(null);

  async function login(user) {
    setLoading(user.id);
    try {
      const res = await fetch(`${TOKEN_SERVER_URL}/token`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ userId: user.id }),
      });
      if (!res.ok) throw new Error(await res.text());
      const { token } = await res.json();
      await connectUser(user, token);
      onLogin(user);
    } catch (err) {
      Alert.alert('Login failed', err.message || 'Is the token server running?');
    } finally {
      setLoading(null);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.logo}>💬</Text>
      <Text style={styles.title}>Relay Demo</Text>
      <Text style={styles.subtitle}>
        Sign in as a demo user.{'\n'}Open the app on two devices to see real-time messaging.
      </Text>

      {DEMO_USERS.map((user, i) => (
        <TouchableOpacity
          key={user.id}
          style={[styles.card, { backgroundColor: CARD_COLORS[i] }]}
          onPress={() => login(user)}
          disabled={loading !== null}
          activeOpacity={0.8}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{user.name[0]}</Text>
          </View>
          <View style={styles.cardBody}>
            <Text style={styles.cardName}>{user.name}</Text>
            <Text style={styles.cardId}>{user.id}</Text>
          </View>
          {loading === user.id && <ActivityIndicator color="#fff" />}
        </TouchableOpacity>
      ))}

      <Text style={styles.hint}>
        Token server must be running on port 4000.{'\n'}
        See demo/token-server.js for setup instructions.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container:  { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: '#f8fafc' },
  logo:       { fontSize: 64, marginBottom: 8 },
  title:      { fontSize: 28, fontWeight: '700', color: '#1e293b', marginBottom: 8 },
  subtitle:   { fontSize: 15, color: '#64748b', textAlign: 'center', marginBottom: 36, lineHeight: 22 },
  card:       { flexDirection: 'row', alignItems: 'center', width: '100%', borderRadius: 14, padding: 16, marginBottom: 14, elevation: 2, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.1, shadowRadius: 4 },
  avatar:     { width: 44, height: 44, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.3)', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  avatarText: { color: '#fff', fontSize: 20, fontWeight: '700' },
  cardBody:   { flex: 1 },
  cardName:   { color: '#fff', fontSize: 18, fontWeight: '700' },
  cardId:     { color: 'rgba(255,255,255,0.75)', fontSize: 13, marginTop: 2 },
  hint:       { marginTop: 28, fontSize: 13, color: '#94a3b8', textAlign: 'center', lineHeight: 20 },
});
