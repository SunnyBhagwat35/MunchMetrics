// Pure SQLite <-> cloud-document conversion. No Firebase imports here, so this
// file is unit-tested in Node (tests/data.test.ts).
//
// Cloud layout: one document per day at users/{uid}/days/{YYYY-MM-DD} holding
// that day's sales as an array. A sync therefore costs one write per changed
// day (not one per tap), and a full restore costs one read per day.

import { isDayKey } from '../lib/date';
import { getKv, KV, setKv } from '../db/kv';
import { loadMenu } from '../db/menu';
import type { Db } from '../db/types';

export interface CloudSale {
  id: string;
  variantId: string;
  itemId: string;
  name: string;
  label: string;
  section: string;
  price: number;
  soldAt: number;
  hour: number;
  /** Order the sale belongs to. Left out for sales made before orders existed. */
  orderId?: string;
  orderNo?: number;
}

export interface DayDoc {
  day: string;
  updatedAt: number;
  count: number;
  revenue: number;
  sales: CloudSale[];
}

export interface MenuDoc {
  updatedAt: number;
  items: {
    id: string;
    section: string;
    group: string;
    name: string;
    featured: boolean;
    sortOrder: number;
    active: boolean;
    variants: { id: string; label: string; price: number; sortOrder: number }[];
  }[];
}

export async function countUnsynced(db: Db): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM sales WHERE synced = 0', []);
  return row?.n ?? 0;
}

/**
 * "Synced" flags only mean something for the account they were uploaded to.
 * When a different account signs in, flag everything for upload again so the
 * new account gets a complete copy. Returns true if a reset happened.
 */
export async function resetSyncStateIfAccountChanged(db: Db, uid: string): Promise<boolean> {
  const previous = await getKv(db, KV.syncedUid);
  if (previous === uid) return false;
  await db.withTransactionAsync(async () => {
    if (previous !== null) {
      await db.runAsync('UPDATE sales SET synced = 0 WHERE synced = 1', []);
      await setKv(db, KV.menuDirty, '1');
    }
    await setKv(db, KV.syncedUid, uid);
  });
  return previous !== null;
}

/** Full documents for every day that has changes made at or before `cutoff`. */
export async function buildDirtyDayDocs(db: Db, cutoff: number): Promise<DayDoc[]> {
  const days = await db.getAllAsync<{ day: string }>(
    'SELECT DISTINCT day FROM sales WHERE synced = 0 AND updated_at <= ? ORDER BY day',
    [cutoff]
  );
  const docs: DayDoc[] = [];
  for (const { day } of days) {
    const rows = await db.getAllAsync<{
      id: string;
      variant_id: string;
      item_id: string;
      item_name: string;
      variant_label: string;
      section: string;
      price: number;
      sold_at: number;
      hour: number;
      order_id: string | null;
      order_no: number | null;
    }>(
      `SELECT id, variant_id, item_id, item_name, variant_label, section, price, sold_at, hour, order_id, order_no
       FROM sales WHERE day = ? AND voided = 0 ORDER BY sold_at, rowid`,
      [day]
    );
    const sales: CloudSale[] = rows.map((r) => ({
      id: r.id,
      variantId: r.variant_id,
      itemId: r.item_id,
      name: r.item_name,
      label: r.variant_label,
      section: r.section,
      price: r.price,
      soldAt: r.sold_at,
      hour: r.hour,
      // Firestore rejects undefined values, so the order fields are added only when present.
      ...(r.order_id ? { orderId: r.order_id, orderNo: r.order_no ?? 0 } : {}),
    }));
    docs.push({
      day,
      updatedAt: cutoff,
      count: sales.length,
      revenue: sales.reduce((sum, s) => sum + s.price, 0),
      sales,
    });
  }
  return docs;
}

/**
 * Mark rows as synced after a successful upload. Rows touched after `cutoff`
 * (a tap or undo made while the upload was running) stay unsynced, so that day
 * is simply sent again next time.
 */
export async function markDaysSynced(db: Db, days: string[], cutoff: number): Promise<void> {
  if (days.length === 0) return;
  await db.withTransactionAsync(async () => {
    for (const day of days) {
      await db.runAsync('UPDATE sales SET synced = 1 WHERE day = ? AND synced = 0 AND updated_at <= ?', [day, cutoff]);
    }
  });
}

function isCloudSale(s: unknown): s is CloudSale {
  if (!s || typeof s !== 'object') return false;
  const v = s as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.variantId === 'string' &&
    typeof v.itemId === 'string' &&
    typeof v.name === 'string' &&
    typeof v.section === 'string' &&
    typeof v.price === 'number' &&
    Number.isFinite(v.price) &&
    typeof v.soldAt === 'number' &&
    Number.isFinite(v.soldAt)
  );
}

/**
 * Restore: add cloud sales that this phone doesn't have. Existing local rows
 * are never overwritten, so restoring is safe to run more than once.
 * Returns the number of sales added.
 */
export async function applyDayDocs(db: Db, docs: unknown[]): Promise<number> {
  const before = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM sales', []);
  await db.withTransactionAsync(async () => {
    for (const raw of docs) {
      const doc = raw as Partial<DayDoc> | null;
      if (!doc || !isDayKey(doc.day) || !Array.isArray(doc.sales)) continue; // skip malformed documents
      for (const s of doc.sales) {
        if (!isCloudSale(s)) continue;
        const hour = typeof s.hour === 'number' ? s.hour : new Date(s.soldAt).getHours();
        // Backups made before orders existed have no order fields; those sales come back without an order.
        const orderId = typeof s.orderId === 'string' && s.orderId ? s.orderId : null;
        const orderNo = orderId && typeof s.orderNo === 'number' && Number.isFinite(s.orderNo) ? Math.round(s.orderNo) : null;
        await db.runAsync(
          `INSERT OR IGNORE INTO sales
             (id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, hour,
              voided, synced, updated_at, order_id, order_no)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`,
          [
            s.id,
            s.variantId,
            s.itemId,
            s.name,
            typeof s.label === 'string' ? s.label : '',
            s.section,
            Math.round(s.price),
            s.soldAt,
            doc.day,
            hour,
            s.soldAt,
            orderId,
            orderNo,
          ]
        );
      }
    }
  });
  const after = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM sales', []);
  return (after?.n ?? 0) - (before?.n ?? 0);
}

export async function buildMenuDoc(db: Db, now: number = Date.now()): Promise<MenuDoc> {
  const items = await loadMenu(db, { includeInactive: true });
  return {
    updatedAt: now,
    items: items.map((i) => ({
      id: i.id,
      section: i.section,
      group: i.group,
      name: i.name,
      featured: i.featured,
      sortOrder: i.sortOrder,
      active: i.active,
      variants: i.variants.map((v) => ({ id: v.id, label: v.label, price: v.price, sortOrder: v.sortOrder })),
    })),
  };
}

/** Replace the local menu with the cloud copy. Throws (and changes nothing) if the copy looks broken. */
export async function applyMenuDoc(db: Db, raw: unknown): Promise<number> {
  const doc = raw as Partial<MenuDoc> | null;
  const items = (Array.isArray(doc?.items) ? doc.items : []).filter(
    (i) =>
      i &&
      typeof i.id === 'string' &&
      typeof i.name === 'string' &&
      typeof i.section === 'string' &&
      typeof i.group === 'string' &&
      Array.isArray(i.variants) &&
      i.variants.length > 0 &&
      i.variants.every((v) => v && typeof v.id === 'string' && typeof v.price === 'number' && v.price > 0)
  );
  if (items.length === 0) throw new Error('The saved menu in the cloud is empty or unreadable.');

  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM variants', []);
    await db.runAsync('DELETE FROM items', []);
    for (let n = 0; n < items.length; n++) {
      const i = items[n];
      await db.runAsync(
        'INSERT INTO items (id, section, grp, name, featured, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [i.id, i.section, i.group, i.name, i.featured ? 1 : 0, typeof i.sortOrder === 'number' ? i.sortOrder : n, i.active === false ? 0 : 1]
      );
      for (let k = 0; k < i.variants.length; k++) {
        const v = i.variants[k];
        await db.runAsync('INSERT INTO variants (id, item_id, label, price, sort_order) VALUES (?, ?, ?, ?, ?)', [
          v.id,
          i.id,
          typeof v.label === 'string' ? v.label : '',
          Math.round(v.price),
          typeof v.sortOrder === 'number' ? v.sortOrder : k,
        ]);
      }
    }
    await setKv(db, KV.menuDirty, '0');
  });
  return items.length;
}
