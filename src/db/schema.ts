import { MENU_SEED } from './menuSeed';
import type { Db } from './types';

// Schema version lives in PRAGMA user_version. To change the schema later, add
// an `if (version < 2) { ... }` block below; never edit SCHEMA_V1 after release,
// because existing phones have already run it.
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

/** Runs once per app start (SQLiteProvider onInit). Safe to call repeatedly. */
export async function migrate(db: Db): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const version = row?.user_version ?? 0;

  if (version < 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(SCHEMA_V1);
      await seedMenu(db);
      await db.execAsync('PRAGMA user_version = 1');
    });
  }
}
