# ShopLedger project plan

Check off a submodule once its implementation and verification tasks are complete. Check off a module once all its submodules are complete.

Start with transaction correctness in Modules 1–4 and add regression tests as fixes land. Before enabling live UPI, complete the payment integration, pending-order workflow, staff access controls, and storage recovery checks. Use the current workflows and documented issues as the baseline. [README](README.md) · [API reference](docs/API.md) · [Project review](docs/REVIEW.md)

Define the shared design and accessibility patterns in Module 11 early. Apply them as each screen changes and complete the accessibility checks in Module 10 before release.

## Checkout and transaction reliability

- [x] **Module 1. POS checkout, pricing, and GST**
  - [x] **Cart and checkout**
    - [x] Keep catalog search by name, SKU, category, and HSN and show available stock in the cart.
    - [x] Validate product IDs, positive whole quantities, payment mode, and customer selection on the server. Resolve prices from the catalog.
    - [x] Ignore stale preview responses, display request failures, and preserve the cart so the cashier can retry.
    - [x] Make checkout retries return the original result if the order was already saved. Verify double-clicks and a lost response after a successful save.
  - [x] **Pricing, coupons, and tax**
    - [x] Share line-level pricing, coupon eligibility and caps, GST by HSN, CGST/SGST split, and rounding across preview and checkout.
    - [x] Save the product description, unit price, discount, GST rate, and calculated amounts needed to reproduce each new order.
    - [x] Verify mixed HSN rates, capped coupons, invalid coupons, and rounding at line and order level.
  - [x] **Printable invoices and GST reconciliation**
    - [x] Use the saved pricing details for new invoices. Preserve historical orders and report legacy discrepancies with the order ID and amount difference.
    - [x] Compare the cart preview, saved order, printable invoice, and GST reconciliation for the same sale.

- [x] **Module 2. Order history and pending orders**
  - [x] **Search and date filters**
    - [x] Preserve order search by ID, customer, and coupon and filters by status.
    - [x] Sort by chronological date and make date filters inclusive. Verify historical records, month and year boundaries, and invalid ranges.
  - [x] **Pending order lifecycle**
    - [x] Define when stock is reserved, when an order expires, and which actions can complete, release, or cancel it.
    - [x] Convert a reservation to a sale once on completion and release it once on expiry or cancellation. Show pending order value separately from completed sales.
    - [x] Verify competing orders for the last units, repeated actions, and completion after a reservation expires.
  - [x] **Full cancellation**
    - [x] Record the reason, time, and responsible staff member. Restore physical stock or release reservations according to the order state.
    - [x] Reverse the khata debit once for a cancelled khata sale. Use the refund workflow for confirmed UPI payments.
    - [x] Verify older order-line IDs, repeated cancellation, and persisted stock and balance changes.

- [x] **Module 3. Product catalog and inventory**
  - [x] **Product management**
    - [x] Create, edit, and archive products while preserving historical order lines. Keep archived items visible in past orders and unavailable to new checkouts.
    - [x] Validate unique SKUs, product names, categories, prices, HSN codes, opening quantities, and reorder levels.
  - [x] **Stock at checkout**
    - [x] Combine repeated product lines before validating sellable stock. Allow a sale of exactly the available quantity.
    - [x] Apply the order and stock change together. Verify insufficient stock, repeated SKUs, concurrent checkout, and persisted quantities after restart.
  - [x] **Stock receiving and adjustments**
    - [x] Record supplier receipts, damaged goods, and physical count corrections with quantities, dates, reasons, and references.
    - [x] Show physical, reserved, and sellable quantities alongside stock movement history. Flag products at or below their reorder level.
    - [x] Verify that receipts, adjustments, cancellations, and returns reconcile to the expected stock balance.

- [x] **Module 4. Customers and khata**
  - [x] **Customer management**
    - [x] Create, edit, and archive customer accounts while preserving order and ledger history.
    - [x] Define how outstanding balances on archived accounts can be viewed and settled.
  - [x] **Debits and settlements**
    - [x] Post khata debits and reversals once per eligible order event.
    - [x] Validate settlement amounts at the API boundary, define overpayment handling, and show the updated balance after payment.
    - [x] Record mode, date, note, and reference for cash, UPI, and bank-transfer settlements. Verify browser-submitted amounts, repeat requests, and persisted balances.
  - [x] **Customer statements**
    - [x] Show opening balance, sales, reversals, settlements, running balance, and closing balance for the selected dates.
    - [x] Provide printable and downloadable statements. Verify that statements match the customer balance and ledger entries.

## Payments and reconciliation

- [ ] **Module 5. UPI QR payments**
  - [ ] **Provider setup and payment requests**
    - [x] Select Razorpay for order-specific QR codes, payment status, and refunds.
    - [ ] Verify the flow with Razorpay test credentials and a signed webhook before live activation. Follow the [sandbox setup](docs/API.md#upi-qr-checkout-in-razorpay-test-mode).
    - [ ] Configure merchant test credentials and the callback URL outside source control.
    - [x] Keep provider credentials on the server.
    - [x] Create a payment attempt for the server-calculated order total. Store the order ID, amount, provider payment ID, and QR expiry.
  - [x] **Cashier and customer flow**
    - [x] Display a scannable QR with the exact total, expiry, and current payment status at the POS.
    - [x] Show confirmation, failure, or expiry. Recover the latest status after refresh or a connection interruption.
    - [x] Allow retry on the same order once the prior attempt is confirmed failed or expired. Keep cash and khata checkout available.
  - [x] **Payment confirmation and exceptions**
    - [x] Verify provider notifications on the server and compare the payment ID, amount, and currency before marking the order paid.
    - [x] Save the UPI transaction reference and confirmation time. Complete the order and apply stock changes once when payment is confirmed.
    - [x] Check provider status when a notification is delayed. Flag amount mismatches, late payments, and multiple successful attempts for staff review.
    - [x] Verify with simulated Razorpay responses covering successful payment, wrong amount, duplicate or out-of-order notifications, expiry, retry, and cashier recovery after refresh.

- [x] **Module 6. Partial returns and refunds**
  - [x] **Return eligibility and stock**
    - [x] Select quantities against original order lines and limit cumulative returns to the quantities sold.
    - [x] Record the reason, staff member, and whether items are resellable. Restock eligible items once and record damaged stock separately.
  - [x] **Refund amounts and payment methods**
    - [x] Calculate refunds from the original line prices, allocated discounts, and GST. Cap cumulative refunds at the original amount.
    - [x] Record cash refunds, apply khata credits, and link UPI refunds to the original confirmed payment.
    - [x] Track pending, successful, and failed UPI refunds with provider references. Verify retries and keep the return and refund history linked to the original invoice.

- [x] **Module 7. Daily cash and UPI reconciliation**
  - [x] **Business-day totals**
    - [x] Use a consistent shop timezone and date range. Show completed sales, khata receipts, and refunds by payment mode.
    - [x] Show pending payments and refunds separately. Count khata sales and subsequent receipts in their respective totals.
  - [x] **Cash closing and UPI matching**
    - [x] Let staff record counted cash and review differences against expected cash.
    - [x] Match UPI payments and refunds to provider records by transaction reference and amount. Show missing, duplicated, or mismatched entries for review.
    - [x] Verify a full business day with cash and UPI sales, khata receipts, returns, and transactions around midnight.

## Shared use and release

- [x] **Module 8. Staff access and activity history**
  - [x] **Sign-in and permissions**
    - [x] Add staff sign-in, sign-out, and session expiry. Define cashier, manager, and administrator permissions.
    - [x] Enforce permissions on the server for orders, invoices, customer records, stock changes, reports, and refunds.
    - [x] Restrict full-store exports to administrators and replace the shared export key with authenticated access.
  - [x] **Safe display and audit history**
    - [x] Render saved and user-entered text safely in browser views and printable invoices.
    - [x] Record who performed stock adjustments, cancellations, refunds, settlements, and exports, with timestamps and reasons where applicable.
    - [x] Add an activity view filterable by date, actor, action, or record. Verify allowed and denied actions for each role.

- [x] **Module 9. SQLite, migration, and recovery**
  - [x] **Transactional storage**
    - [x] Move orders, inventory, customers, settlements, payments, refunds, and audit records to SQLite.
    - [x] Group related updates in transactions and enforce unique order and payment references. Verify concurrent writes and interrupted operations.
  - [x] **JSON import and backups**
    - [x] Import existing collections, relationships, historical billing details, and ID counters. Verify record counts, balances, and stock against the source before switching over.
    - [x] Document backup, restore, and migration rollback. Restore a test backup and verify historical invoices, balances, quantities, and the next generated IDs.

- [ ] **Module 10. Regression tests and rollout**
  - [ ] **Automated and manual verification**
    - [x] Verify repeatable `npm test` coverage for pricing, stock, orders, settlements, dates, payments, refunds, permissions, and migration.
    - [x] Run write-path checks on disposable data. Exercise POS checkout, invoice printing, cancellation, settlement, and reconciliation through their normal entry points.
    - [x] Run automated keyboard, accessibility tree, axe and viewport checks.
    - [ ] Complete Module 11 keyboard and screen-reader checks for checkout, UPI and khata using the [manual accessibility walkthrough](docs/ROLLOUT.md#manual-keyboard-and-screen-reader-sign-off).
  - [ ] **Setup and release checks**
    - [x] Update the README and API reference with setup, configuration, and workflow changes, using synthetic examples.
    - [x] Verify a fresh install, an upgrade using a copy of existing data, and a backup restore.
    - [x] Exercise simulated UPI checkout and refund through the POS.
    - [ ] Complete [provider sandbox checkout and refund](docs/ROLLOUT.md#provider-test-sign-off) before turning on live payments.

## Design and accessibility

- [ ] **Module 11. App-wide design and accessibility**
  - [x] **Visual design and shared components**
    - [x] Define a modern visual system with readable typography, consistent spacing, a restrained color palette, and aligned currency and quantity columns.
    - [x] Build shared styles for navigation, buttons, forms, filters, tables, dialogs, and payment status labels. Apply consistent loading, empty, error, and success states.
    - [x] Simplify screen titles and navigation labels, make the active section easy to identify, and keep primary actions prominent.
  - [x] **Responsive screens and print**
    - [x] Redesign the POS around product search, the cart, and checkout. Use a side-by-side layout on wide screens and a single-column flow on narrow screens with the total and checkout action easy to reach.
    - [x] Apply the shared layouts to Order History, Customer Khata, Inventory and GST Audit, and new screens such as returns and staff management. Keep filters, table headings, and row actions usable on narrow screens.
    - [x] Design the UPI payment view around the QR code, payable amount, time remaining, and clear text status. Keep retry and alternative payment actions easy to find.
    - [x] Create a print layout for invoices and khata statements. Check page breaks, column widths, and legibility in grayscale.
  - [x] **Accessible interaction**
    - [x] Use semantic headings and landmarks, native controls, visible field labels, and clear table headers. Provide a skip link to the main content.
    - [x] Support keyboard operation for navigation, forms, tables, and dialogs. Keep focus visible and clear of sticky elements, and return it to the triggering control when a dialog closes.
    - [x] Associate errors with their fields and announce important changes, including payment confirmation, to screen readers. Pair status colors with text.
    - [x] Provide comfortable touch targets, support text resizing and layout reflow, and respect reduced-motion preferences.
  - [ ] **Accessibility and usability verification**
    - [x] Review against WCAG 2.2 Level AA, including text and control contrast, focus visibility, target size, and reflow. [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/)
    - [ ] Combine automated checks with manual keyboard and screen-reader walkthroughs for checkout, UPI, order history, and khata settlement.
    - [x] Test desktop, tablet, and mobile layouts, including browser zoom. Verify that long names, large amounts, narrow tables, and print layouts keep key information readable.

- [x] **Module 12. Guided POS checkout**
  1. [x] Build the products step with searchable stock, quantity controls, and a running cart total.
  2. [x] Add the customer step with a name, optional email and phone, and support for existing accounts and walk-ins. Store supplied contact details on the order.
  3. [x] Add the payment step with a final total, cash collection, and verified UPI QR checkout. Preserve existing khata and reservation workflows.
  4. [x] Verify step navigation, mobile layout, saved customer details, cash and UPI checkout, invoice totals, and checkout retries in a disposable store.
