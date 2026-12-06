# Stock Manager JYF

Web app for tracking stock: items, stock in/out, adjustments, consumption, reorder suggestions and daily Z-reports. Built with React, TypeScript and Vite, with Firebase (Auth, Firestore, Hosting) as the backend.

Live site: https://joyful-stock-manager.web.app/ (Firebase project `joyful-stock-manager`, free Spark plan).

## Features

- **Stock list**: search, filter by status, sort. Quantities are shown in cartons/boxes/pieces when pack sizes are set.
- **Stock in / out**: recorded as transactions; enter cartons/boxes/pieces or a plain number. Stock-out can't exceed what's available.
- **Minimum stock per item**: at or below it the item shows as *Low stock* (default 5 when not set).
- **Days left**: how long current stock lasts at the average daily usage of the last 30 days.
- **Reorder list** (Dashboard): items out of stock, at or below minimum, or running out within 14 days, with a suggested order quantity covering 30 days. Downloadable as CSV.
- **Archive**: hides an item while keeping its history, so reports keep its name. Archived items can be restored.
- **Dashboard** (admin): overview, fastest-selling items, daily charts, Z-report, CSV/JSON exports.
- **Roles**: `ADMIN`, `USER`, `STOCKIN`, `STOCKOUT`, `VIEWER`. Firestore rules read the role from `user_roles/{firebaseUid}`, which the app keeps in sync with `users`.

The thresholds above are set in [src/constants.ts](src/constants.ts).

## Keeping Firestore reads low

The project is on the free plan (50k reads / 20k writes per day), so:

- Each item stores running statistics (`totalIn`, `totalOut`, `totalAdjust`, and per-day buckets for about 40 days) that are updated in the same Firestore transaction as every stock movement. The stock list, days left, reorder list and charts come from items only, without reading transaction history.
- Items come from one shared live listener, and Firestore's persistent local cache is enabled, so a page refresh doesn't re-read everything.
- Transaction queries are bounded (`limit` or date range).
- After upgrading existing data, an admin runs **Build statistics** once on the Dashboard. The button only appears while some items have no statistics.
- When the daily quota runs out, a red banner says so and shows when it resets.

## Development

Requires Node 22 or later.

```sh
npm ci
cp .env.example .env   # then fill in the values (see below)
npm run dev            # http://localhost:8080
npm test               # lint + typecheck
npm run build
```

Without a `.env` the app shows an "App is not configured" screen listing the missing variables.

### Environment variables

| Variable | Purpose |
|---|---|
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` | Firebase web app config (Firebase console > Project settings > Your apps) |
| `VITE_ADMIN_SECRET` | Password required for user-management actions |

Logging goes through [src/utils/logger.ts](src/utils/logger.ts), which is silent in production builds; ESLint rejects direct `console` calls.

## Deployment

GitHub Actions ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)):

- **Pull request**: lint, typecheck, build, then deploy a preview channel (link commented on the PR, expires after 7 days).
- **Push to `main`**: same checks, deploy to the live site, smoke test, and deploy Firestore indexes when `firestore.indexes.json` changed.
- **Manual run** (Actions > CI/CD > Run workflow): can also deploy Firestore security rules (off by default, because it overwrites the rules in the Firebase console).

Repository secrets: the seven variables above, plus `FIREBASE_SERVICE_ACCOUNT_JOYFUL_STOCK_MANAGER` (service-account JSON key with the Firebase Hosting Admin, Cloud Datastore Index Admin, Firebase Rules Admin and Service Usage Consumer roles).

## Project structure

```
src/
  App.tsx                 routing (hash routes), auth context, session timeout, quota banner
  StockPage.tsx           stock list, stock in/out, transactions
  DashboardPage.tsx       admin dashboard, reorder list, Z-report, exports
  UserManagementPage.tsx  users and roles
  components.tsx          shared UI components
  services/               Firestore access (stock, transactions, auth, live items store)
  services.ts             CSV/JSON export
  utils/                  date helpers, stock statistics, Firebase helpers, logger
```
