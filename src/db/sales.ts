import { dayKey } from '../lib/date';
import { newId } from '../lib/format';
import type { Db, MenuItem, Sale, Variant } from './types';

/** One tap = one sale row. */
export async function recordSale(db: Db, item: MenuItem, variant: Variant, now: Date = new Date()): Promise<Sale> {
  const sale: Sale = {
    id: newId('s_'),
    variantId: variant.id,
    itemId: item.id,
    itemName: item.name,
    variantLabel: variant.label,
    section: item.section,
    price: variant.price,
    soldAt: now.getTime(),
    day: dayKey(now),
    hour: now.getHours(),
  };
  await db.runAsync(
    `INSERT INTO sales
       (id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, hour, voided, synced, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
    [
      sale.id,
      sale.variantId,
      sale.itemId,
      sale.itemName,
      sale.variantLabel,
      sale.section,
      sale.price,
      sale.soldAt,
      sale.day,
      sale.hour,
      sale.soldAt,
    ]
  );
  return sale;
}

export interface VoidedSale {
  id: string;
  itemName: string;
  variantLabel: string;
  price: number;
}

/**
 * Remove the most recent sale of the day (optionally for one button only).
 * The row is flagged rather than deleted so the next sync re-sends that day.
 */
export async function voidLastSale(db: Db, day: string, variantId?: string): Promise<VoidedSale | null> {
  const row = await db.getFirstAsync<{ id: string; item_name: string; variant_label: string; price: number }>(
    `SELECT id, item_name, variant_label, price FROM sales
     WHERE day = ? AND voided = 0 ${variantId ? 'AND variant_id = ?' : ''}
     ORDER BY sold_at DESC, rowid DESC LIMIT 1`,
    variantId ? [day, variantId] : [day]
  );
  if (!row) return null;
  await db.runAsync('UPDATE sales SET voided = 1, synced = 0, updated_at = ? WHERE id = ?', [Date.now(), row.id]);
  return { id: row.id, itemName: row.item_name, variantLabel: row.variant_label, price: row.price };
}

/** Sold count per button (variant id) for one day. */
export async function dayCounts(db: Db, day: string): Promise<Record<string, number>> {
  const rows = await db.getAllAsync<{ variant_id: string; qty: number }>(
    'SELECT variant_id, COUNT(*) AS qty FROM sales WHERE day = ? AND voided = 0 GROUP BY variant_id',
    [day]
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.variant_id] = r.qty;
  return out;
}

export async function dayTotals(db: Db, day: string): Promise<{ qty: number; revenue: number }> {
  const row = await db.getFirstAsync<{ qty: number; revenue: number }>(
    'SELECT COUNT(*) AS qty, COALESCE(SUM(price), 0) AS revenue FROM sales WHERE day = ? AND voided = 0',
    [day]
  );
  return { qty: row?.qty ?? 0, revenue: row?.revenue ?? 0 };
}
