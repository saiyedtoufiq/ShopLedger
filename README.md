# ShopLedger

ShopLedger is an internal point-of-sale and ledger app for Corner Shop Kirana & Wholesale. It handles retail and wholesale orders, inventory, customer credit accounts (khata), and GST invoice reconciliation. A single Node.js and Express server serves the browser UI and JSON API.

## Run locally

Install Node.js and npm, then run these commands from the repository root.

```sh
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). The server uses port 3000 by default and reads the `PORT` environment variable. For example, in PowerShell:

```powershell
$env:PORT = '3100'
npm start
```

The bundled `data/db.json` is the active data file. The app reads and writes this file directly. Use a disposable copy of the project for order, cancellation, and settlement testing. Run a single server process per data file and keep this version on a trusted machine or network. Most routes have no authentication, and the export endpoint returns the entire store.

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
