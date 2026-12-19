# ShopLedger API

The API is served by the same Express app as the browser UI. Send JSON request bodies with `Content-Type: application/json`. Amounts are in Indian rupees. The server resolves submitted product IDs against its catalog and supplies prices.

## Staff sessions

Use POST /api/login with JSON fields name and password. Keep the returned HttpOnly session cookie for API and invoice requests. GET /api/session returns name, role, expiresAt in epoch milliseconds and sandbox availability. POST /api/logout with an empty JSON object invalidates the cookie. Missing or expired sessions return 401. Insufficient permissions return 403. Login attempts are limited to ten per IP in one minute until success. Use the [local setup command](../README.md#staff-setup) for account management.

All three roles can read business data, create and complete orders, print invoices and record settlements. Cancellation and refund submission require manager or admin. Refund approval, rejection and store exports require admin. The server identifies actors from sessions and ignores any staff names in action payloads.

## Catalog and pricing

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/products` | Optional `category` (or `all`) and `search` (name, SKU, category, or HSN) | Array of products with GST percentage and physical, reserved, and sellable stock |
| `GET /api/coupons` | | Array of active coupon definitions |
| `POST /api/pricing/preview` | `items` array of `{ "id": 1, "qty": 2 }` objects and optional `coupon` | `{ totals, couponStatus }`, including per-line figures and the CGST/SGST split |

The preview returns `400` for unknown products or invalid quantities. Preview and checkout return `409` when the combined quantity for a product exceeds its sellable stock. An invalid coupon appears in `couponStatus`, and the returned totals exclude its discount. Checkout rejects invalid coupons.

Preview and checkout round each line's gross amount to the nearest paisa, then check coupon eligibility against the sum. They allocate the capped discount proportionally across lines. Any leftover paise go to the largest fractional shares, with ties resolved in cart order. GST is calculated and rounded per line on the discounted amount using the product's HSN rate or explicit rate. CGST and SGST sum to total GST, with CGST receiving the extra paisa when the order GST is odd.

## Orders and invoices

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/orders` | Optional `search` (ID, customer, or coupon), `status` (`all`, `completed`, `pending`, `expired`, `cancelled`, or `refunds`), `from`, and `to` | Array of orders |
| `GET /api/orders/:id` | Order ID | Stored order |
| `POST /api/orders` | See example below | `201` with the saved order |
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

For Razorpay tests, use a disposable server copy and synthetic data. Before first migration, set the top-level sandbox flag to true in that copy's data/db.json and use a fresh SQLite path. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the server environment. Only test keys are accepted. The test payment must be captured via UPI in INR, have the full order amount, no prior refund and a shopledger_order_id payment note matching the local order ID. This workflow uses an existing test payment and does not create QR codes.

After an uncertain response retry the same sandbox action. The saved submission key is reused until a provider refund ID is available. Later checks fetch that refund. A failed refund stays in review for provider investigation. No automatic replacement payment is issued. A sandbox result applies only to the disposable store.

Provider documentation covers [payment lookup](https://razorpay.com/docs/api/payments/fetch-with-id/), [normal refunds](https://razorpay.com/docs/api/refunds/create-normal/), [refund lookup](https://razorpay.com/docs/api/refunds/fetch-with-id/) and [idempotency](https://razorpay.com/blog/payment-gateway-webhooks-india/).

### Order records

New orders carry `pricingVersion: 1` and store the same items returned in preview's `totals.lines`. Each line includes the product name, description, SKU, HSN, quantity, unit price, decimal GST rate, and gross, discount, taxable, GST, CGST, SGST, and net amounts. Invoices use these saved figures. Orders without the version field use the legacy invoice calculation using stored items and the configured coupon and tax rules.

Order history uses the original order date in India, newest first, with higher IDs first on the same day. Both DD/MM/YYYY and YYYY-MM-DD are accepted. Both endpoints are inclusive. Invalid dates or reversed ranges return HTTP 400.

## Customers and reports

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/customers` | | `{ customers, settlements }` with derived balances and up to 25 recent settlements |
| `POST /api/customers/:id/settle` | Numeric `amount` greater than zero, optional `mode` and `note`. The default mode is `upi`. | `201` with `{ ok, settlement, customer }` |
| `GET /api/reports/dashboard` | | `{ shop, summary, recentAudit }` |
| `GET /api/reports/gst-reconciliation` | | Counts, summed absolute total differences, and per-order comparisons for completed sales |
| `GET /api/admin/export` | Admin session required. Staff credentials excluded. | Full JSON store |

Reconciliation rows include `orderId` and signed invoice-minus-ledger differences in `subtotalDelta`, `discountDelta`, `taxDelta`, and `delta` (the total difference). `matched` requires all four differences to be zero. `totalDelta` sums the absolute total differences.

Customer settlement returns `400` for an unknown customer or a nonpositive amount. Use a JSON number for direct API calls. The current browser sends a string, which is tracked in the [review](REVIEW.md). Dashboard revenue, tax, discounts and GST reconciliation cover completed sales only. The dashboard reports pendingCount and pendingValue separately.
