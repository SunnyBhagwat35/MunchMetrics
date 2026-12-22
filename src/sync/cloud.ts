import { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import { collection, doc, getDocFromServer, getDocsFromServer, setDoc, writeBatch } from 'firebase/firestore';

import { getKv, KV, setKv } from '../db/kv';
import type { Db } from '../db/types';
import {
  applyDayDocs,
  applyMenuDoc,
  buildDirtyDayDocs,
  buildMenuDoc,
  countUnsynced,
  markDaysSynced,
  resetSyncStateIfAccountChanged,
} from './dayDocs';
import { getFirebase } from './firebase';

const WRITE_TIMEOUT_MS = 20_000;
const READ_TIMEOUT_MS = 30_000;
/** Day documents per batch. Well under Firestore's batch limits even on very busy days. */
const DAYS_PER_BATCH = 20;
/**
 * A Firestore document can hold about 1 MiB. One sale is roughly 300 bytes, so a
 * day document is safe up to a few thousand sales; stop with a clear message
 * well before the hard limit instead of failing with an opaque server error.
 */
const MAX_SALES_PER_DAY_DOC = 3000;
/** Auto-sync at most this often; manual "Back up now" is never throttled. */
const AUTO_SYNC_MIN_GAP_MS = 60 * 60 * 1000;

export class SyncError extends Error {}

// The Firestore SDK queues writes forever while offline instead of failing, so
// every network call gets a deadline.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new SyncError('No response from the server. Check your internet connection and try again.')),
      ms
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function requireSession() {
  const fb = getFirebase();
  if (!fb) throw new SyncError('Cloud backup is not set up yet. Add your Firebase config to .env first.');
  const user = fb.auth.currentUser;
  if (!user) throw new SyncError('Sign in to back up your sales.');
  return { fb, uid: user.uid };
}

/** Turn Firebase error codes into messages a stall owner can act on. */
export function friendlyError(e: unknown): string {
  if (e instanceof SyncError) return e.message;
  const code = typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-email':
      return 'That email address does not look right.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Wrong email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Sign in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a few minutes and try again.';
    case 'auth/network-request-failed':
    case 'unavailable':
      return 'No internet connection. Your sales are safe on this phone; try again later.';
    case 'permission-denied':
      return 'The server refused access. Check that the Firestore security rules are published.';
    default:
      return e instanceof Error && e.message ? e.message : 'Something went wrong. Please try again.';
  }
}

export interface SyncResult {
  days: number;
  sales: number;
  menu: boolean;
}

/** Push every changed day (and the menu, if edited) in batches. Safe to retry. */
export async function syncNow(db: Db): Promise<SyncResult> {
  const { fb, uid } = requireSession();
  await resetSyncStateIfAccountChanged(db, uid);
  const cutoff = Date.now();
  const docs = await buildDirtyDayDocs(db, cutoff);

  const tooBig = docs.find((d) => d.count > MAX_SALES_PER_DAY_DOC);
  if (tooBig) {
    throw new SyncError(
      `${tooBig.day} has ${tooBig.count} sales, more than one backup document can hold. Nothing was lost on this phone; the backup format needs splitting (see README).`
    );
  }

  let sales = 0;
  for (let i = 0; i < docs.length; i += DAYS_PER_BATCH) {
    const chunk = docs.slice(i, i + DAYS_PER_BATCH);
    const batch = writeBatch(fb.firestore);
    for (const d of chunk) batch.set(doc(fb.firestore, 'users', uid, 'days', d.day), d);
    await withTimeout(batch.commit(), WRITE_TIMEOUT_MS);
    // Only flag rows once the server has confirmed the batch.
    await markDaysSynced(
      db,
      chunk.map((d) => d.day),
      cutoff
    );
    sales += chunk.reduce((sum, d) => sum + d.count, 0);
  }

  const menuDirty = (await getKv(db, KV.menuDirty)) === '1';
  if (menuDirty) {
    await withTimeout(setDoc(doc(fb.firestore, 'users', uid, 'config', 'menu'), await buildMenuDoc(db)), WRITE_TIMEOUT_MS);
    await setKv(db, KV.menuDirty, '0');
  }

  await setKv(db, KV.lastSyncAt, String(Date.now()));
  return { days: docs.length, sales, menu: menuDirty };
}

/**
 * Quiet background sync on app open. Skips when there is nothing to send or a
 * recent attempt was made, and never throws: the manual button reports errors.
 */
export async function autoSync(db: Db): Promise<void> {
  try {
    const fb = getFirebase();
    if (!fb?.auth.currentUser) return;
    const lastAttempt = Number((await getKv(db, KV.lastAutoSyncAttemptAt)) ?? 0);
    if (Date.now() - lastAttempt < AUTO_SYNC_MIN_GAP_MS) return;
    const pending = (await countUnsynced(db)) > 0 || (await getKv(db, KV.menuDirty)) === '1';
    if (!pending) return;
    await setKv(db, KV.lastAutoSyncAttemptAt, String(Date.now()));
    await syncNow(db);
  } catch (e) {
    console.warn('Auto-sync skipped:', friendlyError(e));
  }
}

export interface RestoreResult {
  days: number;
  salesAdded: number;
  menuItems: number;
}

/** Pull everything back from the cloud (new phone / reinstall). Costs one read per saved day. */
export async function restoreFromCloud(db: Db, opts: { replaceMenu: boolean }): Promise<RestoreResult> {
  const { fb, uid } = requireSession();
  // Anything on this phone that belongs to a different account must still be uploaded to this one.
  await resetSyncStateIfAccountChanged(db, uid);
  const snap = await withTimeout(getDocsFromServer(collection(fb.firestore, 'users', uid, 'days')), READ_TIMEOUT_MS);
  const salesAdded = await applyDayDocs(
    db,
    snap.docs.map((d) => d.data())
  );

  let menuItems = 0;
  if (opts.replaceMenu) {
    const menuSnap = await withTimeout(getDocFromServer(doc(fb.firestore, 'users', uid, 'config', 'menu')), READ_TIMEOUT_MS);
    if (menuSnap.exists()) menuItems = await applyMenuDoc(db, menuSnap.data());
  }
  return { days: snap.size, salesAdded, menuItems };
}

export async function signIn(email: string, password: string): Promise<void> {
  const fb = getFirebase();
  if (!fb) throw new SyncError('Cloud backup is not set up yet.');
  await signInWithEmailAndPassword(fb.auth, email.trim(), password);
}

export async function signUp(email: string, password: string): Promise<void> {
  const fb = getFirebase();
  if (!fb) throw new SyncError('Cloud backup is not set up yet.');
  await createUserWithEmailAndPassword(fb.auth, email.trim(), password);
}

export async function signOut(): Promise<void> {
  const fb = getFirebase();
  if (fb) await firebaseSignOut(fb.auth);
}

/** `ready` turns true once Firebase has restored (or ruled out) a saved session. */
export function useAuthUser(): { ready: boolean; user: User | null } {
  const [state, setState] = useState<{ ready: boolean; user: User | null }>(() => ({
    ready: getFirebase() === null,
    user: null,
  }));

  useEffect(() => {
    const fb = getFirebase();
    if (!fb) return;
    return onAuthStateChanged(
      fb.auth,
      (user) => setState({ ready: true, user }),
      () => setState({ ready: true, user: null })
    );
  }, []);

  return state;
}
