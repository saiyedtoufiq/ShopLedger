# ShopLedger

ShopLedger is an internal point-of-sale and ledger app for Corner Shop Kirana & Wholesale. It handles retail and wholesale orders, inventory, customer credit accounts (khata), and GST invoice reconciliation. A single Node.js and Express server serves the browser UI and JSON API.

## Run locally

Use Node.js 22.13 or later and npm. From the repository root run the following commands. For a new installation without staff accounts, run `node lib/staff.js USERNAME admin --first` before starting the server. Skip the first-account command on an upgrade. Existing staff keep their credentials.

```sh
npm ci
npm run db:migrate
node lib/staff.js USERNAME admin --first
npm start
```

Open [http://localhost:3000](http://localhost:3000). The server uses port 3000 by default and reads the `PORT` environment variable. For example, in PowerShell:

```powershell
$env:PORT = '3100'
npm start
```

## Storage

SQLite is the default. The app loads .env from the project root. Copy .env.example to .env on a fresh checkout. Existing process variables take precedence. SQLite uses data/shopledger.sqlite and requires no database password. Keep .env and database backups private.

The first startup or `npm run db:migrate` creates the tables and imports data/db.json and optional data/staff.json once. It checks the imported data and credentials inside the transaction. An existing initialized database stays authoritative. The JSON files remain as historical snapshots and subsequent edits to them have no effect.

For MySQL, stop the app, back up SQLite and create an empty dedicated database and a user with schema and data permissions on that database. Set DB_CLIENT=mysql and fill MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE, MYSQL_USER and MYSQL_PASSWORD in .env. Set MYSQL_SSL=true for a trusted TLS connection. Run the migration command, compare the counts, then start the app. The first MySQL import reads SQLITE_FILE if available and otherwise uses the legacy JSON files. The two databases do not synchronize.

### Backup and recovery

Stop all writers before copying SQLite. Save the database file with any journal and WAL companions in a protected directory. To restore, copy the backup to a fresh location, point SQLITE_FILE to that file, run the migration command and verify historical invoices, inventory, balances, staff access and ID counters before accepting sales. For MySQL use a consistent native backup and restore into a separate database before changing MYSQL_DATABASE. Admin exports omit staff hashes and cannot restore accounts.

To roll back before new sales, restore the previous .env and database backup with the corresponding application version. If transactions have already been recorded, reconcile those transactions before switching back. Never delete the active database to rerun migration. Use a disposable copy for write tests.

The Sequelize repositories in lib/repositories share one transaction per business operation. Single-record invoice lookups use the order primary key. Historical line items and pricing details stay attached to their original order. Sessions are local to the running server.

## Staff setup

After setting up the first administrator, sign in and open **Staff → Add staff** to create a cashier, manager, or administrator account. Enter a username, select the role, and set an 8 to 12 character password. Each new account appears in the staff list, and its creation is recorded in Activity.

The local command prompts twice for a hidden password of 8 to 12 characters. Run it again with a different username and the role cashier, manager or admin to add another person. Running it for an existing username resets that password and role and invalidates prior sessions. Restrict filesystem access to the server operator. The staff table stores salted password hashes and is excluded from administrator exports. Use HTTPS behind a trusted proxy with SHOPLEDGER_HTTPS=1 for network use. Direct HTTP is for local testing.

Cashiers and managers can take orders, complete reservations, check UPI payments, and use Order History and its invoices. For a credit sale, checkout lists active customer accounts. The Khata ledger and settlement actions require their own permission.

Administrators can open **Staff → Role permissions** and save the extra areas available to managers. Choose order management, Customer Khata, Inventory and GST, Daily Closing, Activity, and Shop Summary independently. Upgraded stores start with all six manager options enabled. A saved change applies to subsequent requests from existing manager sessions and is recorded in Activity. Managers' navigation updates on sign-in, when their window regains focus, or when the server denies an action after a permission change.

Staff administration, full exports, and refund approval and rejection are administrator-only. An administrator other than the refund submitter must verify the evidence before approval. Sessions expire after eight hours or a server restart.

See the [refund workflow](docs/API.md#refund-verification) for manual verification and isolated Razorpay testing. No live funds are transferred by this app.

## Workflows

| Area | What you can do |
| --- | --- |
| New Order (POS) | Add products and review the cart, enter customer details, then record cash or khata or open the UPI QR. Optional email and phone are saved with the order. |
| Order History | Search by ID, customer or coupon. Filter by status and inclusive dates. Complete reservations, cancel orders, or record external UPI refunds. See the [order workflow](docs/API.md#reservations-and-full-cancellations). |
| Customer Khata | Manage accounts, settle outstanding balances including archived accounts, and print or download [dated statements](docs/API.md#customer-accounts-and-statements). |
| Activity | Managers and administrators can search by actor, action, record and inclusive Indian dates. |
| Daily closing | Check cash counts and compare payment references against the daily statement. |
| Inventory & GST Audit | Compare physical, reserved, and sellable stock. Compare stored order totals with recalculated invoice figures. |

Shop details, GST settings, and coupon definitions live in `config.js`. The page header and preset coupon chips also have display values in `public/index.html`.

## Project layout

| Path | Role |
| --- | --- |
| `server.js` | Express entry point, static files, API mounting, and the printable invoice route |
| `routes/` | Product, order, customer, report, pricing preview, and export endpoints |
| `lib/` | Sequelize repositories, inventory, orders, ledger, pricing, tax, coupons, dates, invoices, and reports |
| `public/` | HTML, CSS, and vanilla JavaScript served directly by Express |
| `data/shopledger.sqlite` | Default SQLite database |

## Release verification

Run the following commands from a clean installation. The first two use disposable data. The last one requires an existing SQLite database and opens the source read-only. The recovery check requires the built-in SQLite backup API. Node 22.23.0 was tested.

```sh
npm test
npm run test:browser
npm run test:recovery -- data/shopledger.sqlite
```

The browser suite uses installed Edge by default. Set CHROME_PATH to a Chromium executable to override it. Keep development dependencies installed for the browser suite. The suite simulates UPI and does not need provider credentials.

Follow the [rollout checklist](docs/ROLLOUT.md) for keyboard and screen-reader verification, restored-data checks and the provider-backed UPI test. Only a separate synthetic store with sandbox enabled, Razorpay test keys and a webhook secret can issue test QR codes. Keep live payments disabled.

## Development

The browser assets require no build step. Run `node --check <file.js>` on changed JavaScript and use the relevant smoke checks in [AGENTS.md](AGENTS.md). Run `npm test` for disposable SQLite tests. For a separate local MySQL test instance set SHOPLEDGER_TEST_MYSQL=1, TEST_MYSQL_PORT, TEST_MYSQL_USER and TEST_MYSQL_PASSWORD. The suite creates and drops a randomly named test database.

- [API reference](docs/API.md)
- [Project review and known issues](docs/REVIEW.md)
