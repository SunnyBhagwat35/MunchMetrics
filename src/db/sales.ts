import type { Db, Sale } from './types';

/**
 * Insert one sale row. The app sells only through orders.ts (placing an order,
 * or adding an item to one that is being edited).
 *
 * `updatedAt` is when the row was written. Backup uses it to tell whether a row
 * was already in the copy it just uploaded, so an item added later to an old
 * order must carry the time it was added, not the order's time.
 */
export async function insertSale(db: Db, sale: Sale, updatedAt: number = sale.soldAt): Promise<void> {
  await db.runAsync(
    `INSERT INTO sales
       (id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, hour,
        voided, synced, updated_at, order_id, order_no)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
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
      updatedAt,
      sale.orderId,
      sale.orderNo,
    ]
  );
}

/** Items sold and money taken on one day (placed orders only; the open order is not counted). */
export async function dayTotals(db: Db, day: string): Promise<{ qty: number; revenue: number }> {
  const row = await db.getFirstAsync<{ qty: number; revenue: number }>(
    'SELECT COUNT(*) AS qty, COALESCE(SUM(price), 0) AS revenue FROM sales WHERE day = ? AND voided = 0',
    [day]
  );
  return { qty: row?.qty ?? 0, revenue: row?.revenue ?? 0 };
}
