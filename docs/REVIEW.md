# ShopLedger project review

This review covers the Express entry point and routes, business logic, browser UI and styles, configuration, and bundled JSON data. The issues below describe the current implementation.

## Billing and inventory

| Finding | Impact and code reference |
| --- | --- |
| Invoice and ledger totals diverge | The bundled data has **7 mismatches across 8 orders**, with ₹612.01 in summed absolute invoice-total differences. Checkout selects GST by HSN and applies discounts before tax. The invoice typically falls back to the default GST rate for lines without an explicit rate and computes percentage coupons on the tax-inclusive amount without applying checkout caps. Review stored totals and the intended invoice policy before changing either calculation. [Checkout pricing](../lib/pricing.js) · [Invoice calculations](../lib/invoice.js#L15) · [Reconciliation](../lib/reports.js#L60) |
| Cancellation leaves physical stock depleted | Checkout deducts physical stock using order line `id`. Cancellation looks up `productId` and adjusts reserved stock. With the current line format, a successful cancellation reverses the khata debit for a khata order but leaves the physical quantity deducted. [Stock changes](../lib/inventory.js#L39) · [Cancellation](../lib/orders.js#L34) |
| Checkout handles the stock boundary and repeated lines inconsistently | A quantity equal to the displayed sellable count is rejected. The stock check also evaluates each line independently, so repeated lines for one SKU can pass checks individually while exceeding available stock in aggregate. [Stock check](../lib/inventory.js#L23) · [Order input](../routes/orders.js#L30) |
| Browser settlements can corrupt numeric totals | The browser passes a string amount. The ledger adds it directly to `totalSettled`, which can concatenate the values and produce an incorrect balance even though the settlement entry contains a number. [Browser submission](../public/js/app.js#L549) · [Ledger update](../lib/ledger.js#L62) |
| Date filters and sorting can be wrong across months or years | The code compares `DD/MM/YYYY` strings, which put the day ahead of the month and year. Sort and filter using a chronological key while preserving the stored display format. [Order filtering and sorting](../lib/orders.js#L76) · [Date utilities](../lib/dates.js#L14) |

## Access and reliability

- **Access control.** Order and customer routes expose data and allow writes without authentication. The full-store export uses a hard-coded shared key passed in the query string. Keep this build on a trusted machine or network. Use authenticated, authorized access and a managed credential before wider deployment. [Server routes](../server.js#L19) · [Export handler](../routes/reports.js#L61)
- **Browser output.** Several views interpolate saved or user-entered values into `innerHTML`. Render these values as text using safe DOM APIs and validate values used in attributes. [Browser rendering](../public/js/app.js#L253)
- **Persistence.** Each mutation rewrites the JSON file in place. An interrupted write can leave invalid JSON, and multiple processes using the same file can overwrite each other's changes. Use a single process per store and back up the file before testing or maintenance. [Store implementation](../lib/store.js#L17)
- **Request handling.** Cart preview responses can arrive out of order, and the browser helpers provide no feedback for network errors. This can leave stale totals or make a failed action appear to have no result. [HTTP helpers](../public/js/app.js#L6) · [Cart preview](../public/js/app.js#L163)

## Verification

JavaScript syntax checks and HTTP smoke checks passed on Node.js 22 with Express 4.22.3 and body-parser 1.20.9. The checks covered static asset delivery, catalog and report reads, pricing preview, khata checkout, printable invoice delivery, cancellation, and settlement in a temporary copy of the project. The checks confirmed the stock boundary, cancellation, settlement type, date sorting, and bundled reconciliation findings above. The UI was reviewed from source.

The project has no automated test suite or dependency lockfile. The `npm test` script is a placeholder. [Package manifest](../package.json)
