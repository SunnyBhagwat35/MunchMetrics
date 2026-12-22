export type BindValue = string | number | null;

/**
 * The small slice of expo-sqlite's SQLiteDatabase that the data layer uses.
 * Keeping it narrow lets the same code run against Node's sqlite in tests.
 */
export interface Db {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: BindValue[]): Promise<unknown>;
  getAllAsync<T>(sql: string, params: BindValue[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: BindValue[]): Promise<T | null>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

export interface Variant {
  id: string;
  itemId: string;
  /** "Half" / "Full", or "" for single-price items. */
  label: string;
  /** Whole rupees. */
  price: number;
  sortOrder: number;
}

export interface MenuItem {
  id: string;
  section: string;
  group: string;
  name: string;
  featured: boolean;
  sortOrder: number;
  active: boolean;
  variants: Variant[];
}

export interface MenuGroup {
  name: string;
  items: MenuItem[];
}

export interface MenuSection {
  name: string;
  featured: MenuItem[];
  groups: MenuGroup[];
}

export interface Sale {
  id: string;
  variantId: string;
  itemId: string;
  itemName: string;
  variantLabel: string;
  section: string;
  price: number;
  soldAt: number;
  day: string;
  hour: number;
  /** Order this sale belongs to. Null for sales made before orders existed. */
  orderId: string | null;
  /** Order number within its day. */
  orderNo: number | null;
}

/** One tap waiting in the order being built. */
export interface CartLine {
  id: string;
  variantId: string;
  itemId: string;
  itemName: string;
  variantLabel: string;
  section: string;
  price: number;
  addedAt: number;
}

export interface OrderLine {
  itemName: string;
  variantLabel: string;
  qty: number;
  /** Total for this line (qty x price at the time of sale). */
  amount: number;
}

/** A placed order, rebuilt from its sales rows. */
export interface Order {
  id: string;
  number: number;
  day: string;
  placedAt: number;
  qty: number;
  total: number;
  lines: OrderLine[];
}
