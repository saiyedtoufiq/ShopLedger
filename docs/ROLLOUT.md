# Release verification

Record the revision, OS, Node and browser versions, test date, reviewer, results and unresolved issues. Keep customer data, credentials, cookies, QR images and payment identifiers out of the release notes. Stop rollout on any unexpected balance, duplicate movement, failed restore, inaccessible critical action or unverified provider result.

## Repeatable checks

1. In a clean checkout with Node 22.13+ and npm, run `npm ci` with development dependencies. Keep the lockfile unchanged. Use an empty SQLite location and synthetic fixtures. If setting up a test server manually, use a separate checkout without a copied .env or staff file.
2. Run `npm test` for pricing, stock, reservations, settlements, calendar boundaries, payment and refund retries, permissions, migrations and recovery. The suite uses disposable SQLite databases by default. Leave SHOPLEDGER_TEST_MYSQL unset unless using a dedicated test server.
3. Run `npm run test:browser`. Install Edge or set CHROME_PATH to an installed Chromium executable. The test starts a loopback server with synthetic data, runs keyboard actions, checks accessibility trees and axe rules, checks page width at 320, 768 and 1280 CSS pixels, renders an A4 invoice PDF in memory and simulates provider responses. It requires no Razorpay credentials.
4. Run `npm run test:recovery -- "path/to/shopledger.sqlite"` for an existing initialized SQLite database. Use Node 22.23.0 or another version with the SQLite backup API. The command uses this API with a read-only source, upgrades a temporary snapshot, restores a closed copy and compares all application rows, staff, counters and historical invoices. It checks SQLite integrity and foreign keys. Protect temporary storage as sensitive. The default input is the configured SQLite file. Use the separate MySQL procedure in the README for MySQL.
5. Before switching versions, stop writers and make a protected backup. Verify the restored copy before reopening the desk. If verification fails, keep the previous version and database together. Reconcile any intervening transactions before rollback.

## Manual keyboard and screen-reader sign-off

Use a disposable desk. Run once with keyboard only and again with a screen reader such as NVDA with Edge or VoiceOver with Safari. Record the assistive technology version, exact steps and anything silent, duplicated, obscured or unreachable. Automated results alone cannot close this check.

- Sign in, use the skip link and navigate with Tab and Shift+Tab. Verify focus remains visible around the header and in scrollable tables. Check field names, headings, table headers and active navigation.
- At checkout, search for two products with different HSN rates. Choose a khata account and payment mode. Change quantities with arrow keys and activate SAVE10 on a ₹2,000 eligible cart. Confirm the ₹150 cap, announced total, saved sale, printed invoice and matched GST row agree. Verify stock changes exactly once.
- In Khata, submit an empty amount. Confirm focus and the error description, then record ₹50 cash against the sale. Confirm the announced payment and updated balance. Print the statement. Cancel the order with a reason and confirm restored stock, a ₹50 credit and the correct staff activity.
- In UPI, confirm the dialog name, amount, QR alternative, expiry and status. Check Tab stays in the dialog, Escape closes it and focus returns. Reopen the hold from Order History. Check failed, expired, retry and confirmed states, including the bank reference. Verify confirmation is announced without moving focus.
- Review Activity filters, order history, daily closing and inventory tables with long labels and large amounts. Check mobile and tablet layouts, 200% text resizing, 400% browser zoom, reduced motion, control contrast, touch targets, and grayscale print page breaks. Use the [Module 11 checklist](../PROJECT_PLAN.md) to track remaining issues.

## Provider test sign-off

Use the [UPI test setup](API.md#upi-qr-checkout-in-razorpay-test-mode) on a separate synthetic store with provider test QR access and a signed HTTPS webhook. Never point this setup at operational data.

1. Place a UPI order and complete the test credit through the provider. Verify captured INR amount, bank reference, signed delivery, one stock deduction and one completed order after refresh.
2. Cancel the same paid order as a manager, confirm the reason and stock reversal, and submit **Test refund**. Use **Check test refund** until the provider reports processed. Confirm the original payment, amount, refund status and activity agree, with no duplicate refund or extra stock change.
3. Repeat delayed delivery and expiry scenarios from the API guide. Record pass or fail separately for the real sandbox and the simulator. Keep live payments disabled. The current integration accepts only test credentials.
