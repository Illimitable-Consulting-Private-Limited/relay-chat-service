import React, { useEffect, useRef } from 'react';
import { View, Text, Animated, StyleSheet } from 'react-native';

export default function TypingIndicator({ typingUsers, userDisplayName }) {
  const dots = [
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
    useRef(new Animated.Value(0)).current,
  ];

  useEffect(() => {
    if (typingUsers.size === 0) return;

    const anims = dots.map((dot, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 160),
          Animated.timing(dot, { toValue: 1, duration: 250, useNativeDriver: true }),
          Animated.timing(dot, { toValue: 0, duration: 250, useNativeDriver: true }),
          Animated.delay(500),
        ])
      )
    );

    anims.forEach((a) => a.start());
    return () => anims.forEach((a) => a.stop());
  }, [typingUsers.size]);

  if (typingUsers.size === 0) return null;

  const names = [...typingUsers].map(userDisplayName).join(', ');
  const verb  = typingUsers.size === 1 ? 'is' : 'are';

  return (
    <View style={styles.row}>
      <Text style={styles.label}>{names} {verb} typing</Text>
      {dots.map((dot, i) => (
        <Animated.View
          key={i}
          style={[
            styles.dot,
            {
              opacity: dot,
              transform: [{ translateY: dot.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }],
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 5 },
  label: { fontSize: 13, color: '#64748b', marginRight: 5 },
  dot:   { width: 5, height: 5, borderRadius: 3, backgroundColor: '#6366f1', marginHorizontal: 2 },
});
