# ShopLedger API

The API is served by the same Express app as the browser UI. Send JSON request bodies with `Content-Type: application/json`. Amounts are in Indian rupees. The server resolves submitted product IDs against its catalog and supplies prices.

## Staff sessions

Use POST /api/login with JSON fields name and password. Keep the returned HttpOnly session cookie for API and invoice requests. GET /api/session returns name, role, expiresAt in epoch milliseconds, sandbox availability, and the effective permissions array. POST /api/logout with an empty JSON object invalidates the cookie. Missing or expired sessions return 401. Insufficient permissions return 403. Login attempts are limited to ten per IP in one minute until success. Administrators can create staff accounts in the app. Use the [local setup command](../README.md#staff-setup) for initial administrator setup and password resets.

All roles have the fixed sales and order history permissions. These cover checkout, active product and customer pickers, completing orders, UPI status, and printable invoices. Customer Khata, inventory and GST, daily closing, activity, shop summary, and order management are separate manager permissions that an administrator can configure. Order management permits cancellation, returns and refund submission. Only administrators can edit role permissions, export the store, or approve or reject refunds. The server takes actor names from sessions.

## Disposable release exercise

Run `npm run test:browser` to exercise the UI against a temporary loopback instance. The following example uses its synthetic products and account. Use a signed-in manager session. Keep cookies and test secrets out of logs.

1. Send `{"items":[{"id":1,"qty":1},{"id":2,"qty":1}],"coupon":"SAVE10"}` to `POST /api/pricing/preview`. With ₹1,300 rice and ₹700 tea, the discount should reach the ₹150 cap.
2. Add `"paymentMode":"khata","customerId":1` to that object and send it to `POST /api/orders` with a unique Idempotency-Key. Reuse the same key and unchanged payload only when retrying that checkout. Expect 201. Use the returned ID for `GET /orders/:id/invoice` and compare the total with the preview and `GET /api/reports/gst-reconciliation`.
3. Send `{"amount":"50.00","mode":"cash"}` to `POST /api/customers/1/settle` with a separate unique Idempotency-Key. Expect 201. Send `{"reason":"Training reversal"}` to `POST /api/orders/:id/cancel`. Verify the original stock, ₹50 account credit and a single reversal.
4. Check `GET /api/activity?action=cancelled` for the manager and reason. A cashier must receive 403 for this endpoint and for cancellation. Only an administrator can download the full store.

For the separate provider test, see [UPI QR checkout](#upi-qr-checkout-in-razorpay-test-mode) and [release sign-off](ROLLOUT.md). A simulated refund is insufficient for provider sign-off.

## Catalog and pricing

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/products` | Optional `category` (or `all`) and `search` (name, SKU, category, or HSN) | Array of products with GST percentage and physical, reserved, and sellable stock |
| `POST /api/products` | Product fields and `openingQuantity` | Created product (201) |
| `POST /api/products/:id/edit` | Changed product fields | Updated product |
| `POST /api/products/:id/archive` | Empty object | Archived product |
| `GET /api/products/:id/movements` | | Current balances and movements in posting order |
| `POST /api/products/:id/movements` | Movement fields | Updated product |
| `GET /api/coupons` | | Array of active coupon definitions |
| `POST /api/pricing/preview` | `items` array of `{ "id": 1, "qty": 2 }` objects and optional `coupon` | `{ totals, couponStatus }`, including per-line figures and the CGST/SGST split |

Managers and admins can change inventory. Supply sku, name, category, hsn (4, 6 or 8 digit string), positive price with up to two decimals and reorderLevel. Opening quantity and reorder level are non-negative integers. SKUs remain unique across archived products regardless of case. Use archived=all to include archived products. The lowStock flag compares sellable units with the reorder level.

Each movement requires type, qty, date (YYYY-MM-DD), reason and reference. Use receipt for incoming supplier units, damage for losses and count for an absolute physical count. Only counts accept zero. Stock cannot fall below reservations. A return also requires a numeric orderId for a completed sale. Returns increase inventory without issuing refunds or changing billing. Cancellation restores only outstanding units. Existing products start history at their balance before the first movement.

Preview and checkout merge repeated product IDs before pricing. The preview returns `400` for unknown products or invalid quantities. Preview and checkout return `409` when the combined quantity for a product exceeds its sellable stock. An invalid coupon appears in `couponStatus`, and the returned totals exclude its discount. Checkout rejects invalid coupons.

Preview and checkout round each line's gross amount to the nearest paisa, then check coupon eligibility against the sum. They allocate the capped discount proportionally across lines. Any leftover paise go to the largest fractional shares, with ties resolved in cart order. GST is calculated and rounded per line on the discounted amount using the product's HSN rate or explicit rate. CGST and SGST sum to total GST, with CGST receiving the extra paisa when the order GST is odd.

## Orders and invoices

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/orders` | Optional `search` (ID, customer, or coupon), `status` (`all`, `completed`, `pending`, `expired`, `cancelled`, or `refunds`), `from`, and `to` | Array of orders |
| `GET /api/orders/:id` | Order ID | Stored order |
| `POST /api/orders` | See example below. `customerEmail` and `customerPhone` are optional order contact details. | `201` with the saved order |
| `POST /api/orders/:id/complete` | Empty JSON object | Completed order |
| `POST /api/orders/:id/cancel` | Required string `reason` (1 to 500 characters) | Cancelled order with time and actor |
| `POST /api/orders/:id/refund` | See refund actions below | Updated order with refund history |
| `GET /orders/:id/invoice` | Order ID | Printable HTML |

`POST /api/orders` requires a nonempty `items` array. Use a catalog product ID and a positive whole quantity per line. Any supplied `customerId` must identify a registered customer, and khata billing requires one. Payment modes are `cash`, `upi`, and `khata`. Initial statuses are `completed` and `pending`. The default payment mode is `cash`, and the default status is `completed`.

Send a unique `Idempotency-Key` header for each new sale and resend the same key and JSON body if the result is uncertain. Keys accept 1–128 letters, digits, underscores, or hyphens. A retry after a successful save returns the original `201` response. Reusing a saved key with a different body returns `409`. Requests without a key create an order on each successful submission.

```json
{
  "items": [{ "id": 1, "qty": 2 }],
  "customer": "Walk-in",
  "paymentMode": "cash",
  "status": "completed",
  "coupon": "WELCOME"
}
```

Order lookup and invoice lookup return `404` for missing orders. Checkout returns `400` for invalid input and `409` for stock, credit limit, or idempotency conflicts. Order actions return `404` for missing orders, `400` for missing required fields and `409` for invalid transitions, repeated actions or duplicate refund references.

### Reservations and full cancellations

New pending orders increase reserved units immediately. The default hold lasts 24 hours, configurable through `pendingHours` in config.js. The server persists expiry on the first store access at or after `expiresAt`, including after a restart. Expiry and cancellation release the hold. Completion releases the hold and deducts physical stock in one store write. Khata credit is checked and charged at completion. A failed credit check leaves the hold intact.

Older pending orders without a deadline already deducted stock and billed khata. Staff complete or cancel them manually. Completing them preserves those postings. Cancelling a legacy hold or a completed sale restores physical units and reverses any khata debit. The order stores `cancelReason`, `cancelledAt` and `cancelledBy`. The authenticated username is saved with the action.

Confirmed UPI payments on cancelled or expired orders enter the refund queue. Completed UPI sales without payment status require review. Filter with status=refunds.

### Refund verification

POST /api/orders/:id/refund accepts the following JSON actions. Amounts here use integer paise. References must be 4 to 80 letters, digits, underscores or hyphens.

| action | Other fields | Effect |
| --- | --- | --- |
| record | paymentReference, reference, amountPaise | Submit an external full refund for independent review |
| approve | paymentReference, reference, amountPaise | Confirm the matching submission after independent verification |
| reject | reference, reason | Return the record for correction |
| sandbox | paymentReference on first use if missing | Submit or check a Razorpay test refund |

For an external refund, first check the original payment and any existing refunds with the provider. After full reimbursement, submit the two distinct references. A different administrator must verify both references and the amount externally. Approval records a staff decision. No provider API verifies manual entries. Duplicate references, mismatched amounts and repeated approvals are rejected. The refund history retains actors and timestamps.

For Razorpay tests, use a disposable server copy and synthetic data. Before first migration, set the top-level sandbox flag to true in that copy's data/db.json and use a fresh SQLite path. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the server environment. Only test keys are accepted. The test payment must be captured via UPI in INR, have the full order amount and no prior refund. QR orders require the saved verified payment ID. Older orders require a matching shopledger_order_id payment note.

After an uncertain response retry the same sandbox action. The saved submission key is reused until a provider refund ID is available. Later checks fetch that refund. A failed refund stays in review for provider investigation. No automatic replacement payment is issued. A sandbox result applies only to the disposable store.

Provider documentation covers [payment lookup](https://razorpay.com/docs/api/payments/fetch-with-id/), [normal refunds](https://razorpay.com/docs/api/refunds/create-normal/), [refund lookup](https://razorpay.com/docs/api/refunds/fetch-with-id/) and [idempotency](https://razorpay.com/blog/payment-gateway-webhooks-india/).

### Order records

New orders carry `pricingVersion: 1` and store the same items returned in preview's `totals.lines`. Each line includes the product name, description, SKU, HSN, quantity, unit price, decimal GST rate, and gross, discount, taxable, GST, CGST, SGST, and net amounts. Invoices use these saved figures. Orders without the version field use the legacy invoice calculation using stored items and the configured coupon and tax rules.

Order history uses the original order date in India, newest first, with higher IDs first on the same day. Both DD/MM/YYYY and YYYY-MM-DD are accepted. Both endpoints are inclusive. Invalid dates or reversed ranges return HTTP 400.

## Customers and reports

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/customers` | | `{ customers, settlements }` with derived balances and up to 25 recent settlements |
| `POST /api/customers` | Account fields | Created customer (201) |
| `POST /api/customers/:id/edit` | Changed account details | Updated customer |
| `POST /api/customers/:id/archive` | Empty object | Archived customer |
| `POST /api/customers/:id/settle` | Required amount and optional mode, date, note and reference | 201 with settlement and updated customer |
| `GET /api/customers/:id/statement` | Customer Khata permission. Optional inclusive from and to dates, format of print or csv | Statement JSON by default, printable HTML or CSV attachment |
| `GET /api/reports/dashboard` | Shop summary permission. Khata and inventory totals require their corresponding permissions. | `{ shop, summary, recentAudit }` |
| `GET /api/reports/gst-reconciliation` | Inventory and GST permission. | Counts, summed absolute total differences, and per-order comparisons for completed sales |
| `GET /api/checkout/customers` | Sales permission. | `customers` with only active accounts' `id` and `name`. |
| `GET /api/checkout/status` | Sales permission. | Reservation `pendingHours` and `nextExpiry`. |
| `GET /api/staff/permissions` | Admin only. | The enabled `manager` permission keys and the available `options` with keys and labels. |
| `POST /api/staff/permissions` | Admin only. Send `manager` with the new selection and `expected` with the last loaded selection. | Saved `manager` keys. An outdated conflicting edit returns 409. |
| `GET /api/staff` | Admin only. | `accounts` with username (`name`) and `role`, sorted by username. |
| `POST /api/staff` | Admin only. Send `name`, `role` (`cashier`, `manager`, or `admin`), and `password` (8 to 12 characters). | 201 with `name` and `role`. An existing username returns 409. |
| `GET /api/activity` | Manager or admin. Optional inclusive IST dates `from` and `to` (YYYY-MM-DD), case-insensitive partial filters `actor`, `action`, `record`, and `page` starting at 1. | `total` and up to 50 newest-first `entries` with UTC `ts`, actor, action, record, details and reason. Older entries may have only free-text details. |
| `GET /api/admin/export` | Admin session required. Staff credentials excluded. | Full JSON store |

Reconciliation rows include `orderId` and signed invoice-minus-ledger differences in `subtotalDelta`, `discountDelta`, `taxDelta`, and `delta` (the total difference). `matched` requires all four differences to be zero. `totalDelta` sums the absolute total differences.

Dashboard revenue, tax, discounts and GST reconciliation cover completed sales only. The dashboard reports pendingCount and pendingValue separately.

## Customer accounts and statements

Managers and admins can create, edit and archive accounts. Supply a name and optionally phone, type (Retail or Wholesale), GSTIN in the gstin field, creditLimit (default ₹5,000) and openingBalance (default zero). A zero credit limit prevents positive debt. Opening balances can only be set at creation. Account changes leave historical order and settlement names intact. Archived accounts remain in the directory, statements and dashboard. Staff can collect outstanding payments and reverse completed sales. New orders and new khata charges on archived accounts are blocked.

Send amount as a positive decimal number or decimal string with at most two decimal places. Supported modes are cash, upi (default), neft and bank-transfer. The date defaults to today in India and cannot be in the future. Use note for payment details and reference for an external receipt or transaction number. Each payment also gets its own settlement ID. Invalid details return 400 and unknown accounts return 404. Payments above the balance due return 409. A later order cancellation can leave credit toward future sales.

Send a unique Idempotency-Key per payment and reuse it when retrying. The browser does this automatically. Matching retries return the same payment and current customer balance. A changed payload with the same key or reuse of a nonempty reference on that account returns 409. Without a key or reference each submission is a separate payment.

Statements use Indian calendar dates and accept YYYY-MM-DD or DD/MM/YYYY. Sales post at checkout or when a reservation is completed. Older pending sales without an expiry were billed at creation. Cancellations reverse billed sales on the cancellation date. Running balances include payments on their entered dates. Opening includes earlier entries and any unitemized difference between imported totals and available records. The statement discloses that difference separately. Use format=print to print or save a PDF and format=csv to download the same period.

## UPI QR checkout in Razorpay test mode

Follow the disposable sandbox setup above. Set RAZORPAY_WEBHOOK_SECRET in the server environment or ignored .env. In the test dashboard configure the matching secret and the public HTTPS URL ending in /api/upi/webhook for qr_code.credited and qr_code.closed. Keep live activation disabled. Confirm QR access with the provider before testing.

1. Create an order with paymentMode set to upi. The server forces pending status and holds stock. Manual completion is blocked.
2. POST /api/orders/:id/upi with {} to issue the first fixed-amount QR or refresh the existing attempt. The POS calls this automatically. The upi array stores attempts in chronological order. The provider assigns a payment ID after a payment is made. Amounts are in paise. QR lifetime is ten minutes or the remaining reservation time, whichever is shorter.
3. After provider closure with no funds and a failed or expired status, send {"retry":"qr_previousId"} to the same endpoint. Closing the dialog leaves the hold in place. Reopen via Order History. A failed payment on an active QR does not authorize another QR.
4. Check status=upi-review in the orders list for exceptions. Compare payment IDs, amounts and bank references against Razorpay before taking action. A cancelled hold can still receive a late payment until the QR closes. Handle those payments manually.

Before deployment, run node --test test/upi.test.js with simulated responses. Then use the test dashboard to verify a real QR image, a test credit, signed delivery and a test refund. Repeat with delayed delivery while the POS is open, refresh the tab, and confirm one stock deduction. Let another code expire before retrying. Confirm the provider returns a bank RRN and that the QR payments endpoint and webhook payload agree. Record the results before considering live keys.

## Invoice returns and partial refunds

Managers and admins open **Order History → Returns** for completed sales with saved line pricing. Enter separate quantities for resellable and damaged units, enter a reason and review the amount. Use the stock-only catalog workflow only for adjustments without a refund. The two workflows cannot be mixed on one order. After an invoice return, use another return for remaining items. Full cancellation is blocked.

Send POST /api/orders/:id/returns/preview with a zero-based invoice line index per selection. Multiple entries for the same line share the remaining quantity.

```json
{
  "reason": "Two packs returned",
  "lines": [
    { "line": 0, "qty": 1, "resellable": true },
    { "line": 0, "qty": 1, "resellable": false }
  ]
}
```

POST the same body to /api/orders/:id/returns with two additional fields. Set returnId to the preview id and amountPaise to the preview amountPaise. Supply an Idempotency-Key unique within the order and reuse it with the same body on a lost response. Review a new preview after a conflict. Line gross, discount, tax, CGST, SGST and amount in the return record are integer paise. The original invoice and GST reconciliation keep the sale figures. The printable invoice appends return and refund history.

Confirm cash only when paying the refund. Khata reverses the debit and can leave a credit balance. UPI requires a confirmed QR payment and queues a pending refund. Filter Order History by UPI refunds to review, then open Returns. For POST /api/orders/:id/refund include the numeric returnId with the existing sandbox or external review action. Only that return amount and original payment are accepted. A test submission saves its provider key before sending. Repeating the action reuses that key or checks the saved provider reference. Investigate failed refunds with the provider before any replacement. Automated tests use simulated provider responses.

## Daily cash and UPI reconciliation

Open **Daily closing** and select an inclusive Asia/Kolkata date range. The default is today. The report requires the daily closing permission. Amounts in the API are integer paise.

- GET /api/reports/daily?from=2025-01-01&to=2025-01-01 returns totals by payment mode, dated ledger entries, expectedPaise and saved counts. Omitting to selects the from day.
- Sales use completion time, falling back to the original sale date for older records. A later cancellation retains the sale and reverses cash or khata on the cancellation day. UPI refunds use the recorded successful refund date. Khata sales are credit sales. Settlements use the receipt date and mode, even for a backdated entry.
- Pending payments are current reservations created in the range. Open refunds are unresolved requests initiated in the range, including failed or review cases. Expand ledger activity to see their status. These are current work queues, not historical snapshots.
- POST /api/reports/daily/close with date, countedPaise, expectedPaise and an Idempotency-Key header. Expected cash is cash sales plus cash receipts less cash refunds. Exclude opening float. The server rejects stale expectations and future dates. Each new key appends a timestamped staff count. Positive differences indicate excess cash. Later entries can change current expectations without changing past counts.

### Compare a provider statement

Prepare a CSV of successful INR payments and refunds for the selected dates using [the example](../public/upi-template.csv). Use date,kind,reference,amount in this order. Enter dates as YYYY-MM-DD in shop time, kind as payment or refund, reference as a payment ID, bank RRN, settlement reference or refund ID, and amount as positive rupees with up to two decimals. Preserve leading zeros. Omit thousands separators and embedded commas. Exclude failed transactions, fees and payout batches.

POST /api/reports/daily/match accepts from, to and records containing date, kind, reference and amountPaise. The comparison uses exact trimmed references within each kind and flags amount or date differences, duplicate references and missing records on either side. It includes UPI khata receipts. Comparison is read-only and the statement is not saved. Recompare after refreshing or changing dates. The JSON request limit is 2 MB.
