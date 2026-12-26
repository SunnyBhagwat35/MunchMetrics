// Orders. Taps on the Tally screen go into `cart` (the order being built).
// "Place order" moves the cart into `sales`, every row carrying the same
// order_id and order_no. An order is therefore just the group of sales that
// share an order_id; there is no separate orders table to keep in step, and
// cloud backup carries orders along inside the sales it already uploads.
//
// Editing a placed order reuses the cart. startEdit() copies the order's items
// into cart rows marked with that order's id; the Tally screen then adds and
// removes rows in that copy, and saveEdit() applies the difference to `sales`.
// Until then the order itself is untouched, so cancelling loses nothing. The
// new order being built (rows with edit_order_id NULL) is left alone meanwhile.
//
// Functions that take `editOrderId` work on that order's copy; null (the
// default) means the new order.

import { dayKey } from '../lib/date';
import { newId } from '../lib/format';
import { getKv, KV, setKv } from './kv';
import { insertSale } from './sales';
import type { BindValue, CartLine, Db, MenuItem, Order, Variant } from './types';

/** SQL condition + parameters selecting one cart: the new order, or an order's edit copy. */
function scope(editOrderId: string | null): { where: string; params: BindValue[] } {
  return editOrderId === null ? { where: 'edit_order_id IS NULL', params: [] } : { where: 'edit_order_id = ?', params: [editOrderId] };
}

/** One tap = one line in the open order. Name and price are copied in at tap time. */
export async function addToCart(
  db: Db,
  item: MenuItem,
  variant: Variant,
  now: Date = new Date(),
  editOrderId: string | null = null
): Promise<CartLine> {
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
    `INSERT INTO cart (id, variant_id, item_id, item_name, variant_label, section, price, added_at, edit_order_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [line.id, line.variantId, line.itemId, line.itemName, line.variantLabel, line.section, line.price, line.addedAt, editOrderId]
  );
  return line;
}

export interface RemovedLine {
  itemName: string;
  variantLabel: string;
  price: number;
}

/** Take the most recent tap out of the open order (optionally for one button only). */
export async function removeFromCart(db: Db, variantId?: string, editOrderId: string | null = null): Promise<RemovedLine | null> {
  const { where, params } = scope(editOrderId);
  const row = await db.getFirstAsync<{ id: string; item_name: string; variant_label: string; price: number }>(
    `SELECT id, item_name, variant_label, price FROM cart
     WHERE ${where} ${variantId ? 'AND variant_id = ?' : ''}
     ORDER BY added_at DESC, rowid DESC LIMIT 1`,
    variantId ? [...params, variantId] : params
  );
  if (!row) return null;
  await db.runAsync('DELETE FROM cart WHERE id = ?', [row.id]);
  return { itemName: row.item_name, variantLabel: row.variant_label, price: row.price };
}

/** Empty the new order being built. Returns how many items were in it. An edit in progress is not touched. */
export async function clearCart(db: Db): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM cart WHERE edit_order_id IS NULL', []);
  await db.runAsync('DELETE FROM cart WHERE edit_order_id IS NULL', []);
  return row?.n ?? 0;
}

export interface CartSummary {
  /** Quantity per button (variant id). */
  counts: Record<string, number>;
  qty: number;
  total: number;
}

export async function cartSummary(db: Db, editOrderId: string | null = null): Promise<CartSummary> {
  const { where, params } = scope(editOrderId);
  const rows = await db.getAllAsync<{ variant_id: string; qty: number; amount: number }>(
    `SELECT variant_id, COUNT(*) AS qty, SUM(price) AS amount FROM cart WHERE ${where} GROUP BY variant_id`,
    params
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
    }>(
      `SELECT variant_id, item_id, item_name, variant_label, section, price
       FROM cart WHERE edit_order_id IS NULL ORDER BY added_at, rowid`,
      []
    );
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
    await db.runAsync('DELETE FROM cart WHERE edit_order_id IS NULL', []);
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
  // If this order was open for editing, there is nothing left to edit.
  if ((await getKv(db, KV.editingOrderId)) === orderId) await discardEdit(db);
  return { number: row.number ?? 0, qty: row.qty, total: row.total };
}

// ---------------------------------------------------------------------------
// Editing a placed order

export interface EditingOrder {
  id: string;
  number: number;
  day: string;
  placedAt: number;
}

async function discardEdit(db: Db): Promise<void> {
  await db.runAsync('DELETE FROM cart WHERE edit_order_id IS NOT NULL', []);
  await setKv(db, KV.editingOrderId, '');
}

/** The order currently open for editing, or null. */
export async function getEditing(db: Db): Promise<EditingOrder | null> {
  const id = await getKv(db, KV.editingOrderId);
  if (!id) return null;
  const row = await db.getFirstAsync<{ number: number | null; day: string | null; placed_at: number | null; qty: number }>(
    `SELECT MAX(order_no) AS number, MAX(day) AS day, MAX(sold_at) AS placed_at, COUNT(*) AS qty
     FROM sales WHERE order_id = ? AND voided = 0`,
    [id]
  );
  // The order is gone (removed, or this is a stale marker): drop the edit instead of showing an order that does not exist.
  if (!row || row.qty === 0 || row.day === null || row.placed_at === null) {
    await discardEdit(db);
    return null;
  }
  return { id, number: row.number ?? 0, day: row.day, placedAt: row.placed_at };
}

/**
 * Open a placed order for editing: copy its items into the cart, one row per
 * sale. Opening the order that is already being edited keeps the changes made
 * so far; opening a different one drops the unsaved changes to the previous one.
 * Returns null when the order does not exist.
 */
export async function startEdit(db: Db, orderId: string): Promise<EditingOrder | null> {
  const current = await getEditing(db);
  if (current?.id === orderId) return current;

  const started: EditingOrder[] = [];
  await db.withTransactionAsync(async () => {
    const sales = await db.getAllAsync<{
      id: string;
      variant_id: string;
      item_id: string;
      item_name: string;
      variant_label: string;
      section: string;
      price: number;
      sold_at: number;
      day: string;
      order_no: number | null;
    }>(
      `SELECT id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, order_no
       FROM sales WHERE order_id = ? AND voided = 0 ORDER BY sold_at, rowid`,
      [orderId]
    );
    if (sales.length === 0) return;

    await discardEdit(db);
    for (const s of sales) {
      // added_at = the sale's own time, so anything tapped during the edit is newer and Undo removes that first.
      await db.runAsync(
        `INSERT INTO cart (id, variant_id, item_id, item_name, variant_label, section, price, added_at, edit_order_id, sale_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId('c_'), s.variant_id, s.item_id, s.item_name, s.variant_label, s.section, s.price, s.sold_at, orderId, s.id]
      );
    }
    await setKv(db, KV.editingOrderId, orderId);
    const last = sales[sales.length - 1];
    started.push({ id: orderId, number: last.order_no ?? 0, day: last.day, placedAt: last.sold_at });
  });
  return started[0] ?? null;
}

/** Stop editing and leave the order exactly as it was. */
export async function cancelEdit(db: Db): Promise<EditingOrder | null> {
  const editing = await getEditing(db);
  await discardEdit(db);
  return editing;
}

export interface SavedEdit {
  number: number;
  qty: number;
  total: number;
  added: number;
  removed: number;
}

/**
 * Apply the edit to the order. Items taken out are flagged removed, items put
 * in become new sales, and everything else is left exactly as it was. The order
 * keeps its number, its day and the time it was first placed.
 *
 * Returns null and changes nothing when no order is being edited, or when the
 * edit has no items left (removing a whole order is voidOrder's job).
 */
export async function saveEdit(db: Db, now: number = Date.now()): Promise<SavedEdit | null> {
  const saved: SavedEdit[] = [];
  await db.withTransactionAsync(async () => {
    const editing = await getEditing(db);
    if (!editing) return;

    const lines = await db.getAllAsync<{
      variant_id: string;
      item_id: string;
      item_name: string;
      variant_label: string;
      section: string;
      price: number;
      sale_id: string | null;
    }>(
      `SELECT variant_id, item_id, item_name, variant_label, section, price, sale_id
       FROM cart WHERE edit_order_id = ? ORDER BY added_at, rowid`,
      [editing.id]
    );
    if (lines.length === 0) return;

    const kept = new Set(lines.map((l) => l.sale_id).filter((id): id is string => id !== null));
    const existing = await db.getAllAsync<{ id: string }>('SELECT id FROM sales WHERE order_id = ? AND voided = 0', [editing.id]);
    const toRemove = existing.filter((s) => !kept.has(s.id));
    for (const s of toRemove) {
      await db.runAsync('UPDATE sales SET voided = 1, synced = 0, updated_at = ? WHERE id = ?', [now, s.id]);
    }

    const toAdd = lines.filter((l) => l.sale_id === null);
    const hour = new Date(editing.placedAt).getHours();
    for (const line of toAdd) {
      await insertSale(
        db,
        {
          id: newId('s_'),
          variantId: line.variant_id,
          itemId: line.item_id,
          itemName: line.item_name,
          variantLabel: line.variant_label,
          section: line.section,
          price: line.price,
          soldAt: editing.placedAt,
          day: editing.day,
          hour,
          orderId: editing.id,
          orderNo: editing.number,
        },
        now
      );
    }

    await discardEdit(db);
    saved.push({
      number: editing.number,
      qty: lines.length,
      total: lines.reduce((sum, l) => sum + l.price, 0),
      added: toAdd.length,
      removed: toRemove.length,
    });
  });
  return saved[0] ?? null;
}
