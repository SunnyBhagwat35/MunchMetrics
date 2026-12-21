import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card } from '../../components/ui';
import { getKv, KV } from '../../db/kv';
import { formatDateTime } from '../../lib/date';
import { friendlyError, restoreFromCloud, signIn, signOut, signUp, syncNow, useAuthUser } from '../../sync/cloud';
import { countUnsynced } from '../../sync/dayDocs';
import { isFirebaseConfigured } from '../../sync/firebase';
import { colors, radius } from '../../theme';

type Busy = null | 'signin' | 'signup' | 'sync' | 'restore' | 'signout';

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { ready, user } = useAuthUser();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [pending, setPending] = useState(0);
  const [menuDirty, setMenuDirty] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [n, last, dirty] = await Promise.all([countUnsynced(db), getKv(db, KV.lastSyncAt), getKv(db, KV.menuDirty)]);
      setPending(n);
      setLastSync(last ? Number(last) : null);
      setMenuDirty(dirty === '1');
    } catch {
      setMessage({ text: 'Could not read backup status.', error: true });
    }
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );

  /** Run one cloud action with a spinner, a result message and a status refresh. */
  const run = async (kind: Exclude<Busy, null>, action: () => Promise<string>) => {
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ text: await action(), error: false });
    } catch (e) {
      setMessage({ text: friendlyError(e), error: true });
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const onSignIn = () =>
    run('signin', async () => {
      await signIn(email, password);
      setPassword('');
      return 'Signed in.';
    });

  const onSignUp = () =>
    run('signup', async () => {
      await signUp(email, password);
      setPassword('');
      return 'Account created. Tap "Back up now" to save your sales.';
    });

  const onSync = () =>
    run('sync', async () => {
      const r = await syncNow(db);
      if (r.days === 0 && !r.menu) return 'Already up to date.';
      const parts = [];
      if (r.days > 0) parts.push(`${r.sales} sales across ${r.days} ${r.days === 1 ? 'day' : 'days'}`);
      if (r.menu) parts.push('menu');
      return `Backed up: ${parts.join(' + ')}.`;
    });

  const restore = (replaceMenu: boolean) =>
    run('restore', async () => {
      const r = await restoreFromCloud(db, { replaceMenu });
      if (r.days === 0) return 'Nothing is saved in the cloud for this account yet.';
      return `Restored ${r.salesAdded} missing sales from ${r.days} saved days${
        r.menuItems > 0 ? ` and the menu (${r.menuItems} items)` : ''
      }.`;
    });

  const onRestore = () =>
    Alert.alert(
      'Restore from cloud',
      'Adds sales saved in the cloud that are missing on this phone. Sales already on this phone are never changed.\n\n"Sales + menu" also replaces this phone\'s menu and prices with the saved copy.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sales only', onPress: () => void restore(false) },
        { text: 'Sales + menu', onPress: () => void restore(true) },
      ]
    );

  const onSignOut = () => {
    const doSignOut = () =>
      void run('signout', async () => {
        await signOut();
        return 'Signed out. Sales stay on this phone.';
      });
    if (pending > 0) {
      Alert.alert('Sign out?', `${pending} sales are not backed up yet. They stay on this phone, but will not be in the cloud until you sign in and back up again.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: doSignOut },
      ]);
    } else {
      doSignOut();
    }
  };

  const canSubmit = email.trim().length > 3 && password.length >= 6 && busy === null;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 10 }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.title}>More</Text>

      <Card title="Cloud backup">
        {!isFirebaseConfigured ? (
          <Text style={styles.body}>
            Not set up. The app works fully on this phone without it, but sales are lost if the phone is lost or the app is
            uninstalled. To turn backup on, add your Firebase config to the .env file (see README) and rebuild.
          </Text>
        ) : !ready ? (
          <ActivityIndicator color={colors.accent} />
        ) : user ? (
          <>
            <Text style={styles.body}>Signed in as {user.email ?? 'your account'}</Text>
            <Text style={[styles.status, pending > 0 || menuDirty ? styles.statusWarn : styles.statusOk]}>
              {pending > 0
                ? `${pending} ${pending === 1 ? 'change' : 'changes'} waiting to be backed up`
                : menuDirty
                  ? 'Menu changes waiting to be backed up'
                  : 'Everything is backed up'}
            </Text>
            <Text style={styles.dim}>Last backup: {lastSync ? formatDateTime(lastSync) : 'never'}</Text>
            <Button label="Back up now" onPress={onSync} loading={busy === 'sync'} disabled={busy !== null} />
            <Button
              label="Restore from cloud"
              variant="secondary"
              onPress={onRestore}
              loading={busy === 'restore'}
              disabled={busy !== null}
            />
            <Button label="Sign out" variant="danger" onPress={onSignOut} loading={busy === 'signout'} disabled={busy !== null} />
          </>
        ) : (
          <>
            <Text style={styles.body}>Sign in to back up sales to your Firebase account. Backup also runs by itself when you open the app.</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="Email"
              placeholderTextColor={colors.textDim}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              accessibilityLabel="Email"
            />
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="Password (6+ characters)"
              placeholderTextColor={colors.textDim}
              secureTextEntry
              autoCapitalize="none"
              textContentType="password"
              accessibilityLabel="Password"
            />
            <Button label="Sign in" onPress={onSignIn} loading={busy === 'signin'} disabled={!canSubmit} />
            <Button label="Create account" variant="secondary" onPress={onSignUp} loading={busy === 'signup'} disabled={!canSubmit} />
          </>
        )}
        {message ? (
          <Text style={[styles.message, message.error && { color: colors.danger }]} accessibilityLiveRegion="polite">
            {message.text}
          </Text>
        ) : null}
      </Card>

      <Card title="Menu">
        <Text style={styles.body}>Change prices, add new items or hide items you have stopped selling.</Text>
        <Button label="Edit menu" variant="secondary" onPress={() => router.push('/menu-editor')} />
      </Card>

      <Card title="How it works">
        <Text style={styles.body}>• Tap an item on the Tally tab each time you sell one.</Text>
        <Text style={styles.body}>• Press and hold an item to remove one. Undo removes the last tap.</Text>
        <Text style={styles.body}>• Sales are saved on this phone straight away. No internet needed.</Text>
        <Text style={styles.body}>• Changing a price never changes sales you already recorded.</Text>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 10, paddingBottom: 28, gap: 10 },
  title: { color: colors.text, fontSize: 26, fontWeight: '900', marginLeft: 4, marginBottom: 2 },
  body: { color: colors.text, fontSize: 14, lineHeight: 20 },
  dim: { color: colors.textDim, fontSize: 13 },
  status: { fontSize: 14, fontWeight: '800' },
  statusOk: { color: colors.veg },
  statusWarn: { color: colors.accent },
  message: { color: colors.veg, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  input: {
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    color: colors.text,
    paddingHorizontal: 12,
    fontSize: 15,
  },
});
