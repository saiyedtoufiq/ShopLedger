# ShopLedger repository guide

## Start and verify

- From the repository root, run `npm install` and `npm start`. The default URL is `http://localhost:3000`. Set `PORT` to use another port.
- Use `node --check <file.js>` for JavaScript syntax checks. Run `npm test` for disposable regression tests. See README.md for browser and recovery checks.
- Use a disposable copy of the repository for checks that create or cancel an order or record a settlement. The store path is relative to `lib/store.js`, so changing the working directory alone still targets the original file.
- For read-only HTTP smoke checks, load `/`, `/api/products`, `/api/customers`, `/api/orders`, and `/api/reports/dashboard`.
- For billing changes, compare cart preview, saved order, printable invoice, and GST reconciliation. Include mixed HSN rates and a capped coupon when relevant. For stock or khata changes, check persisted quantity and balance changes after creation, cancellation, and settlement. For date changes, include orders across month and year boundaries.

## Working in the codebase

- The backend uses CommonJS modules. Keep request handling in `routes/` and reuse the relevant business logic in `lib/`. The app exported by `server.js` can listen on an ephemeral port for HTTP checks.
- The browser loads `public/index.html`, `public/css/style.css`, and `public/js/app.js` directly. Keep DOM IDs, browser handlers, and API contracts aligned when changing a screen.
- Checkout and cart preview share `lib/pricing.js`. Printable invoices and reconciliation share `lib/invoice.js`. Check both paths before changing how prices, GST, discounts, or rounding are calculated. Preserve historical order records unless the task calls for a data correction.
- Treat `data/db.json` as mutable application data. Preserve the collections, ID counters, and compatibility with existing records when making storage changes. Review the data file diff after checks to catch accidental writes.
- Keep shop and coupon settings in `config.js` and check `public/index.html` for matching display text. Use synthetic values in examples and leave admin credentials and customer records out of documentation.
- See [docs/API.md](docs/API.md) for routes and payloads and [docs/REVIEW.md](docs/REVIEW.md) for existing behavior that may affect verification.
