# ShopLedger

ShopLedger is an internal point-of-sale and ledger app for Corner Shop Kirana & Wholesale. It handles retail and wholesale orders, inventory, customer credit accounts (khata), and GST invoice reconciliation. A single Node.js and Express server serves the browser UI and JSON API.

## Run locally

Use Node.js 22 and npm. From the repository root, replace USERNAME with your own account name and run these commands on first setup.

```sh
npm install
node lib/staff.js USERNAME admin
npm start
```

Open [http://localhost:3000](http://localhost:3000). The server uses port 3000 by default and reads the `PORT` environment variable. For example, in PowerShell:

```powershell
$env:PORT = '3100'
npm start
```

The bundled `data/db.json` is the active data file. The app reads and writes this file directly. Use a disposable copy of the project for order, cancellation, and settlement testing. Run a single server process per data file and keep this version on a trusted machine or network. Sign-in is required for business data and printable invoices. Only administrators can export the store.

## Staff setup

The local command prompts twice for a hidden password of 8 to 12 characters. Run it again with a different username and the role cashier, manager or admin to add another person. Running it for an existing username resets that password and role and invalidates prior sessions. Restrict filesystem access to the server operator. Keep data/staff.json private and separate from store exports. Use HTTPS behind a trusted proxy with SHOPLEDGER_HTTPS=1 for network use. Direct HTTP is for local testing.

Cashiers can create and complete orders, view invoices, reports and accounts, and record settlements. Managers can also cancel orders and submit external refund evidence. An administrator other than the submitter must verify that evidence before approval. Set up two separate staff accounts for that workflow. Sessions expire after eight hours or a server restart.

See the [refund workflow](docs/API.md#refund-verification) for manual verification and isolated Razorpay testing. No live funds are transferred by this app.

## Workflows

| Area | What you can do |
| --- | --- |
| New Order (POS) | Find products by name, SKU, category, or HSN. Add quantities, preview discounts and GST, and record cash, UPI, or khata sales. |
| Order History | Search by ID, customer or coupon. Filter by status and inclusive dates. Complete reservations, cancel orders, or record external UPI refunds. See the [order workflow](docs/API.md#reservations-and-full-cancellations). |
| Customer Khata | View credit balances and record cash, UPI, or bank-transfer settlements. |
| Inventory & GST Audit | Compare physical, reserved, and sellable stock. Compare stored order totals with recalculated invoice figures. |

Shop details, GST settings, and coupon definitions live in `config.js`. The page header and preset coupon chips also have display values in `public/index.html`.

## Project layout

| Path | Role |
| --- | --- |
| `server.js` | Express entry point, static files, API mounting, and the printable invoice route |
| `routes/` | Product, order, customer, report, pricing preview, and export endpoints |
| `lib/` | JSON persistence, inventory, orders, ledger, pricing, tax, coupons, dates, invoices, and reports |
| `public/` | HTML, CSS, and vanilla JavaScript served directly by Express |
| `data/db.json` | Products, customers, orders, settlements, audit entries, and ID counters |

## Development

The browser assets require no build step. Run `node --check <file.js>` on changed JavaScript and use the relevant smoke checks in [AGENTS.md](AGENTS.md). The current `npm test` script is a placeholder that exits with an error.

- [API reference](docs/API.md)
- [Project review and known issues](docs/REVIEW.md)
