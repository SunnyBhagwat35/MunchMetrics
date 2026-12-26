import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getInsights } from '../src/db/insights';
import { getKv, KV } from '../src/db/kv';
import { groupMenu, loadMenu, saveItem, setItemActive, validateDraft } from '../src/db/menu';
import {
  addToCart,
  cancelEdit,
  cartSummary,
  clearCart,
  dayOrderCount,
  dayOrders,
  getEditing,
  nextOrderNumber,
  placeOrder,
  removeFromCart,
  saveEdit,
  startEdit,
  voidOrder,
  type PlacedOrder,
} from '../src/db/orders';
import { dayTotals } from '../src/db/sales';
import { migrate } from '../src/db/schema';
import type { Db, MenuItem, Variant } from '../src/db/types';
import { addDays, dayKey, daysInRange, hourLabel, periodRange, shiftPeriod } from '../src/lib/date';
import { inr } from '../src/lib/format';
import {
  applyDayDocs,
  applyMenuDoc,
  buildDirtyDayDocs,
  buildMenuDoc,
  countUnsynced,
  markDaysSynced,
  resetSyncStateIfAccountChanged,
} from '../src/sync/dayDocs';
import { openTestDb } from './testDb';

async function freshDb(): Promise<{ db: Db; menu: MenuItem[] }> {
  const db = openTestDb();
  await migrate(db);
  return { db, menu: await loadMenu(db) };
}

const find = (menu: MenuItem[], name: string) => {
  const item = menu.find((m) => m.name === name);
  assert.ok(item, `menu item "${name}" exists`);
  return item;
};
const variant = (item: MenuItem, label: string) => {
  const v = item.variants.find((x) => x.label === label);
  assert.ok(v, `${item.name} has variant "${label}"`);
  return v;
};
const at = (day: string, hour: number, minute = 0) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute);
};
/** Sell one item as its own order, through the same path the app uses. */
async function sell(db: Db, item: MenuItem, v: Variant, when: Date): Promise<PlacedOrder> {
  await addToCart(db, item, v, when);
  const order = await placeOrder(db, when);
  assert.ok(order, 'order was placed');
  return order;
}

test('migrate seeds the printed menu once', async () => {
  const { db, menu } = await freshDb();
  assert.equal(menu.length, 27);
  assert.equal(menu.reduce((n, m) => n + m.variants.length, 0), 39);

  await migrate(db); // second launch must not duplicate anything
  assert.equal((await loadMenu(db)).length, 27);

  // Spot-check prices against the menu card.
  const veg = find(menu, 'Veg Steam Momos');
  assert.equal(variant(veg, 'Half').price, 45);
  assert.equal(variant(veg, 'Full').price, 90);
  assert.equal(variant(find(menu, 'Steam Cheese Chilli'), 'Full').price, 135);
  assert.equal(variant(find(menu, 'Fried Ch. Peri Peri'), 'Full').price, 160);
  assert.equal(find(menu, 'Aloo Tikki Burger').variants[0].price, 39);
  assert.equal(find(menu, 'Chicken Nachos Bur.').variants[0].price, 109);
  assert.equal(find(menu, 'Non-Veg Loaded Fries Bowl').variants[0].price, 129);
});

test('menu groups into the same layout as the card', async () => {
  const { menu } = await freshDb();
  const sections = groupMenu(menu);
  assert.deepEqual(
    sections.map((s) => s.name),
    ['Momos', 'Burgers', 'Mojito & Fries']
  );
  assert.deepEqual(
    sections.map((s) => s.groups.map((g) => `${g.name}:${g.items.length}`)),
    [
      ['Veg Momos:6', 'Non-Veg Momos:6'],
      ['Veg Burgers:3', 'Non-Veg Burgers:3'],
      ['Mojito:3', 'Fries:5'],
    ]
  );
  assert.deepEqual(
    sections[1].featured.map((i) => i.name),
    ['Aloo Tikki Burger']
  );
});

test('orders: items wait in the open order until it is placed', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  const full = variant(veg, 'Full');
  const aloo = find(menu, 'Aloo Tikki Burger');
  const burger = aloo.variants[0];

  // First customer: three items, then "Place order".
  await addToCart(db, veg, half, at(day, 18, 5));
  await addToCart(db, veg, half, at(day, 18, 5));
  await addToCart(db, aloo, burger, at(day, 18, 6));
  assert.deepEqual(await cartSummary(db), { counts: { [half.id]: 2, [burger.id]: 1 }, qty: 3, total: 45 + 45 + 39 });
  // Nothing is sold until the order is placed.
  assert.deepEqual(await dayTotals(db, day), { qty: 0, revenue: 0 });
  assert.equal(await dayOrderCount(db, day), 0);
  assert.equal(await nextOrderNumber(db, day), 1);

  const first = await placeOrder(db, at(day, 18, 7));
  assert.deepEqual([first?.number, first?.qty, first?.total, first?.day], [1, 3, 129, day]);
  assert.deepEqual(await cartSummary(db), { counts: {}, qty: 0, total: 0 }); // a new order starts empty
  assert.deepEqual(await dayTotals(db, day), { qty: 3, revenue: 129 });

  // Second customer: one item.
  await addToCart(db, veg, full, at(day, 18, 20));
  const second = await placeOrder(db, at(day, 18, 21));
  assert.deepEqual([second?.number, second?.qty, second?.total], [2, 1, 90]);

  assert.equal(await dayOrderCount(db, day), 2);
  assert.deepEqual(await dayTotals(db, day), { qty: 4, revenue: 219 });

  // The order list is newest first, with items grouped per button.
  const orders = await dayOrders(db, day);
  assert.deepEqual(
    orders.map((o) => [o.number, o.qty, o.total, o.placedAt]),
    [
      [2, 1, 90, at(day, 18, 21).getTime()],
      [1, 3, 129, at(day, 18, 7).getTime()],
    ]
  );
  assert.deepEqual(orders[1].lines, [
    { itemName: 'Veg Steam Momos', variantLabel: 'Half', qty: 2, amount: 90 },
    { itemName: 'Aloo Tikki Burger', variantLabel: '', qty: 1, amount: 39 },
  ]);

  // Placing with nothing in the order does nothing.
  assert.equal(await placeOrder(db, at(day, 19)), null);
  assert.equal(await dayOrderCount(db, day), 2);

  // Numbers start again from 1 the next day.
  const next = await sell(db, aloo, burger, at('2026-12-20', 11));
  assert.equal(next.number, 1);
  assert.equal(await dayOrderCount(db, day), 2);
});

test('orders: remove one, undo and clear work on the open order only', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  const aloo = find(menu, 'Aloo Tikki Burger');
  const burger = aloo.variants[0];

  const placed = await sell(db, veg, half, at(day, 17));

  await addToCart(db, veg, half, at(day, 18, 1));
  await addToCart(db, veg, half, at(day, 18, 2));
  await addToCart(db, aloo, burger, at(day, 18, 3));

  // Press and hold on Half removes one Half, not the latest tap overall.
  const removed = await removeFromCart(db, half.id);
  assert.deepEqual(removed, { itemName: 'Veg Steam Momos', variantLabel: 'Half', price: 45 });
  assert.deepEqual((await cartSummary(db)).counts, { [half.id]: 1, [burger.id]: 1 });

  // Undo removes the latest tap (the burger).
  assert.equal((await removeFromCart(db))?.itemName, 'Aloo Tikki Burger');
  assert.deepEqual(await cartSummary(db), { counts: { [half.id]: 1 }, qty: 1, total: 45 });

  // Nothing to remove for an untouched button.
  assert.equal(await removeFromCart(db, burger.id), null);

  assert.equal(await clearCart(db), 1);
  assert.equal(await removeFromCart(db), null);
  assert.equal(await clearCart(db), 0);

  // None of that touched the order already placed.
  assert.deepEqual(await dayTotals(db, day), { qty: 1, revenue: 45 });
  assert.equal((await dayOrders(db, day))[0].id, placed.id);
});

test('orders: a removed order leaves the totals and its number is not reused', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const aloo = find(menu, 'Aloo Tikki Burger');

  await sell(db, aloo, aloo.variants[0], at(day, 18));
  await addToCart(db, veg, variant(veg, 'Half'), at(day, 18, 30));
  await addToCart(db, veg, variant(veg, 'Full'), at(day, 18, 30));
  const wrong = await placeOrder(db, at(day, 18, 31));
  assert.equal(wrong?.number, 2);

  assert.deepEqual(await voidOrder(db, wrong.id), { number: 2, qty: 2, total: 135 });
  assert.equal(await voidOrder(db, wrong.id), null); // already removed
  assert.equal(await voidOrder(db, 'no-such-order'), null);

  assert.deepEqual(await dayTotals(db, day), { qty: 1, revenue: 39 });
  assert.equal(await dayOrderCount(db, day), 1);
  assert.deepEqual(
    (await dayOrders(db, day)).map((o) => o.number),
    [1]
  );
  const ins = await getInsights(db, day, day);
  assert.deepEqual([ins.qty, ins.revenue, ins.orders, ins.orderRevenue], [1, 39, 1, 39]);

  const next = await sell(db, aloo, aloo.variants[0], at(day, 19));
  assert.equal(next.number, 3);
});

test('edit order: add and remove items, keeping its number and time', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  const full = variant(veg, 'Full');
  const aloo = find(menu, 'Aloo Tikki Burger');
  const burger = aloo.variants[0];
  const placedAt = at(day, 18, 7).getTime();

  await addToCart(db, veg, half, at(day, 18, 5));
  await addToCart(db, veg, half, at(day, 18, 5));
  await addToCart(db, aloo, burger, at(day, 18, 6));
  const order = await placeOrder(db, new Date(placedAt));
  assert.ok(order);
  await sell(db, aloo, burger, at(day, 19)); // a later order, must stay untouched

  // Pretend the day has been backed up, to see exactly what the edit makes dirty.
  const cutoff = Date.now() + 1000;
  await markDaysSynced(db, [day], cutoff);
  assert.equal(await countUnsynced(db), 0);
  const idsBefore = (await db.getAllAsync<{ id: string }>('SELECT id FROM sales WHERE order_id = ? ORDER BY rowid', [order.id])).map((r) => r.id);

  // Open the order: the Tally screen shows its items, and nothing has changed yet.
  assert.equal(await getEditing(db), null);
  const editing = await startEdit(db, order.id);
  assert.deepEqual(editing, { id: order.id, number: 1, day, placedAt });
  assert.deepEqual(await getEditing(db), editing);
  assert.deepEqual(await cartSummary(db, order.id), { counts: { [half.id]: 2, [burger.id]: 1 }, qty: 3, total: 129 });
  assert.deepEqual(await cartSummary(db), { counts: {}, qty: 0, total: 0 }); // the new order is separate
  assert.deepEqual(await dayTotals(db, day), { qty: 4, revenue: 168 });

  // The customer adds a Full plate and drops one Half.
  const editedAt = cutoff + 60_000;
  await addToCart(db, veg, full, new Date(editedAt), order.id);
  assert.deepEqual(await removeFromCart(db, half.id, order.id), { itemName: 'Veg Steam Momos', variantLabel: 'Half', price: 45 });
  assert.deepEqual(await dayTotals(db, day), { qty: 4, revenue: 168 }); // still nothing changed until saved

  assert.deepEqual(await saveEdit(db, editedAt), { number: 1, qty: 3, total: 45 + 39 + 90, added: 1, removed: 1 });
  assert.equal(await getEditing(db), null);
  assert.deepEqual(await cartSummary(db, order.id), { counts: {}, qty: 0, total: 0 });

  // Same order: same number, same time, same place in the list. Only its items differ.
  const [later, edited] = await dayOrders(db, day);
  assert.equal(later.number, 2);
  assert.deepEqual([edited.id, edited.number, edited.placedAt, edited.qty, edited.total], [order.id, 1, placedAt, 3, 174]);
  assert.deepEqual(edited.lines, [
    { itemName: 'Veg Steam Momos', variantLabel: 'Half', qty: 1, amount: 45 },
    { itemName: 'Aloo Tikki Burger', variantLabel: '', qty: 1, amount: 39 },
    { itemName: 'Veg Steam Momos', variantLabel: 'Full', qty: 1, amount: 90 },
  ]);
  assert.deepEqual(await dayTotals(db, day), { qty: 4, revenue: 174 + 39 });
  assert.equal(await dayOrderCount(db, day), 2);
  assert.equal(await nextOrderNumber(db, day), 3);

  // Items that were not touched are the very same sales rows as before.
  const idsAfter = (await db.getAllAsync<{ id: string }>('SELECT id FROM sales WHERE order_id = ? AND voided = 0 ORDER BY rowid', [order.id])).map((r) => r.id);
  assert.deepEqual(idsAfter.slice(0, 2), [idsBefore[0], idsBefore[2]]);

  // Busy-hours and backup see the change: the added item counts in the hour the order was placed,
  // and the day is uploaded again with the edited order.
  const ins = await getInsights(db, day, day);
  assert.deepEqual(ins.byHour[18], { hour: 18, qty: 3, revenue: 174 });
  assert.equal(await countUnsynced(db), 2); // one removed row, one added row
  const [doc] = await buildDirtyDayDocs(db, editedAt + 1000);
  assert.deepEqual([doc.count, doc.revenue], [4, 213]);
  assert.deepEqual(
    doc.sales.filter((x) => x.orderId === order.id).map((x) => [x.name, x.label, x.orderNo]),
    [
      ['Veg Steam Momos', 'Half', 1],
      ['Aloo Tikki Burger', '', 1],
      ['Veg Steam Momos', 'Full', 1],
    ]
  );
});

test('edit order: an item added while a backup is running is not marked as sent', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-10';
  const aloo = find(menu, 'Aloo Tikki Burger');
  const order = await sell(db, aloo, aloo.variants[0], at(day, 18));

  // Backup starts: it reads the day as it is now.
  const cutoff = Date.now();
  const docs = await buildDirtyDayDocs(db, cutoff);
  assert.equal(docs[0].count, 1);

  // While it uploads, the order is edited. The new item belongs to an old order, but it was written just now.
  await startEdit(db, order.id);
  await addToCart(db, aloo, aloo.variants[0], new Date(), order.id);
  await saveEdit(db, cutoff + 5000);

  await markDaysSynced(db, [day], cutoff);
  assert.equal(await countUnsynced(db), 1);
  assert.equal((await buildDirtyDayDocs(db, cutoff + 10_000))[0].count, 2);
});

test('edit order: cancel changes nothing, and the new order being built is kept aside', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  const aloo = find(menu, 'Aloo Tikki Burger');
  const burger = aloo.variants[0];

  const first = await sell(db, veg, half, at(day, 18));
  const second = await sell(db, aloo, burger, at(day, 18, 30));

  // A new order is half built when a customer comes back to change order #1.
  await addToCart(db, aloo, burger, at(day, 19));
  await addToCart(db, aloo, burger, at(day, 19));

  await startEdit(db, first.id);
  await addToCart(db, veg, half, at(day, 19, 1), first.id);
  await addToCart(db, veg, half, at(day, 19, 1), first.id);
  // Undo takes back what was tapped during the edit before it touches the original items.
  await removeFromCart(db, undefined, first.id);
  assert.deepEqual(await cartSummary(db, first.id), { counts: { [half.id]: 2 }, qty: 2, total: 90 });
  // The new order still has its two burgers, and Clear only empties the new order.
  assert.deepEqual(await cartSummary(db), { counts: { [burger.id]: 2 }, qty: 2, total: 78 });

  // Placing the new order while the edit is open places only the new order.
  const third = await placeOrder(db, at(day, 19, 2));
  assert.deepEqual([third?.number, third?.qty, third?.total], [3, 2, 78]);
  assert.deepEqual(await cartSummary(db, first.id), { counts: { [half.id]: 2 }, qty: 2, total: 90 });

  // Cancel: order #1 is exactly as it was.
  assert.equal((await cancelEdit(db))?.number, 1);
  assert.equal(await getEditing(db), null);
  assert.equal(await cancelEdit(db), null);
  assert.equal(await saveEdit(db), null); // nothing open, nothing saved
  assert.deepEqual(
    (await dayOrders(db, day)).map((o) => [o.number, o.qty, o.total]),
    [
      [3, 2, 78],
      [2, 1, 39],
      [1, 1, 45],
    ]
  );

  // Opening the same order twice keeps the changes so far; opening another drops them.
  await startEdit(db, first.id);
  await addToCart(db, veg, half, at(day, 20), first.id);
  await startEdit(db, first.id);
  assert.equal((await cartSummary(db, first.id)).qty, 2);
  assert.equal((await startEdit(db, second.id))?.number, 2);
  assert.deepEqual(await cartSummary(db, first.id), { counts: {}, qty: 0, total: 0 });
  assert.deepEqual(await cartSummary(db, second.id), { counts: { [burger.id]: 1 }, qty: 1, total: 39 });

  // Taking every item out cannot be saved: the order stays, and the edit stays open.
  await removeFromCart(db, undefined, second.id);
  assert.equal(await saveEdit(db), null);
  assert.equal((await getEditing(db))?.id, second.id);
  assert.equal(await dayOrderCount(db, day), 3);

  // Removing the order that is open for editing ends the edit.
  await voidOrder(db, second.id);
  assert.equal(await getEditing(db), null);
  assert.equal(await startEdit(db, second.id), null);
  assert.equal(await startEdit(db, 'no-such-order'), null);
  assert.equal(await clearCart(db), 0);
});

test('upgrade: a phone on the first version keeps its sales and gains orders', async () => {
  const db = openTestDb();
  await migrate(db, 1);
  // A sale exactly as the first version of the app stored it.
  await db.runAsync(
    `INSERT INTO sales (id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, hour, voided, synced, updated_at)
     VALUES ('old1', 'aloo-tikki-burger:one', 'aloo-tikki-burger', 'Aloo Tikki Burger', '', 'Burgers', 39, ?, '2026-12-19', 18, 0, 1, ?)`,
    [at('2026-12-19', 18).getTime(), at('2026-12-19', 18).getTime()]
  );

  await migrate(db);
  await migrate(db); // a later launch must not run the upgrade twice
  const menu = await loadMenu(db);
  assert.equal(menu.length, 27);

  const aloo = find(menu, 'Aloo Tikki Burger');
  const order = await sell(db, aloo, aloo.variants[0], at('2026-12-19', 19));
  assert.equal(order.number, 1);

  // The old sale still counts as a sale, but it is not an order.
  const ins = await getInsights(db, '2026-12-19', '2026-12-19');
  assert.deepEqual([ins.qty, ins.revenue, ins.orders, ins.orderRevenue, ins.orderQty], [2, 78, 1, 39, 1]);
  assert.equal((await dayOrders(db, '2026-12-19')).length, 1);
  assert.equal(await countUnsynced(db), 1); // only the new sale needs uploading

  // A phone on the orders version (2) with a half-built order keeps it when order editing arrives (3).
  const v2 = openTestDb();
  await migrate(v2, 2);
  await v2.runAsync(
    `INSERT INTO cart (id, variant_id, item_id, item_name, variant_label, section, price, added_at)
     VALUES ('c1', 'aloo-tikki-burger:one', 'aloo-tikki-burger', 'Aloo Tikki Burger', '', 'Burgers', 39, 1)`,
    []
  );
  await migrate(v2);
  assert.deepEqual(await cartSummary(v2), { counts: { 'aloo-tikki-burger:one': 1 }, qty: 1, total: 39 });
  assert.equal((await placeOrder(v2, at('2026-12-19', 12)))?.total, 39);

  // Rolling back: the first version's own insert still works on the upgraded database.
  await db.runAsync(
    `INSERT INTO sales (id, variant_id, item_id, item_name, variant_label, section, price, sold_at, day, hour, voided, synced, updated_at)
     VALUES ('old2', 'aloo-tikki-burger:one', 'aloo-tikki-burger', 'Aloo Tikki Burger', '', 'Burgers', 39, ?, '2026-12-19', 20, 0, 0, ?)`,
    [at('2026-12-19', 20).getTime(), at('2026-12-19', 20).getTime()]
  );
  assert.deepEqual(await dayTotals(db, '2026-12-19'), { qty: 3, revenue: 117 });
});

test('insights: totals, split, best/worst, hours and days', async () => {
  const { db, menu } = await freshDb();
  const veg = find(menu, 'Veg Steam Momos');
  const chicken = find(menu, 'Chicken Burger');
  const mojito = find(menu, 'Virgin Mojito');
  const d1 = '2026-12-14'; // Monday
  const d2 = '2026-12-16';

  for (let i = 0; i < 5; i++) await sell(db, veg, variant(veg, 'Half'), at(d1, 18, i));
  for (let i = 0; i < 3; i++) await sell(db, veg, variant(veg, 'Full'), at(d1, 19, i));
  for (let i = 0; i < 2; i++) await sell(db, chicken, chicken.variants[0], at(d2, 19, i));
  await sell(db, mojito, mojito.variants[0], at(d2, 21, 0));
  // A removed order must not show up anywhere.
  const mistake = await sell(db, mojito, mojito.variants[0], at(d2, 21, 1));
  await voidOrder(db, mistake.id);

  const week = periodRange('week', d2);
  assert.deepEqual([week.from, week.to], ['2026-12-14', '2026-12-20']);
  const ins = await getInsights(db, week.from, week.to);

  const vegRevenue = 5 * 45 + 3 * 90;
  assert.equal(ins.qty, 11);
  assert.equal(ins.revenue, vegRevenue + 2 * 69 + 49);
  assert.equal(ins.activeDays, 2);
  assert.equal(ins.orders, 11); // sell() places each item as its own order
  assert.equal(ins.orderRevenue, ins.revenue);

  assert.deepEqual(ins.bySection, [
    { section: 'Momos', qty: 8, revenue: vegRevenue },
    { section: 'Burgers', qty: 2, revenue: 138 },
    { section: 'Mojito & Fries', qty: 1, revenue: 49 },
  ]);

  assert.equal(ins.byItem[0].name, 'Veg Steam Momos');
  assert.deepEqual(ins.byItem[0].variants, [
    { label: 'Half', qty: 5, revenue: 225 },
    { label: 'Full', qty: 3, revenue: 270 },
  ]);
  assert.deepEqual(
    ins.best.map((b) => [b.name, b.qty]),
    [
      ['Veg Steam Momos', 8],
      ['Chicken Burger', 2],
      ['Virgin Mojito', 1],
    ]
  );
  assert.equal(ins.unsold.length, 24);
  assert.ok(!ins.unsold.includes('Veg Steam Momos'));
  assert.deepEqual(ins.worst, []); // only three items sold, all already listed as best

  assert.equal(ins.byHour.length, 24);
  assert.deepEqual(ins.byHour[18], { hour: 18, qty: 5, revenue: 225 });
  assert.deepEqual(ins.byHour[19], { hour: 19, qty: 5, revenue: 270 + 138 });
  assert.deepEqual(ins.byHour[21], { hour: 21, qty: 1, revenue: 49 });

  assert.equal(ins.byDay.length, 7);
  assert.deepEqual(ins.byDay[0], { day: d1, qty: 8, revenue: vegRevenue });
  assert.deepEqual(ins.byDay[1], { day: '2026-12-15', qty: 0, revenue: 0 });
  assert.deepEqual(ins.byDay[2], { day: d2, qty: 3, revenue: 187 });

  // With more than five items sold, the slowest list is the low end, without repeating the best list.
  const names = ['Salted Fries', 'Peri Peri Fries', 'Cheese Fries', 'Blue Lagoon'];
  for (let n = 0; n < names.length; n++) {
    const item = find(menu, names[n]);
    for (let k = 0; k < n + 3; k++) await sell(db, item, item.variants[0], at(d2, 17, k));
  }
  const busy = await getInsights(db, week.from, week.to);
  assert.deepEqual(
    busy.best.map((b) => [b.name, b.qty]),
    [
      ['Veg Steam Momos', 8],
      ['Blue Lagoon', 6],
      ['Cheese Fries', 5],
      ['Peri Peri Fries', 4],
      ['Salted Fries', 3],
    ]
  );
  assert.deepEqual(
    busy.worst.map((w) => [w.name, w.qty]),
    [
      ['Virgin Mojito', 1],
      ['Chicken Burger', 2],
    ]
  );

  // A single-day view only sees that day.
  const one = await getInsights(db, d1, d1);
  assert.equal(one.qty, 8);
  assert.equal(one.revenue, vegRevenue);
});

test('price edits do not rewrite past sales; hidden items leave the tally', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const fries = find(menu, 'Salted Fries');
  await sell(db, fries, fries.variants[0], at(day, 17));

  await saveItem(db, {
    id: fries.id,
    name: 'Salted Fries',
    section: fries.section,
    group: fries.group,
    variants: [{ id: fries.variants[0].id, label: '', price: 65 }],
  });
  const updated = find(await loadMenu(db), 'Salted Fries');
  assert.equal(updated.variants[0].price, 65);
  await sell(db, updated, updated.variants[0], at(day, 18));
  assert.deepEqual(await dayTotals(db, day), { qty: 2, revenue: 59 + 65 });
  assert.equal(await getKv(db, KV.menuDirty), '1');

  // New Half/Full item lands in the chosen group.
  await saveItem(db, {
    name: 'Kurkure Momos',
    section: 'Momos',
    group: 'Veg Momos',
    variants: [
      { label: 'Half', price: 70 },
      { label: 'Full', price: 130 },
    ],
  });
  const withNew = await loadMenu(db);
  const kurkure = find(withNew, 'Kurkure Momos');
  assert.deepEqual(
    kurkure.variants.map((v) => [v.label, v.price]),
    [
      ['Half', 70],
      ['Full', 130],
    ]
  );
  assert.equal(groupMenu(withNew)[0].groups[0].items.length, 7);

  await setItemActive(db, kurkure.id, false);
  assert.equal((await loadMenu(db)).length, 27);
  assert.equal((await loadMenu(db, { includeInactive: true })).length, 28);

  assert.equal(validateDraft({ name: ' ', section: 'A', group: 'B', variants: [{ label: '', price: 10 }] }), 'Enter an item name.');
  assert.match(
    validateDraft({ name: 'X', section: 'A', group: 'B', variants: [{ label: 'Half', price: 0 }] }) ?? '',
    /half price/
  );
  await assert.rejects(saveItem(db, { name: 'X', section: 'A', group: 'B', variants: [{ label: '', price: -5 }] }));
});

test('sync: one document per changed day, re-sent only when it changes', async () => {
  const { db, menu } = await freshDb();
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  // Past dates: the upload cutoff is "now", so sales must not be in the future.
  const d1 = '2026-12-10';
  const d2 = '2026-12-11';

  await sell(db, veg, half, at(d1, 18));
  const later = await sell(db, veg, half, at(d1, 19));
  await sell(db, veg, variant(veg, 'Full'), at(d2, 20));
  assert.equal(await countUnsynced(db), 3);

  const cutoff = Date.now() + 1000;
  const docs = await buildDirtyDayDocs(db, cutoff);
  assert.deepEqual(
    docs.map((d) => [d.day, d.count, d.revenue]),
    [
      [d1, 2, 90],
      [d2, 1, 90],
    ]
  );
  assert.equal(docs[0].sales[0].name, 'Veg Steam Momos');
  assert.equal(docs[0].sales[0].label, 'Half');

  await markDaysSynced(
    db,
    docs.map((d) => d.day),
    cutoff
  );
  assert.equal(await countUnsynced(db), 0);
  assert.deepEqual(await buildDirtyDayDocs(db, Date.now() + 1000), []);

  // Removing an order after it was synced makes just that day dirty again,
  // and the re-sent document no longer contains its sales.
  await voidOrder(db, later.id);
  const again = await buildDirtyDayDocs(db, Date.now() + 1000);
  assert.deepEqual(
    again.map((d) => [d.day, d.count, d.revenue]),
    [[d1, 1, 45]]
  );
});

test('sync: a tap made while an upload is running is not marked as sent', async () => {
  const { db, menu } = await freshDb();
  const aloo = find(menu, 'Aloo Tikki Burger');
  const day = '2026-12-19';
  const t0 = at(day, 18).getTime();

  await sell(db, aloo, aloo.variants[0], new Date(t0));
  const cutoff = t0 + 1;
  const docs = await buildDirtyDayDocs(db, cutoff);
  await sell(db, aloo, aloo.variants[0], new Date(t0 + 5000)); // tapped mid-upload
  await markDaysSynced(
    db,
    docs.map((d) => d.day),
    cutoff
  );

  assert.equal(await countUnsynced(db), 1);
  const next = await buildDirtyDayDocs(db, t0 + 10_000);
  assert.deepEqual(
    next.map((d) => [d.day, d.count]),
    [[day, 2]]
  );
});

test('sync: signing in to a different account re-uploads everything', async () => {
  const { db, menu } = await freshDb();
  const aloo = find(menu, 'Aloo Tikki Burger');
  await sell(db, aloo, aloo.variants[0], at('2026-12-10', 18));
  await sell(db, aloo, aloo.variants[0], at('2026-12-11', 18));

  assert.equal(await resetSyncStateIfAccountChanged(db, 'user-a'), false); // first account: nothing to reset
  const cutoff = Date.now();
  await markDaysSynced(db, (await buildDirtyDayDocs(db, cutoff)).map((d) => d.day), cutoff);
  assert.equal(await countUnsynced(db), 0);

  assert.equal(await resetSyncStateIfAccountChanged(db, 'user-a'), false); // same account: flags kept
  assert.equal(await countUnsynced(db), 0);

  assert.equal(await resetSyncStateIfAccountChanged(db, 'user-b'), true);
  assert.equal(await countUnsynced(db), 2);
  assert.equal(await getKv(db, KV.menuDirty), '1');
  assert.equal((await buildDirtyDayDocs(db, Date.now())).length, 2);
});

test('restore: rebuilds a new phone from cloud documents and is safe to repeat', async () => {
  const source = await freshDb();
  const veg = find(source.menu, 'Veg Steam Momos');
  const cola = find(source.menu, 'Blue Lagoon');
  await sell(source.db, veg, variant(veg, 'Full'), at('2026-12-17', 18));
  await sell(source.db, cola, cola.variants[0], at('2026-12-18', 20));
  await sell(source.db, cola, cola.variants[0], at('2026-12-18', 21));
  // JSON round trip stands in for Firestore storage.
  const docs = JSON.parse(JSON.stringify(await buildDirtyDayDocs(source.db, Date.now() + 1000)));

  const target = await freshDb();
  const malformed = [null, { day: 'not-a-day', sales: [] }, { day: '2026-12-01', sales: [{ id: 'x' }, 'junk'] }];
  assert.equal(await applyDayDocs(target.db, [...docs, ...malformed]), 3);
  assert.equal(await applyDayDocs(target.db, docs), 0); // second restore adds nothing
  assert.equal(await countUnsynced(target.db), 0); // restored rows are not re-uploaded

  const a = await getInsights(source.db, '2026-12-01', '2026-12-31');
  const b = await getInsights(target.db, '2026-12-01', '2026-12-31');
  assert.equal(b.revenue, a.revenue);
  assert.equal(b.qty, 3);
  assert.deepEqual(b.byHour, a.byHour);
  assert.deepEqual(b.byItem, a.byItem);

  // Orders come back exactly as they were: same ids, numbers, times and items.
  assert.equal(b.orders, 3);
  assert.deepEqual(await dayOrders(target.db, '2026-12-18'), await dayOrders(source.db, '2026-12-18'));
  assert.deepEqual(
    (await dayOrders(target.db, '2026-12-18')).map((o) => o.number),
    [2, 1]
  );
  // The next order on a restored day continues the numbering.
  assert.equal(await nextOrderNumber(target.db, '2026-12-18'), 3);
});

test('sync: an order travels inside its day document; old backups restore without orders', async () => {
  const { db, menu } = await freshDb();
  const veg = find(menu, 'Veg Steam Momos');
  const aloo = find(menu, 'Aloo Tikki Burger');
  const day = '2026-12-12';

  await addToCart(db, veg, variant(veg, 'Half'), at(day, 18));
  await addToCart(db, aloo, aloo.variants[0], at(day, 18));
  const order = await placeOrder(db, at(day, 18, 1));
  // Items still in the open order are not sold yet, so they are not uploaded.
  await addToCart(db, aloo, aloo.variants[0], at(day, 18, 5));

  const [doc] = await buildDirtyDayDocs(db, Date.now() + 1000);
  assert.deepEqual([doc.count, doc.revenue], [2, 84]);
  assert.deepEqual(
    doc.sales.map((s) => [s.name, s.orderId, s.orderNo]),
    [
      ['Veg Steam Momos', order?.id, 1],
      ['Aloo Tikki Burger', order?.id, 1],
    ]
  );

  // A backup written before orders existed has no order fields.
  const oldDoc = {
    day: '2026-12-05',
    sales: [{ id: 'legacy1', variantId: 'aloo-tikki-burger:one', itemId: 'aloo-tikki-burger', name: 'Aloo Tikki Burger', label: '', section: 'Burgers', price: 39, soldAt: at('2026-12-05', 18).getTime(), hour: 18 }],
  };
  const target = await freshDb();
  assert.equal(await applyDayDocs(target.db, [oldDoc, JSON.parse(JSON.stringify(doc))]), 3);
  const ins = await getInsights(target.db, '2026-12-01', '2026-12-31');
  assert.deepEqual([ins.qty, ins.revenue, ins.orders, ins.orderRevenue, ins.orderQty], [3, 123, 1, 84, 2]);
  assert.deepEqual(await dayOrders(target.db, '2026-12-05'), []);
  // A sale without an order is uploaded without order fields (Firestore rejects undefined values).
  await target.db.runAsync("UPDATE sales SET synced = 0 WHERE id = 'legacy1'", []);
  const [legacy] = await buildDirtyDayDocs(target.db, Date.now() + 1000);
  assert.equal('orderId' in legacy.sales[0], false);
  assert.equal('orderNo' in legacy.sales[0], false);
});

test('restore: menu round-trips, and a broken cloud menu changes nothing', async () => {
  const source = await freshDb();
  await saveItem(source.db, {
    name: 'Cold Coffee',
    section: 'Mojito & Fries',
    group: 'Mojito',
    variants: [{ label: '', price: 79 }],
  });
  const hidden = find(source.menu, 'Chilli Guava');
  await setItemActive(source.db, hidden.id, false);
  const menuDoc = JSON.parse(JSON.stringify(await buildMenuDoc(source.db)));

  const target = await freshDb();
  assert.equal(await applyMenuDoc(target.db, menuDoc), 28);
  assert.deepEqual(await loadMenu(target.db, { includeInactive: true }), await loadMenu(source.db, { includeInactive: true }));
  assert.equal((await loadMenu(target.db)).length, 27); // 28 items, one hidden
  assert.equal(await getKv(target.db, KV.menuDirty), '0');

  await assert.rejects(applyMenuDoc(target.db, { items: [{ id: 1 }, null] }));
  await assert.rejects(applyMenuDoc(target.db, undefined));
  assert.equal((await loadMenu(target.db, { includeInactive: true })).length, 28);
});

test('dates and money', () => {
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');

  assert.deepEqual(periodRange('day', '2026-12-19'), { from: '2026-12-19', to: '2026-12-19', label: 'Sat, 19 Dec' });
  assert.deepEqual(periodRange('week', '2026-12-19'), { from: '2026-12-14', to: '2026-12-20', label: '14 – 20 Dec' });
  assert.deepEqual(periodRange('week', '2026-12-20'), { from: '2026-12-14', to: '2026-12-20', label: '14 – 20 Dec' }); // Sunday ends the week
  assert.deepEqual(periodRange('week', '2026-12-30'), { from: '2026-12-28', to: '2027-01-03', label: '28 Dec – 3 Jan' });
  assert.deepEqual(periodRange('month', '2026-02-10'), { from: '2026-02-01', to: '2026-02-28', label: 'February 2026' });
  assert.deepEqual(periodRange('month', '2028-02-10').to, '2028-02-29');

  assert.equal(shiftPeriod('day', '2026-12-19', -1), '2026-12-18');
  assert.equal(shiftPeriod('week', '2026-12-19', 1), '2026-12-26');
  assert.equal(shiftPeriod('month', '2026-01-31', 1), '2026-02-01');
  assert.equal(shiftPeriod('month', '2026-01-15', -1), '2025-12-01');

  assert.equal(daysInRange('2026-12-29', '2027-01-02').length, 5);
  assert.deepEqual(daysInRange('2026-12-20', '2026-12-19'), []);

  assert.deepEqual([0, 9, 12, 13, 23].map(hourLabel), ['12am', '9am', '12pm', '1pm', '11pm']);
  assert.deepEqual([0, 39, 999, 1240, 123456, 1234567].map(inr), ['₹0', '₹39', '₹999', '₹1,240', '₹1,23,456', '₹12,34,567']);
});
