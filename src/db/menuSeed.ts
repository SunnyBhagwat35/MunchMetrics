// Starting menu, copied from the printed menu card. After first launch the menu
// lives in SQLite and is edited in the app (More > Edit menu), not here.

export interface SeedItem {
  name: string;
  /** Single-price item. */
  price?: number;
  /** Half / Full item. */
  half?: number;
  full?: number;
  featured?: boolean;
}

export interface SeedGroup {
  section: string;
  group: string;
  items: SeedItem[];
}

export const MENU_SEED: SeedGroup[] = [
  {
    section: 'Momos',
    group: 'Veg Momos',
    items: [
      { name: 'Veg Steam Momos', half: 45, full: 90 },
      { name: 'Fried Veg Momos', half: 50, full: 100 },
      { name: 'Steam Cheese Chilli', half: 70, full: 135 },
      { name: 'Fried Cheese Chilli', half: 75, full: 145 },
      { name: 'Steam Paneer Achari', half: 60, full: 120 },
      { name: 'Fried Paneer Achari', half: 65, full: 130 },
    ],
  },
  {
    section: 'Momos',
    group: 'Non-Veg Momos',
    items: [
      { name: 'Ch. Steam Momos', half: 55, full: 110 },
      { name: 'Ch. Fried Momos', half: 60, full: 120 },
      { name: 'Steam Ch. Cheese', half: 75, full: 150 },
      { name: 'Fried Ch. Cheese', half: 80, full: 160 },
      { name: 'Steam Ch. Peri Peri', half: 75, full: 150 },
      { name: 'Fried Ch. Peri Peri', half: 80, full: 160 },
    ],
  },
  {
    section: 'Burgers',
    group: 'Veg Burgers',
    items: [
      { name: 'Aloo Tikki Burger', price: 39, featured: true },
      { name: 'Veg Burger', price: 59 },
      { name: 'Veg Cheese Burger', price: 75 },
      { name: 'Nachos Cheese Bur.', price: 99 },
    ],
  },
  {
    section: 'Burgers',
    group: 'Non-Veg Burgers',
    items: [
      { name: 'Chicken Burger', price: 69 },
      { name: 'Chicken Cheese Bur.', price: 89 },
      { name: 'Chicken Nachos Bur.', price: 109 },
    ],
  },
  {
    section: 'Mojito & Fries',
    group: 'Mojito',
    items: [
      { name: 'Virgin Mojito', price: 49 },
      { name: 'Blue Lagoon', price: 49 },
      { name: 'Chilli Guava', price: 49 },
    ],
  },
  {
    section: 'Mojito & Fries',
    group: 'Fries',
    items: [
      { name: 'Salted Fries', price: 59 },
      { name: 'Peri Peri Fries', price: 69 },
      { name: 'Cheese Fries', price: 89 },
      { name: 'Veg Loaded Fries Bowl', price: 109 },
      { name: 'Non-Veg Loaded Fries Bowl', price: 129 },
    ],
  },
];
