import { MENU_SEED } from './menuSeed';
import type { Db } from './types';

// Schema version lives in PRAGMA user_version. To change the schema later, add
// a SCHEMA_V4 and an `if (version < 4 ...) { ... }` block in migrate(); never edit
// a released SCHEMA_Vn, because existing phones have already run it.
const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY NOT NULL,
  section TEXT NOT NULL,
  grp TEXT NOT NULL,
  name TEXT NOT NULL,
  featured INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS variants (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_variants_item ON variants(item_id);
-- One row per tap. Name, section and price are copied in at the moment of sale
-- so later menu edits never change past sales.
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY NOT NULL,
  variant_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  variant_label TEXT NOT NULL DEFAULT '',
  section TEXT NOT NULL,
  price INTEGER NOT NULL,
  sold_at INTEGER NOT NULL,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL,
  voided INTEGER NOT NULL DEFAULT 0,
  synced INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_day ON sales(day);
CREATE INDEX IF NOT EXISTS idx_sales_synced ON sales(synced);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT
);
`;

// Version 2: orders. Items tapped on the Tally screen wait in `cart` until
// "Place order" turns them into sales rows that share an order_id. Sales made
// before this version keep order_id NULL: they count as sales, not as orders.
const SCHEMA_V2 = `
ALTER TABLE sales ADD COLUMN order_id TEXT;
-- Order number within its day (1, 2, 3 ...), shown as "Order #3".
ALTER TABLE sales ADD COLUMN order_no INTEGER;
CREATE INDEX IF NOT EXISTS idx_sales_order ON sales(order_id);
-- The order being built right now: one row per tap. Never synced.
CREATE TABLE IF NOT EXISTS cart (
  id TEXT PRIMARY KEY NOT NULL,
  variant_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  variant_label TEXT NOT NULL DEFAULT '',
  section TEXT NOT NULL,
  price INTEGER NOT NULL,
  added_at INTEGER NOT NULL
);
`;

// Version 3: editing a placed order. While an order is being edited, a copy of its
// items sits in `cart` marked with that order's id, next to (not mixed with) the
// new order being built, whose rows keep edit_order_id NULL.
const SCHEMA_V3 = `
ALTER TABLE cart ADD COLUMN edit_order_id TEXT;
-- The sale a copied row came from. NULL for items added during the edit.
ALTER TABLE cart ADD COLUMN sale_id TEXT;
`;

export const SCHEMA_VERSION = 3;

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

async function seedMenu(db: Db): Promise<void> {
  let order = 0;
  for (const group of MENU_SEED) {
    for (const item of group.items) {
      const id = slug(item.name);
      await db.runAsync(
        'INSERT OR IGNORE INTO items (id, section, grp, name, featured, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        [id, group.section, group.group, item.name, item.featured ? 1 : 0, order++]
      );
      const variants =
        item.half != null && item.full != null
          ? [
              { key: 'half', label: 'Half', price: item.half },
              { key: 'full', label: 'Full', price: item.full },
            ]
          : [{ key: 'one', label: '', price: item.price ?? 0 }];
      for (let i = 0; i < variants.length; i++) {
        const v = variants[i];
        await db.runAsync(
          'INSERT OR IGNORE INTO variants (id, item_id, label, price, sort_order) VALUES (?, ?, ?, ?, ?)',
          [`${id}:${v.key}`, id, v.label, v.price, i]
        );
      }
    }
  }
}

/**
 * Runs once per app start (SQLiteProvider onInit). Safe to call repeatedly.
 * `target` exists so tests can stop at an older version and then upgrade.
 */
export async function migrate(db: Db, target: number = SCHEMA_VERSION): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const version = row?.user_version ?? 0;

  if (version < 1 && target >= 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(SCHEMA_V1);
      await seedMenu(db);
      await db.execAsync('PRAGMA user_version = 1');
    });
  }

  if (version < 2 && target >= 2) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(SCHEMA_V2);
      await db.execAsync('PRAGMA user_version = 2');
    });
  }

  if (version < 3 && target >= 3) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(SCHEMA_V3);
      await db.execAsync('PRAGMA user_version = 3');
    });
  }
}
