# Momo Tally

Tap-to-tally sales counter for a food stall. The tally screen is laid out like the printed menu; every tap is one item sold. Sales are stored on the phone (SQLite) and backed up to Firebase in one batch, once in a while.

| Tally | Insights |
|---|---|
| ![Tally screen](docs/tally.png) | ![Insights screen](docs/insights.png) |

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

- **Tally tab** – tap an item = 1 sold. Momos have separate Half and Full buttons. Press and hold a button to remove one. **Undo** removes the last tap of the day.
- **Insights tab** – Day / Week / Month. Total sales, items sold, split by section, busy hours, sales by day, best and slowest sellers, every item with its Half/Full split, and items not sold.
- **More tab** – cloud backup, and **Edit menu** (change prices, add items, hide items).

Things worth knowing:

- There are no "orders". One tap is one item, so there is an item count but no order count.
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

- Every tap is written to SQLite immediately with `synced = 0`.
- A backup uploads **one document per changed day** to `users/{uid}/days/{YYYY-MM-DD}`, containing that day's sales. The menu goes to `users/{uid}/config/menu` when it has been edited.
- Backup runs when you press **Back up now**, and by itself when the app is opened or brought to the foreground (at most once an hour, only if something changed and you are signed in).
- Removing a sale later marks that day as changed, and the day's document is uploaded again without it.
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

### Updating and rolling back

- Installing a newer APK over the old one keeps the database.
- Before installing any update: **Back up now**, and keep the previous APK file.
- If an update misbehaves, reinstall the previous APK over it. This works as long as the update did not change the database schema. If it did (see below), uninstall, install the old APK, sign in and **Restore from cloud**.
- Schema changes go in `src/db/schema.ts` as a new `if (version < 2) { ... }` block. Never edit `SCHEMA_V1`; phones in use have already run it.

## Project layout

```
src/app/            screens (Expo Router)
  (tabs)/index.tsx      Tally
  (tabs)/insights.tsx   Insights
  (tabs)/settings.tsx   More: backup + link to menu editor
  menu-editor.tsx       Edit menu
src/db/             SQLite: schema, menu seed, sales, insights queries
src/sync/           dayDocs.ts (SQLite <-> cloud documents), cloud.ts (Firebase calls), firebase.ts (config)
src/components/     Card, Button, BarChart
src/lib/            dates, rupee formatting
tests/              data-layer tests (menu seed, tally, insights, sync, restore)
firestore.rules     security rules to publish in the Firebase console
```

The starting menu is in `src/db/menuSeed.ts`. It is only read on first launch; after that the menu lives in the database and is edited in the app.

## What has and has not been tested

Tested here:

- `npm run typecheck` and `npm test` pass (11 tests: menu seed and prices, tap/remove/undo, insights maths, price-change history, sync document building, tap-during-upload, account switch, restore, menu restore).
- The Android JavaScript bundle builds with `expo export`.
- An EAS Android build with the `preview` profile completes and produces an APK.
- A browser build was driven at phone size: taps, press-and-hold, undo, 25 rapid taps, adding an item, editing a price, and insights totals all matched.

Not tested:

- Running on a physical Android or iOS phone (haptics, keyboard behaviour, safe areas, tab bar).
- Sign-in, backup and restore against a real Firebase project. The document building and restore logic is unit-tested; the Firebase calls themselves are not.
- Installing and running the EAS-built APK on a phone.
