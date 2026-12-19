# ShopLedger API

The API is served by the same Express app as the browser UI. Send JSON request bodies with `Content-Type: application/json`. Amounts are in Indian rupees. The server resolves submitted product IDs against its catalog and supplies prices.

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
| `POST /api/orders/:id/cancel` | Required strings `reason` and `staff` | Cancelled order with time and actor |
| `POST /api/orders/:id/refund` | Required strings `reference` and `staff` | Order with externally completed refund recorded |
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

Older pending orders without a deadline already deducted stock and billed khata. Staff complete or cancel them manually. Completing them preserves those postings. Cancelling a legacy hold or a completed sale restores physical units and reverses any khata debit. The order stores `cancelReason`, `cancelledAt` and `cancelledBy`. Staff names are operator-entered and unauthenticated.

Confirmed UPI payments on cancelled or expired orders enter the refund queue with the original amount and available payment reference. Completed UPI sales without payment status require review. Filter with `status=refunds`. Verify payment and refund status externally before issuing a full refund through the provider. Record the successful provider reference using the refund endpoint. ShopLedger does not transfer funds or verify provider records.

New orders carry `pricingVersion: 1` and store the same items returned in preview's `totals.lines`. Each line includes the product name, description, SKU, HSN, quantity, unit price, decimal GST rate, and gross, discount, taxable, GST, CGST, SGST, and net amounts. Invoices use these saved figures. Orders without the version field use the legacy invoice calculation using stored items and the configured coupon and tax rules.

Order history uses the original order date in India, newest first, with higher IDs first on the same day. Both DD/MM/YYYY and YYYY-MM-DD are accepted. Both endpoints are inclusive. Invalid dates or reversed ranges return HTTP 400.

## Customers and reports

| Method and path | Parameters | Success response |
| --- | --- | --- |
| `GET /api/customers` | | `{ customers, settlements }` with derived balances and up to 25 recent settlements |
| `POST /api/customers/:id/settle` | Numeric `amount` greater than zero, optional `mode` and `note`. The default mode is `upi`. | `201` with `{ ok, settlement, customer }` |
| `GET /api/reports/dashboard` | | `{ shop, summary, recentAudit }` |
| `GET /api/reports/gst-reconciliation` | | Counts, summed absolute total differences, and per-order comparisons for completed sales |
| `GET /api/admin/export` | Configured admin key. Treat the response as sensitive. | Full JSON store |

Reconciliation rows include `orderId` and signed invoice-minus-ledger differences in `subtotalDelta`, `discountDelta`, `taxDelta`, and `delta` (the total difference). `matched` requires all four differences to be zero. `totalDelta` sums the absolute total differences.

Customer settlement returns `400` for an unknown customer or a nonpositive amount. Use a JSON number for direct API calls. The current browser sends a string, which is tracked in the [review](REVIEW.md). Dashboard revenue, tax, discounts and GST reconciliation cover completed sales only. The dashboard reports pendingCount and pendingValue separately.
