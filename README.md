# Munch Metrics

Order and sales counter for a food stall. The tally screen is laid out like the printed menu: tap the items a customer wants, press **Place order**, and the next order starts. Sales are stored on the phone (SQLite) and backed up to Firebase in one batch, once in a while.

| Tally | Orders | Insights |
|---|---|---|
| ![Tally screen](docs/tally.png) | ![Orders screen](docs/orders.png) | ![Insights screen](docs/insights.png) |

Screenshots are from a browser build of this code at phone size, used for testing.

## Run it

Needs Node 20 or newer.

```bash
npm install
npx expo start
```

Scan the QR code with **Expo Go** on the phone (Expo Go must support SDK 58). The app works straight away with no Firebase setup; cloud backup shows as "Not set up" until you do the next section.

To try it in a browser instead, press `w` in that terminal or run `npx expo start --web`. Browser data is kept by the browser, separate from any phone.

```bash
npm run lint        # ESLint
npm run typecheck   # TypeScript
npm test            # data-layer tests against real SQLite (Node 22.13+)
```

## Using the app

- **Tally tab** – tap an item to add one to the order you are building; the bar at the bottom shows its number, item count and total. Momos have separate Half and Full buttons. Press and hold a button to take one back out, **Undo** removes the last tap, **Clear** empties the order. **Place order** records the sale and starts the next order.
- **Orders tab** – every order placed on a day, newest first, with its time, items and total. **Edit order** opens it on the Tally tab to add or take out items (see below). **Remove order** takes a wrong or cancelled order out of the sales.
- **Insights tab** – Day / Week / Month. Total sales, items sold, orders, average per order, split by section, busy hours, sales by day, best and slowest sellers, every item with its Half/Full split, and items not sold.
- **More tab** – cloud backup, and **Edit menu** (change prices, add items, hide items).

### Editing a placed order

![Tally screen while editing an order](docs/edit-order.png)

1. Orders tab → **Edit order**. The Tally tab opens showing that order's items, and the bar reads "Editing order #N".
2. Tap to add items, press and hold to take one out, **Undo** for the last tap.
3. **Save order** applies the changes. **Cancel** leaves the order exactly as it was.

- The order keeps its number and the time it was first placed. Added items count in that hour on Insights, not the hour of the edit.
- Nothing changes in the totals until **Save order** is pressed.
- A new order that was half built when you pressed Edit is set aside and comes back, untouched, after Save or Cancel.
- An order cannot be saved with no items. To cancel a whole order, use **Remove order**.
- Items already in the order keep the price they were sold at; items added during the edit use today's menu price.

Things worth knowing:

- Nothing counts as sold until **Place order** is pressed. The order being built is saved on the phone, so closing the app does not lose it, but it is not in the totals or the backup until it is placed.
- Order numbers start again from 1 each day. A removed order's number is not reused.
- Sales recorded before the app tracked orders still count as sales, but they do not belong to an order.
- A price change never alters past sales; each sale stores the price it was sold at.
- A day runs midnight to midnight on the phone's clock. If the stall trades past midnight, those sales count toward the next day.
- Uninstalling the app deletes the local database. Back up first.

## Cloud backup (Firebase)

1. Create a project in the Firebase console.
2. **Authentication** → Sign-in method → enable **Email/Password**.
3. **Firestore Database** → create a database in production mode.
4. Firestore → **Rules** → paste the contents of `firestore.rules` → Publish. Do this before using the app; without it either nothing syncs (locked mode) or the data is open to anyone (test mode).
5. Project settings → Your apps → add a **Web** app → copy the config values.
6. Copy `.env.example` to `.env`, fill in the six values, then restart with `npx expo start --clear`.
7. In the app: More → create an account → **Back up now**.

`.env` is git-ignored. The Firebase web config identifies the project and is not a password; the security rules are what protect the data. Each account can only read and write under `users/{its own uid}`.

### How sync works

- Every tap is written to SQLite immediately, into the order being built. Placing the order turns its items into sales with `synced = 0`.
- A backup uploads **one document per changed day** to `users/{uid}/days/{YYYY-MM-DD}`, containing that day's sales. Each sale carries its order id and number, so orders are backed up and restored with the sales. The menu goes to `users/{uid}/config/menu` when it has been edited.
- Backup runs when you press **Back up now**, and by itself when the app is opened or brought to the foreground (at most once an hour, only if something changed and you are signed in).
- Removing or editing an order later marks that day as changed, and the day's document is uploaded again with the order as it now stands.
- **Restore from cloud** adds sales that are missing on the phone. It never overwrites or deletes local sales, so it is safe to run twice. "Sales + menu" also replaces the phone's menu with the saved one.
- Offline: backup fails after 20 seconds with a message, nothing is marked as sent, and the next attempt sends it.

### Cost

Firestore's free tier is 20,000 writes and 50,000 reads per day, plus 1 GiB stored. This app uses about one write per trading day per backup, and a full restore reads one document per saved day (about 365 reads for a year). That stays in the free tier by a wide margin. Email/password sign-in is free.

Limit to know: one day is one document (max about 1 MiB), which holds roughly 3,000+ sales. The app stops with a clear message at 3,000 sales in a day instead of failing; if that ever happens, the day document needs to be split into parts in `src/sync/cloud.ts`.

## Putting it on the stall phone

Expo Go is for trying it out. For daily use, build an installable APK:

1. In `app.json`, change `android.package` (and `ios.bundleIdentifier`) from `com.example.momotally` to your own id. Do this before the first install; changing it later makes Android treat it as a different app with an empty database.
2. EAS does not upload `.env`. Add the six `EXPO_PUBLIC_FIREBASE_*` values as environment variables for the project on expo.dev (preview environment).
3. Build:

```bash
npx eas-cli@latest build -p android --profile preview
```

Install the APK from the link EAS gives you.

### Names that still say "momo tally"

The app was first called Momo Tally. The name shown on the phone is now Munch Metrics, but these were left alone on purpose:

- `slug` in `app.json` (`momo-tally`) is the Expo project the builds belong to. Change it only together with the project on expo.dev.
- `android.package`, `ios.bundleIdentifier` and the database file name `momo-tally.db` identify the installed app and its data. Changing them on a phone already in use starts it with an empty database.

### Updating and rolling back

- Installing a newer APK over the old one keeps the database.
- Before installing any update: **Back up now**, and keep the previous APK file.
- If an update misbehaves, reinstall the previous APK over it. This works as long as the update did not change the database schema. If it did (see below), uninstall, install the old APK, sign in and **Restore from cloud**.
- Schema changes go in `src/db/schema.ts` as a new `SCHEMA_V4` and an `if (version < 4 ...) { ... }` block. Never edit `SCHEMA_V1` to `SCHEMA_V3`; phones in use have already run them.
- Orders are schema version 2 and order editing is version 3. Both only add columns and a table, so an older APK reinstalled over a newer database does not lose sales. Finish or cancel any edit first: an older version does not know about edits and would show a half-finished one as part of the new order.

## Project layout

```
src/app/            screens (Expo Router)
  (tabs)/index.tsx      Tally: build an order and place it; edit a placed order
  (tabs)/orders.tsx     Orders: the day's orders, edit or remove one
  (tabs)/insights.tsx   Insights
  (tabs)/settings.tsx   More: backup + link to menu editor
  menu-editor.tsx       Edit menu
src/db/             SQLite: schema, menu seed, orders (open order, placed orders, editing), sales, insights queries
src/sync/           dayDocs.ts (SQLite <-> cloud documents), cloud.ts (Firebase calls), firebase.ts (config)
src/components/     Card, Button, BarChart, Toast
src/lib/            dates, rupee formatting
tests/              data-layer tests (menu seed, orders, upgrade, insights, sync, restore)
firestore.rules     security rules to publish in the Firebase console
```

The starting menu is in `src/db/menuSeed.ts`. It is only read on first launch; after that the menu lives in the database and is edited in the app.

## What has and has not been tested

Tested here:

- `npm run lint`, `npm run typecheck` and `npm test` pass (18 tests: menu seed and prices, building and placing orders, remove/undo/clear, removing an order, editing an order (add, remove, cancel, during a backup), upgrading a phone from earlier versions, insights maths, price-change history, sync document building, tap-during-upload, account switch, restore, old backups, menu restore).
- The Android JavaScript bundle builds with `expo export`.
- An EAS Android build with the `preview` profile completes and produces an APK.
- A browser build was driven at phone size: building orders and placing them, a tap made straight after placing, press-and-hold, undo, editing an order (add, take out, save, cancel, a reload mid-edit, a tap straight after saving, a half-built new order set aside and brought back), the Orders list and the order figures on Insights all matched.

Not tested:

- Running on a physical Android or iOS phone (haptics, keyboard behaviour, safe areas, tab bar).
- Sign-in, backup and restore against a real Firebase project. The document building and restore logic is unit-tested; the Firebase calls themselves are not.
- Installing and running the EAS-built APK on a phone.
- The **Clear** and **Remove order** confirmation dialogs. They are native dialogs that a browser build does not show; the database code behind them is unit-tested.
