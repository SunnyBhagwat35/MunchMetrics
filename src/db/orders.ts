// Orders. Taps on the Tally screen go into `cart` (the order being built).
// "Place order" moves the cart into `sales`, every row carrying the same
// order_id and order_no. An order is therefore just the group of sales that
// share an order_id; there is no separate orders table to keep in step, and
// cloud backup carries orders along inside the sales it already uploads.

import { dayKey } from '../lib/date';
import { newId } from '../lib/format';
import { insertSale } from './sales';
import type { CartLine, Db, MenuItem, Order, Variant } from './types';

/** One tap = one line in the open order. Name and price are copied in at tap time. */
export async function addToCart(db: Db, item: MenuItem, variant: Variant, now: Date = new Date()): Promise<CartLine> {
  const line: CartLine = {
    id: newId('c_'),
    variantId: variant.id,
    itemId: item.id,
    itemName: item.name,
    variantLabel: variant.label,
    section: item.section,
    price: variant.price,
    addedAt: now.getTime(),
  };
  await db.runAsync(
    `INSERT INTO cart (id, variant_id, item_id, item_name, variant_label, section, price, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [line.id, line.variantId, line.itemId, line.itemName, line.variantLabel, line.section, line.price, line.addedAt]
  );
  return line;
}

export interface RemovedLine {
  itemName: string;
  variantLabel: string;
  price: number;
}

/** Take the most recent tap out of the open order (optionally for one button only). */
export async function removeFromCart(db: Db, variantId?: string): Promise<RemovedLine | null> {
  const row = await db.getFirstAsync<{ id: string; item_name: string; variant_label: string; price: number }>(
    `SELECT id, item_name, variant_label, price FROM cart
     ${variantId ? 'WHERE variant_id = ?' : ''}
     ORDER BY added_at DESC, rowid DESC LIMIT 1`,
    variantId ? [variantId] : []
  );
  if (!row) return null;
  await db.runAsync('DELETE FROM cart WHERE id = ?', [row.id]);
  return { itemName: row.item_name, variantLabel: row.variant_label, price: row.price };
}

/** Empty the open order. Returns how many items were in it. */
export async function clearCart(db: Db): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM cart', []);
  await db.runAsync('DELETE FROM cart', []);
  return row?.n ?? 0;
}

export interface CartSummary {
  /** Quantity per button (variant id). */
  counts: Record<string, number>;
  qty: number;
  total: number;
}

export async function cartSummary(db: Db): Promise<CartSummary> {
  const rows = await db.getAllAsync<{ variant_id: string; qty: number; amount: number }>(
    'SELECT variant_id, COUNT(*) AS qty, SUM(price) AS amount FROM cart GROUP BY variant_id',
    []
  );
  const summary: CartSummary = { counts: {}, qty: 0, total: 0 };
  for (const r of rows) {
    summary.counts[r.variant_id] = r.qty;
    summary.qty += r.qty;
    summary.total += r.amount;
  }
  return summary;
}

/**
 * Number the next order placed on `day` will get. Removed orders still count,
 * so a number is never given out twice on the same phone.
 */
export async function nextOrderNumber(db: Db, day: string): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COALESCE(MAX(order_no), 0) AS n FROM sales WHERE day = ?', [day]);
  return (row?.n ?? 0) + 1;
}

export interface PlacedOrder {
  id: string;
  number: number;
  day: string;
  qty: number;
  total: number;
}

/**
 * Turn the open order into sales. All of its items get the time the order was
 * placed. Returns null (and changes nothing) when the open order is empty.
 */
export async function placeOrder(db: Db, now: Date = new Date()): Promise<PlacedOrder | null> {
  const placed: PlacedOrder[] = [];
  await db.withTransactionAsync(async () => {
    const lines = await db.getAllAsync<{
      variant_id: string;
      item_id: string;
      item_name: string;
      variant_label: string;
      section: string;
      price: number;
    }>('SELECT variant_id, item_id, item_name, variant_label, section, price FROM cart ORDER BY added_at, rowid', []);
    if (lines.length === 0) return;

    const day = dayKey(now);
    const order = { id: newId('o_'), number: await nextOrderNumber(db, day) };
    for (const line of lines) {
      await insertSale(db, {
        id: newId('s_'),
        variantId: line.variant_id,
        itemId: line.item_id,
        itemName: line.item_name,
        variantLabel: line.variant_label,
        section: line.section,
        price: line.price,
        soldAt: now.getTime(),
        day,
        hour: now.getHours(),
        orderId: order.id,
        orderNo: order.number,
      });
    }
    await db.runAsync('DELETE FROM cart', []);
    placed.push({ ...order, day, qty: lines.length, total: lines.reduce((sum, l) => sum + l.price, 0) });
  });
  return placed[0] ?? null;
}

/** Orders placed on one day, newest first, each with its items grouped per button. */
export async function dayOrders(db: Db, day: string): Promise<Order[]> {
  const rows = await db.getAllAsync<{
    order_id: string;
    order_no: number | null;
    placed_at: number;
    item_name: string;
    variant_label: string;
    qty: number;
    amount: number;
  }>(
    `SELECT order_id, MAX(order_no) AS order_no, MAX(sold_at) AS placed_at, MAX(item_name) AS item_name,
            variant_label, COUNT(*) AS qty, SUM(price) AS amount
     FROM sales
     WHERE day = ? AND voided = 0 AND order_id IS NOT NULL
     GROUP BY order_id, variant_id, variant_label
     ORDER BY placed_at DESC, order_no DESC, MIN(rowid)`,
    [day]
  );
  const orders = new Map<string, Order>();
  for (const r of rows) {
    let order = orders.get(r.order_id);
    if (!order) {
      order = { id: r.order_id, number: r.order_no ?? 0, day, placedAt: r.placed_at, qty: 0, total: 0, lines: [] };
      orders.set(r.order_id, order);
    }
    order.qty += r.qty;
    order.total += r.amount;
    order.lines.push({ itemName: r.item_name, variantLabel: r.variant_label, qty: r.qty, amount: r.amount });
  }
  return [...orders.values()];
}

export async function dayOrderCount(db: Db, day: string): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    'SELECT COUNT(DISTINCT order_id) AS n FROM sales WHERE day = ? AND voided = 0 AND order_id IS NOT NULL',
    [day]
  );
  return row?.n ?? 0;
}

export interface RemovedOrder {
  number: number;
  qty: number;
  total: number;
}

/**
 * Remove a placed order (a mistake, or the customer cancelled). Its sales are
 * flagged rather than deleted so the next backup re-sends that day without them.
 */
export async function voidOrder(db: Db, orderId: string, now: number = Date.now()): Promise<RemovedOrder | null> {
  const row = await db.getFirstAsync<{ number: number | null; qty: number; total: number }>(
    `SELECT MAX(order_no) AS number, COUNT(*) AS qty, COALESCE(SUM(price), 0) AS total
     FROM sales WHERE order_id = ? AND voided = 0`,
    [orderId]
  );
  if (!row || row.qty === 0) return null;
  await db.runAsync('UPDATE sales SET voided = 1, synced = 0, updated_at = ? WHERE order_id = ? AND voided = 0', [now, orderId]);
  return { number: row.number ?? 0, qty: row.qty, total: row.total };
}
