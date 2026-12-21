import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getInsights } from '../src/db/insights';
import { getKv, KV } from '../src/db/kv';
import { groupMenu, loadMenu, saveItem, setItemActive, validateDraft } from '../src/db/menu';
import { dayCounts, dayTotals, recordSale, voidLastSale } from '../src/db/sales';
import { migrate } from '../src/db/schema';
import type { Db, MenuItem } from '../src/db/types';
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

test('taps are counted and can be removed', async () => {
  const { db, menu } = await freshDb();
  const day = '2026-12-19';
  const veg = find(menu, 'Veg Steam Momos');
  const half = variant(veg, 'Half');
  const full = variant(veg, 'Full');
  const aloo = find(menu, 'Aloo Tikki Burger');

  await recordSale(db, veg, half, at(day, 18, 5));
  await recordSale(db, veg, half, at(day, 18, 6));
  await recordSale(db, veg, full, at(day, 19, 0));
  await recordSale(db, aloo, aloo.variants[0], at(day, 19, 30));

  assert.deepEqual(await dayCounts(db, day), { [half.id]: 2, [full.id]: 1, [aloo.variants[0].id]: 1 });
  assert.deepEqual(await dayTotals(db, day), { qty: 4, revenue: 45 + 45 + 90 + 39 });

  // Long-press on Half removes one Half, not the latest sale overall.
  const removed = await voidLastSale(db, day, half.id);
  assert.equal(removed?.itemName, 'Veg Steam Momos');
  assert.equal(removed?.variantLabel, 'Half');
  assert.equal((await dayCounts(db, day))[half.id], 1);

  // Undo removes the latest sale of the day (the burger).
  const undone = await voidLastSale(db, day);
  assert.equal(undone?.itemName, 'Aloo Tikki Burger');
  assert.deepEqual(await dayTotals(db, day), { qty: 2, revenue: 45 + 90 });

  // Nothing to remove on another day or for an untouched button.
  assert.equal(await voidLastSale(db, '2026-12-18'), null);
  assert.equal(await voidLastSale(db, day, aloo.variants[0].id), null);
});

test('insights: totals, split, best/worst, hours and days', async () => {
  const { db, menu } = await freshDb();
  const veg = find(menu, 'Veg Steam Momos');
  const chicken = find(menu, 'Chicken Burger');
  const mojito = find(menu, 'Virgin Mojito');
  const d1 = '2026-12-14'; // Monday
  const d2 = '2026-12-16';

  for (let i = 0; i < 5; i++) await recordSale(db, veg, variant(veg, 'Half'), at(d1, 18, i));
  for (let i = 0; i < 3; i++) await recordSale(db, veg, variant(veg, 'Full'), at(d1, 19, i));
  for (let i = 0; i < 2; i++) await recordSale(db, chicken, chicken.variants[0], at(d2, 19, i));
  await recordSale(db, mojito, mojito.variants[0], at(d2, 21, 0));
  // A removed tap must not show up anywhere.
  await recordSale(db, mojito, mojito.variants[0], at(d2, 21, 1));
  await voidLastSale(db, d2);

  const week = periodRange('week', d2);
  assert.deepEqual([week.from, week.to], ['2026-12-14', '2026-12-20']);
  const ins = await getInsights(db, week.from, week.to);

  const vegRevenue = 5 * 45 + 3 * 90;
  assert.equal(ins.qty, 11);
  assert.equal(ins.revenue, vegRevenue + 2 * 69 + 49);
  assert.equal(ins.activeDays, 2);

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
    for (let k = 0; k < n + 3; k++) await recordSale(db, item, item.variants[0], at(d2, 17, k));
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
  await recordSale(db, fries, fries.variants[0], at(day, 17));

  await saveItem(db, {
    id: fries.id,
    name: 'Salted Fries',
    section: fries.section,
    group: fries.group,
    variants: [{ id: fries.variants[0].id, label: '', price: 65 }],
  });
  const updated = find(await loadMenu(db), 'Salted Fries');
  assert.equal(updated.variants[0].price, 65);
  await recordSale(db, updated, updated.variants[0], at(day, 18));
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

  await recordSale(db, veg, half, at(d1, 18));
  await recordSale(db, veg, half, at(d1, 19));
  await recordSale(db, veg, variant(veg, 'Full'), at(d2, 20));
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

  // Removing a sale after it was synced makes just that day dirty again,
  // and the re-sent document no longer contains the removed sale.
  await voidLastSale(db, d1);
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

  await recordSale(db, aloo, aloo.variants[0], new Date(t0));
  const cutoff = t0 + 1;
  const docs = await buildDirtyDayDocs(db, cutoff);
  await recordSale(db, aloo, aloo.variants[0], new Date(t0 + 5000)); // tapped mid-upload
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
  await recordSale(db, aloo, aloo.variants[0], at('2026-12-10', 18));
  await recordSale(db, aloo, aloo.variants[0], at('2026-12-11', 18));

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
  await recordSale(source.db, veg, variant(veg, 'Full'), at('2026-12-17', 18));
  await recordSale(source.db, cola, cola.variants[0], at('2026-12-18', 20));
  await recordSale(source.db, cola, cola.variants[0], at('2026-12-18', 21));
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
