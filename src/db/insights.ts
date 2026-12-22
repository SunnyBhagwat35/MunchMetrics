import { daysInRange } from '../lib/date';
import { loadMenu } from './menu';
import type { Db } from './types';

export interface ItemStat {
  itemId: string;
  name: string;
  section: string;
  qty: number;
  revenue: number;
  /** Per-button split, e.g. Half x5, Full x3. Empty label for single-price items. */
  variants: { label: string; qty: number; revenue: number }[];
}

export interface Insights {
  from: string;
  to: string;
  revenue: number;
  qty: number;
  /** Days in the range that had at least one sale. */
  activeDays: number;
  /** Orders placed in the range. Sales made before orders existed are in `revenue` but not here. */
  orders: number;
  /** Money from those orders (the figure to divide by `orders` for an average). */
  orderRevenue: number;
  /** Items in those orders. */
  orderQty: number;
  bySection: { section: string; qty: number; revenue: number }[];
  /** Every item sold in the range, highest revenue first. */
  byItem: ItemStat[];
  /** 24 entries, index = hour of day. */
  byHour: { hour: number; qty: number; revenue: number }[];
  /** One entry per calendar day in the range, including zero days. */
  byDay: { day: string; qty: number; revenue: number }[];
  best: ItemStat[];
  /** Lowest sellers among items that sold at least once (never repeats `best`). Zero-sale items are in `unsold`. */
  worst: ItemStat[];
  /** Current menu items with zero sales in the range. */
  unsold: string[];
}

const RANGE = 'voided = 0 AND day >= ? AND day <= ?';

export async function getInsights(db: Db, from: string, to: string): Promise<Insights> {
  const params = [from, to];
  const [totals, orderTotals, sectionRows, itemRows, hourRows, dayRows, menu] = await Promise.all([
    db.getFirstAsync<{ qty: number; revenue: number; days: number }>(
      `SELECT COUNT(*) AS qty, COALESCE(SUM(price), 0) AS revenue, COUNT(DISTINCT day) AS days FROM sales WHERE ${RANGE}`,
      params
    ),
    db.getFirstAsync<{ orders: number; revenue: number; qty: number }>(
      `SELECT COUNT(DISTINCT order_id) AS orders, COALESCE(SUM(price), 0) AS revenue, COUNT(*) AS qty
       FROM sales WHERE ${RANGE} AND order_id IS NOT NULL`,
      params
    ),
    db.getAllAsync<{ section: string; qty: number; revenue: number }>(
      `SELECT section, COUNT(*) AS qty, SUM(price) AS revenue FROM sales WHERE ${RANGE} GROUP BY section ORDER BY revenue DESC`,
      params
    ),
    db.getAllAsync<{
      item_id: string;
      variant_label: string;
      name: string;
      section: string;
      qty: number;
      revenue: number;
    }>(
      `SELECT item_id, variant_label, MAX(item_name) AS name, MAX(section) AS section,
              COUNT(*) AS qty, SUM(price) AS revenue
       FROM sales WHERE ${RANGE} GROUP BY item_id, variant_label`,
      params
    ),
    db.getAllAsync<{ hour: number; qty: number; revenue: number }>(
      `SELECT hour, COUNT(*) AS qty, SUM(price) AS revenue FROM sales WHERE ${RANGE} GROUP BY hour`,
      params
    ),
    db.getAllAsync<{ day: string; qty: number; revenue: number }>(
      `SELECT day, COUNT(*) AS qty, SUM(price) AS revenue FROM sales WHERE ${RANGE} GROUP BY day`,
      params
    ),
    loadMenu(db),
  ]);

  // Current menu names win over the name stored at sale time (handles renames).
  const menuNames = new Map(menu.map((m) => [m.id, m.name]));

  const items = new Map<string, ItemStat>();
  for (const r of itemRows) {
    let stat = items.get(r.item_id);
    if (!stat) {
      stat = {
        itemId: r.item_id,
        name: menuNames.get(r.item_id) ?? r.name,
        section: r.section,
        qty: 0,
        revenue: 0,
        variants: [],
      };
      items.set(r.item_id, stat);
    }
    stat.qty += r.qty;
    stat.revenue += r.revenue;
    stat.variants.push({ label: r.variant_label, qty: r.qty, revenue: r.revenue });
  }
  for (const stat of items.values()) {
    // "Half" before "Full".
    stat.variants.sort((a, b) => (a.label === 'Half' ? -1 : b.label === 'Half' ? 1 : a.label.localeCompare(b.label)));
  }

  const byItem = [...items.values()].sort((a, b) => b.revenue - a.revenue || b.qty - a.qty);

  const unsoldItems: ItemStat[] = menu
    .filter((m) => !items.has(m.id))
    .map((m) => ({ itemId: m.id, name: m.name, section: m.section, qty: 0, revenue: 0, variants: [] }));

  const byQty = (a: ItemStat, b: ItemStat) => b.qty - a.qty || b.revenue - a.revenue;
  const best = [...byItem].sort(byQty).slice(0, 5);

  // Slowest = lowest quantity among items still on the menu, excluding the best list
  // so a short sales day doesn't show the same items under both headings.
  const bestIds = new Set(best.map((b) => b.itemId));
  const worst = byItem
    .filter((s) => menuNames.has(s.itemId) && !bestIds.has(s.itemId))
    .sort((a, b) => a.qty - b.qty || a.revenue - b.revenue)
    .slice(0, 5);

  const hourMap = new Map(hourRows.map((h) => [h.hour, h]));
  const byHour = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    qty: hourMap.get(hour)?.qty ?? 0,
    revenue: hourMap.get(hour)?.revenue ?? 0,
  }));

  const dayMap = new Map(dayRows.map((d) => [d.day, d]));
  const byDay = daysInRange(from, to).map((day) => ({
    day,
    qty: dayMap.get(day)?.qty ?? 0,
    revenue: dayMap.get(day)?.revenue ?? 0,
  }));

  return {
    from,
    to,
    revenue: totals?.revenue ?? 0,
    qty: totals?.qty ?? 0,
    activeDays: totals?.days ?? 0,
    orders: orderTotals?.orders ?? 0,
    orderRevenue: orderTotals?.revenue ?? 0,
    orderQty: orderTotals?.qty ?? 0,
    bySection: sectionRows,
    byItem,
    byHour,
    byDay,
    best,
    worst,
    unsold: unsoldItems.map((u) => u.name),
  };
}
