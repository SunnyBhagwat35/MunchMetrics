import { newId } from '../lib/format';
import { KV, setKv } from './kv';
import type { Db, MenuItem, MenuSection, Variant } from './types';

interface ItemRow {
  id: string;
  section: string;
  grp: string;
  name: string;
  featured: number;
  sort_order: number;
  active: number;
}

interface VariantRow {
  id: string;
  item_id: string;
  label: string;
  price: number;
  sort_order: number;
}

export async function loadMenu(db: Db, opts: { includeInactive?: boolean } = {}): Promise<MenuItem[]> {
  const where = opts.includeInactive ? '' : 'WHERE active = 1';
  const [itemRows, variantRows] = await Promise.all([
    db.getAllAsync<ItemRow>(`SELECT * FROM items ${where} ORDER BY sort_order, name`, []),
    db.getAllAsync<VariantRow>('SELECT * FROM variants ORDER BY sort_order, label', []),
  ]);

  const byItem = new Map<string, Variant[]>();
  for (const v of variantRows) {
    const list = byItem.get(v.item_id) ?? [];
    list.push({ id: v.id, itemId: v.item_id, label: v.label, price: v.price, sortOrder: v.sort_order });
    byItem.set(v.item_id, list);
  }

  return itemRows
    .map((r) => ({
      id: r.id,
      section: r.section,
      group: r.grp,
      name: r.name,
      featured: r.featured === 1,
      sortOrder: r.sort_order,
      active: r.active === 1,
      variants: byItem.get(r.id) ?? [],
    }))
    .filter((item) => item.variants.length > 0);
}

/** Sections and groups appear in the order their first item appears. */
export function groupMenu(items: MenuItem[], opts: { splitFeatured?: boolean } = {}): MenuSection[] {
  const splitFeatured = opts.splitFeatured ?? true;
  const sections: MenuSection[] = [];
  for (const item of items) {
    let section = sections.find((s) => s.name === item.section);
    if (!section) {
      section = { name: item.section, featured: [], groups: [] };
      sections.push(section);
    }
    if (splitFeatured && item.featured) {
      section.featured.push(item);
      continue;
    }
    let group = section.groups.find((g) => g.name === item.group);
    if (!group) {
      group = { name: item.group, items: [] };
      section.groups.push(group);
    }
    group.items.push(item);
  }
  return sections;
}

export interface VariantDraft {
  id?: string;
  label: string;
  price: number;
}

export interface ItemDraft {
  id?: string;
  section: string;
  group: string;
  name: string;
  variants: VariantDraft[];
}

/** Returns a message for the first problem found, or null if the draft is fine. */
export function validateDraft(draft: ItemDraft): string | null {
  if (!draft.name.trim()) return 'Enter an item name.';
  if (!draft.section.trim()) return 'Choose or enter a section.';
  if (!draft.group.trim()) return 'Choose or enter a group.';
  if (draft.variants.length === 0) return 'Add at least one price.';
  for (const v of draft.variants) {
    if (!Number.isInteger(v.price) || v.price <= 0 || v.price > 100000) {
      return `Enter a valid ${v.label ? `${v.label.toLowerCase()} ` : ''}price in whole rupees.`;
    }
  }
  return null;
}

/** Insert a new item, or update name/section/group/prices of an existing one. */
export async function saveItem(db: Db, draft: ItemDraft): Promise<string> {
  const problem = validateDraft(draft);
  if (problem) throw new Error(problem);

  const id = draft.id ?? newId('it_');
  const name = draft.name.trim();
  const section = draft.section.trim();
  const group = draft.group.trim();

  await db.withTransactionAsync(async () => {
    if (draft.id) {
      await db.runAsync('UPDATE items SET name = ?, section = ?, grp = ? WHERE id = ?', [name, section, group, id]);
    } else {
      const row = await db.getFirstAsync<{ next: number }>(
        'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM items',
        []
      );
      await db.runAsync(
        'INSERT INTO items (id, section, grp, name, featured, sort_order, active) VALUES (?, ?, ?, ?, 0, ?, 1)',
        [id, section, group, name, row?.next ?? 0]
      );
    }
    for (let i = 0; i < draft.variants.length; i++) {
      const v = draft.variants[i];
      if (v.id) {
        await db.runAsync('UPDATE variants SET price = ? WHERE id = ? AND item_id = ?', [v.price, v.id, id]);
      } else {
        await db.runAsync('INSERT INTO variants (id, item_id, label, price, sort_order) VALUES (?, ?, ?, ?, ?)', [
          newId('v_'),
          id,
          v.label,
          v.price,
          i,
        ]);
      }
    }
    await setKv(db, KV.menuDirty, '1');
  });
  return id;
}

/** Hidden items disappear from the tally screen; their past sales are kept. */
export async function setItemActive(db: Db, itemId: string, active: boolean): Promise<void> {
  await db.runAsync('UPDATE items SET active = ? WHERE id = ?', [active ? 1 : 0, itemId]);
  await setKv(db, KV.menuDirty, '1');
}
