import { Stack } from 'expo-router/stack';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import { migrate } from '../db/schema';
import { autoSync, useAuthUser } from '../sync/cloud';
import { colors } from '../theme';

/** Sends unsynced sales when the app opens or returns to the foreground (throttled inside autoSync). */
function AutoSync() {
  const db = useSQLiteContext();
  const { user } = useAuthUser();

  useEffect(() => {
    if (!user) return;
    void autoSync(db);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void autoSync(db);
    });
    return () => sub.remove();
  }, [db, user]);

  return null;
}

export default function RootLayout() {
  const [dbError, setDbError] = useState<Error | null>(null);

  if (dbError) {
    return (
      <View style={styles.error}>
        <Text style={styles.errorTitle}>Could not open the sales datab ase</Text>
        <Text style={styles.errorBody}>{dbError.message}</Text>
        <Text style={styles.errorBody}>Close the app fully and open it again. Your saved sales are not deleted.</Text>
      </View>
    );
  }

  // The file keeps the app's first name on purpose: renaming it would start
  // installed phones on a new, empty database.
  return (
    <SQLiteProvider databaseName="momo-tally.db" onInit={migrate} onError={setDbError}>
      <StatusBar style="light" />
      <AutoSync />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.bg },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '800' },
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="menu-editor" options={{ title: 'Edit menu' }} />
      </Stack>
    </SQLiteProvider>
  );
}

const styles = StyleSheet.create({
  error: { flex: 1, backgroundColor: colors.bg, justifyContent: 'center', padding: 24, gap: 12 },
  errorTitle: { color: colors.danger, fontSize: 18, fontWeight: '800' },
  errorBody: { color: colors.text, fontSize: 14, lineHeight: 20 },
});
