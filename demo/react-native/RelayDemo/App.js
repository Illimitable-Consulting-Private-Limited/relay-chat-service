import React, { useState } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import LoginScreen            from './src/screens/LoginScreen';
import ConversationListScreen from './src/screens/ConversationListScreen';
import ChatScreen             from './src/screens/ChatScreen';
import NewDMScreen            from './src/screens/NewDMScreen';
import NewGroupScreen         from './src/screens/NewGroupScreen';
import GroupInfoScreen        from './src/screens/GroupInfoScreen';

const Stack = createNativeStackNavigator();

export default function App() {
  const [currentUser, setCurrentUser] = useState(null);

  return (
    <SafeAreaProvider>
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerBackTitle: 'Back' }}>
          {!currentUser ? (
            <Stack.Screen name="Login" options={{ headerShown: false }}>
              {(props) => <LoginScreen {...props} onLogin={setCurrentUser} />}
            </Stack.Screen>
          ) : (
            <>
              <Stack.Screen name="Conversations" options={{ headerBackVisible: false }}>
                {(props) => (
                  <ConversationListScreen
                    {...props}
                    currentUser={currentUser}
                    onLogout={() => setCurrentUser(null)}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="Chat"      component={ChatScreen} />
              <Stack.Screen name="NewDM"     component={NewDMScreen}    options={{ title: 'New Message' }} />
              <Stack.Screen name="NewGroup"  component={NewGroupScreen}  options={{ title: 'New Group'   }} />
              <Stack.Screen name="GroupInfo" component={GroupInfoScreen} options={{ title: 'Group Info'  }} />
            </>
          )}
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
