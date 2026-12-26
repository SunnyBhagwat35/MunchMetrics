import type { Db } from './types';

// Tiny key-value store for app state (last sync time, "menu changed" flag).
export const KV = {
  menuDirty: 'menu_dirty',
  lastSyncAt: 'last_sync_at',
  lastAutoSyncAttemptAt: 'last_auto_sync_attempt_at',
  /** Firebase user id the local "synced" flags refer to. */
  syncedUid: 'synced_uid',
  /** Id of the placed order open for editing on the Tally screen ('' or missing = none). */
  editingOrderId: 'editing_order_id',
} as const;

export async function getKv(db: Db, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string | null }>('SELECT value FROM kv WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setKv(db: Db, key: string, value: string): Promise<void> {
  await db.runAsync(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}
