'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');

test('keyboard checkout, invoice, GST, settlement, cancellation and simulated UPI refund', async t => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(__dirname, 'browser-'));
  let browser, server, store;
  t.after(async () => {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const name of ['server.js', 'config.js', 'lib', 'routes', 'public'])
    fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  const local = name => require(path.join(dir, name));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data/db.json'), JSON.stringify({
    sandbox: true,
    products: [
      { id: 1, name: 'Sample rice', category: 'Grains', sku: 'S1', hsn: '1006', price: 1300, stock: 5 },
      { id: 2, name: 'Sample tea', category: 'Drinks', sku: 'S2', hsn: '0902', price: 700, stock: 4 },
      { id: 3, name: 'Bulk' + 'LongProductName'.repeat(7), category: 'Bulk', sku: 'B123456789',
        hsn: '1006', price: 2147483647, stock: 150000 }
    ], customers: [{ id: 1, name: 'Sample account', creditLimit: 5000 }]
  }));
  Object.assign(process.env, { SHOPLEDGER_HTTPS: '0', RAZORPAY_KEY_ID: 'rzp_test_local',
    RAZORPAY_KEY_SECRET: 'simulation', RAZORPAY_WEBHOOK_SECRET: 'simulation' });
  Object.assign(local('config').database, { client: 'sqlite', storage: path.join(dir, 'data/test.sqlite') });
  store = local('lib/store');
  const password = require('node:crypto').randomUUID().slice(0, 12);
  await local('lib/staff').setAccount('Desk', 'manager', password);
  await local('lib/staff').setAccount('Admin', 'admin', password);
  let qr, payment;
  t.mock.method(local('lib/razorpay'), 'request', async (route, body) => {
    if (route === 'payments/qr_codes') {
      qr = { ...body, id: 'qr_test', status: 'active', image_url: 'https://example.invalid/qr' };
      return qr;
    }
    if (route === 'payments/qr_codes/qr_test') return qr;
    if (route.endsWith('/payments?count=100')) return { items: payment ? [payment] : [] };
    if (route === 'payments/pay_test') return payment;
    if (route === 'payments/pay_test/refund') return { id: 'rfnd_test', payment_id: payment.id,
      currency: 'INR', amount: body.amount, status: 'processed' };
    throw Error('Unexpected provider request');
  });
  server = local('server').listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch(process.env.CHROME_PATH ?
    { executablePath: process.env.CHROME_PATH } : { channel: 'msedge' });
  const baseURL = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({ baseURL, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const failures = new Set();
  page.on('pageerror', e => failures.add(e.message));
  await page.route('https://example.invalid/qr', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>' }));
  await page.goto('/');
  async function audit(name, target = page) {
    if (!await target.evaluate(() => Boolean(window.axe))) await target.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const problems = await target.evaluate(async () => {
      const result = await window.axe.run({ runOnly: { type: 'tag', values:
        ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      return result.violations.map(v => v.id + ' ' + v.nodes.slice(0, 5).map(n => n.target.join(' ') +
        (v.id === 'color-contrast' ? ' ' + n.any[0]?.data?.fgColor : '')).join(', '));
    });
    for (const issue of problems) failures.add(name + ' ' + issue);
    if (target === page) {
      for (const width of [320, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
          failures.add(name + ' overflow ' + width);
      }
    }
    console.log('Checked', name, ...problems);
  }
  const press = selector => page.locator(selector).press('Enter');
  const wait = selector => page.locator(selector).waitFor();
  const submit = async (selector, endpoint, code = 200) => {
    const [result] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'POST'),
      press(selector)
    ]);
    assert.equal(result.status(), code, endpoint);
    return result.json();
  };
  await audit('Sign in');
  await page.fill('#staff-name', 'Desk');
  await page.keyboard.press('Tab');
  await page.keyboard.type(password);
  await page.keyboard.press('Enter');
  await wait('#qty-1');
  await press('.skip-link');
  await wait('#main:focus');
  assert.equal((await page.request.get('/api/staff')).status(), 403);
  assert.equal((await page.request.post('/api/staff', { data: { name: 'Unauthorized', role: 'cashier', password } })).status(), 403);
  await page.setViewportSize({ width: 320, height: 760 });
  await press('#products-form button:has-text("Continue to customer")');
  await wait('#products-step-error:focus');
  assert.equal(await page.locator('#customer-form').isVisible(), false);
  await page.fill('#pos-search', 'Bulk');
  assert.ok(await page.locator('#qty-3').isVisible());
  assert.equal(await page.locator('#products').evaluate(table =>
    table.closest('.table-wrap').scrollWidth <= table.closest('.table-wrap').clientWidth + 1), true);
  await press('.cart-shortcut a');
  assert.equal(await page.locator('#checkout-title:focus').count(), 1);
  assert.equal(await page.locator('#checkout-title').evaluate(title =>
    title.getBoundingClientRect().top >= document.querySelector('.cart-shortcut').getBoundingClientRect().bottom), true);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
  for (const selector of ['#qty-3', '#products .qty-btn:enabled', '.cart-shortcut a', '#pos-search']) {
    assert.ok((await page.locator(selector).first().boundingBox()).height >= 44, selector);
  }
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.fill('#pos-search', '');
  await page.focus('#pos-search');
  for (let i = 0; i < 10 && !(await page.locator('#qty-1:focus').count()); i++) await page.keyboard.press('Tab');
  assert.equal(await page.locator('#qty-1:focus-visible').count(), 1);
  assert.match(await page.locator('#qty-1').ariaSnapshot(), /spinbutton "Quantity for Sample rice"/);
  await page.keyboard.press('ArrowUp');
  await page.press('#qty-2', 'ArrowUp');
  await page.fill('#coupon', 'INVALID_COUPON');
  await wait('#coupon[aria-invalid="true"]');
  assert.ok(await page.locator('#coupon').getAttribute('aria-describedby'));
  await page.fill('#coupon', 'SAVE10');
  await press('#products-form button:has-text("Continue to customer")');
  await wait('#customer-title:focus');
  await page.fill('#customer-email', 'invalid');
  await press('#customer-form button:has-text("Continue to payment")');
  await wait('#customer-email:focus[aria-invalid="true"]');
  await page.fill('#customer-email', 'buyer@example.test');
  await page.fill('#customer-phone', '+91 90000 00000');
  await press('#customer-back');
  assert.equal(await page.inputValue('#qty-1'), '1');
  await press('#products-form button:has-text("Continue to customer")');
  assert.equal(await page.inputValue('#customer-email'), 'buyer@example.test');
  await press('#customer-form button:has-text("Continue to payment")');
  await wait('#payment-title:focus');
  await page.selectOption('#payment-mode', 'khata');
  await press('#place');
  await wait('#customer-select:focus[aria-invalid="true"]');
  await page.selectOption('#customer-select', '1');
  await press('#customer-form button:has-text("Continue to payment")');
  await wait('#preview-discount:has-text("150.00")');
  await audit('Checkout');
  assert.match(await page.locator('#cart-announcement').ariaSnapshot(), /status.*Total payable/s);
  const enlargedText = await page.addStyleTag({ content: 'html { font-size: 200% }' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await enlargedText.evaluate(style => style.remove());
  await page.setViewportSize({ width: 320, height: 760 });
  const spacedText = await page.addStyleTag({ content: '* { line-height: 1.5 !important; ' +
    'letter-spacing: .12em !important; word-spacing: .16em !important } p { margin-bottom: 2em !important }' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await spacedText.evaluate(style => style.remove());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.focus('#coupon');
  assert.equal(await page.locator('#coupon').evaluate(input => getComputedStyle(input).outlineStyle), 'solid');
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
  assert.equal(+(await page.textContent('#preview-discount')).replace(/[^0-9.]/g, ''), 150);
  const preview = await page.textContent('#preview-total');
  const order = await submit('#place', '/api/orders', 201);
  assert.equal(Number(preview.replace(/[^0-9.]/g, '')), order.total);
  assert.equal(order.customerEmail, 'buyer@example.test');
  assert.equal(order.customerPhone, '+91 90000 00000');
  assert.equal((await store.read()).orders.find(item => item.id === order.id).customerEmail, order.customerEmail);
  const [invoice] = await Promise.all([page.waitForEvent('popup'), press('#msg a')]);
  await invoice.waitForLoadState();
  assert.ok((await invoice.textContent('.grand')).includes(order.total.toFixed(2)));
  assert.equal(await invoice.textContent('.totals-table caption'), 'Totals for INV-' + order.id);
  await invoice.evaluate(() => { window.print = () => { window.printRequested = true; }; });
  await invoice.press('.btn-print', 'Enter');
  assert.equal(await invoice.evaluate(() => window.printRequested), true);
  await audit('Invoice', invoice);
  await invoice.emulateMedia({ media: 'print' });
  assert.equal(await invoice.locator('.btn-print').isVisible(), false);
  assert.ok((await invoice.pdf({ format: 'A4' })).length > 1000);
  await invoice.close();
  await press('#tab-audit');
  await wait('#recon-table tbody tr');
  assert.match(await page.textContent('#recon-table tbody'), /Matched/);
  await audit('GST');
  await press('#tab-khata');
  await page.selectOption('#settle-customer', '1');
  await page.press('#settle-customer', 'Tab');
  assert.equal(await page.locator('#settle-amount:focus-visible').count(), 1);
  await press('#btn-record-settlement');
  assert.equal(await page.locator('#settle-amount:focus[aria-invalid="true"][aria-describedby="khata-msg"]').count(), 1);
  await page.keyboard.type('999999');
  await submit('#settle-amount', '/api/customers/1/settle', 409);
  await wait('#settle-amount:focus[aria-invalid="true"]');
  assert.match(await page.locator('#khata-msg').ariaSnapshot(), /status.*outstanding balance/s);
  await page.fill('#settle-amount', '50');
  await page.selectOption('#settle-mode', 'cash');
  await audit('Khata');
  await submit('#settle-amount', '/api/customers/1/settle', 201);
  assert.equal((await store.read()).customers[0].balance, order.total - 50);
  await wait('#khata-msg:has-text("Updated balance")');
  assert.match(await page.locator('#khata-msg').ariaSnapshot(), /status.*Updated balance/s);
  await press('#customers-table button[onclick="showStatement(1)"]');
  await wait('#statement-content a[target="_blank"]');
  const [statement] = await Promise.all([
    page.waitForEvent('popup'), press('#statement-content a[target="_blank"]')
  ]);
  await statement.waitForLoadState();
  assert.ok((await statement.textContent('table')).includes((order.total - 50).toFixed(2)));
  await audit('Statement', statement);
  assert.ok((await statement.pdf({ format: 'A4' })).length > 1000);
  await statement.close();
  await page.keyboard.press('Escape');
  async function cancel(id) {
    await press('#tab-orders');
    const button = 'button[onclick="cancelOrder(' + id + ')"]';
    await wait(button);
    await press(button);
    await wait('#cancel-reason:focus');
    await page.keyboard.type('Test cancellation');
    await submit('#cancel-form button[type="submit"]', '/api/orders/' + id + '/cancel');
  }
  await press('#tab-orders');
  await page.fill('#orders-from', '2026-12-29');
  await page.fill('#orders-to', '2026-12-28');
  await press('#orders-search');
  await wait('#orders-to:focus[aria-invalid="true"]');
  await press('#btn-reset-orders');
  await page.setViewportSize({ width: 320, height: 760 });
  const scrollRegion = page.getByRole('region', { name: 'Order history table' });
  await scrollRegion.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('#orders').parentElement.scrollLeft > 0);
  assert.match(await scrollRegion.ariaSnapshot(), /rowheader.*#\d+/);
  await page.setViewportSize({ width: 1280, height: 800 });
  const returns = '#orders button[onclick="openReturns(' + order.id + ')"]';
  await wait(returns);
  await press(returns);
  await wait('#return-form');
  await audit('Returns');
  await page.keyboard.press('Escape');
  await wait(returns + ':focus');
  await cancel(order.id);
  await wait('#orders .cancelled');
  await audit('Orders');
  assert.equal((await store.read()).customers[0].balance, -50);
  await press('#tab-new');
  await press('#next-sale');
  await page.press('#qty-1', 'ArrowUp');
  await press('#products-form button:has-text("Continue to customer")');
  await press('#customer-form button:has-text("Continue to payment")');
  await wait('#payment-total:has-text("₹")');
  await page.selectOption('#payment-mode', 'upi');
  const upi = await submit('#place', '/api/orders', 201);
  await wait('#upi-image');
  await audit('UPI');
  assert.match(await page.textContent('#upi-expiry'), /Time left [0-9]+:[0-9]{2}/);
  assert.equal(await page.textContent('#upi-amount'), '₹' + upi.total.toFixed(2));
  await press('#upi-alternative');
  await wait('#orders button[onclick="openUpi(' + upi.id + ')"]');
  assert.match(await page.textContent('#orders-action-msg'), /verify the order is unpaid/);
  await press('#orders button[onclick="openUpi(' + upi.id + ')"]');
  await wait('#upi-image');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#upi-dialog :focus-visible').count(), 1);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('#upi-dialog :focus-visible').count(), 1);
  await page.locator('#upi-alternative').focus();
  payment = { id: 'pay_test', amount: qr.payment_amount, currency: 'INR', method: 'upi', status: 'captured',
    captured: true, amount_refunded: 0, acquirer_data: { rrn: '123' }, created_at: Math.floor(Date.now()/1000) };
  await wait('#upi-status:has-text("Payment confirmed")');
  assert.equal(await page.locator('#upi-alternative:focus').textContent(), 'View order');
  assert.match(await page.locator('#upi-dialog').ariaSnapshot(), /dialog.*Test UPI.*status.*Payment confirmed/s);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#upi-dialog', { state: 'hidden' });
  await wait('#orders tr:has-text("Completed")');
  await wait('#screen-title:focus');
  await cancel(upi.id);
  page.once('dialog', dialog => dialog.accept());
  const refund = await submit('button[onclick="sandboxRefund(' + upi.id + ')"]', '/api/orders/' + upi.id + '/refund');
  assert.equal(refund.refund.status, 'refunded');
  await press('#tab-activity');
  await wait('#activity-rows tr:has-text("REFUND_REFUNDED")');
  await audit('Activity');
  await page.fill('#activity-filters input[name="action"]', 'refund_refunded');
  await press('#activity-filters button:first-of-type');
  await wait('#activity-message:has-text("1 event ·")');
  assert.equal(await page.locator('#activity-rows tr').count(), 1);
  await press('#tab-daily');
  await audit('Daily');
  assert.deepEqual((await store.read()).products.map(p => p.stock), [5, 4, 150000]);
  await page.locator('#signout').click();
  await page.fill('#staff-name', 'Admin');
  await page.fill('#staff-password', password);
  await submit('#signin button', '/api/login');
  await wait('#account:has-text("Admin / admin")');
  await wait('#tab-staff');
  await press('#tab-staff');
  await wait('#staff-table tr:has-text("Admin")');
  const roster = await page.request.get('/api/staff');
  assert.deepEqual((await roster.json()).accounts, [
    { name: 'Admin', role: 'admin' }, { name: 'Desk', role: 'manager' }
  ]);
  await audit('Staff');
  await press('#staff-add');
  await wait('#staff-create-form input[name="name"]:focus');
  await audit('Add staff');
  await page.fill('#staff-create-form input[name="name"]', 'Till');
  await page.selectOption('#staff-create-form select[name="role"]', 'cashier');
  await page.fill('#staff-create-form input[name="password"]', password);
  await page.fill('#staff-create-form input[name="confirmation"]', password.slice(0, 8));
  await press('#staff-create-form button[type="submit"]');
  await wait('#staff-create-form input[name="confirmation"]:focus[aria-invalid="true"]');
  await page.fill('#staff-create-form input[name="confirmation"]', password);
  assert.deepEqual(await submit('#staff-create-form button[type="submit"]', '/api/staff', 201),
    { name: 'Till', role: 'cashier' });
  await wait('#staff-table tbody tr:has-text("Till")');
  await wait('#staff-add:focus');
  assert.match(await page.textContent('#staff-created'), /Created account for Till/);
  assert.ok((await store.read()).auditLog.some(event => event.action === 'STAFF_ACCOUNT_CREATED' &&
    event.actor === 'Admin' && event.record === 'Staff account Till'));


  async function openStaffPage(name) {
    const other = await browser.newPage({ baseURL, reducedMotion: 'reduce' });
    other.setDefaultTimeout(8000);
    other.on('pageerror', error => failures.add(error.message));
    await other.goto('/');
    await other.fill('#staff-name', name);
    await other.fill('#staff-password', password);
    await other.press('#signin button', 'Enter');
    await other.locator('#qty-1').waitFor();
    return other;
  }

  const manager = await openStaffPage('Desk');
  await manager.press('#tab-activity', 'Enter');
  await manager.locator('#activity-rows tr').first().waitFor();
  const grants = page.locator('#manager-options input');
  await grants.first().waitFor();
  for (const checkbox of await grants.all()) {
    await checkbox.setChecked(await checkbox.getAttribute('value') === 'daily');
  }
  await submit('#permissions-save', '/api/staff/permissions');
  await wait('#permissions-state:has-text("Manager permissions saved")');
  await manager.press('#activity-filters button:first-of-type', 'Enter');
  await manager.locator('#tab-activity').waitFor({ state: 'hidden' });
  await manager.locator('#view-new').waitFor();
  const visibleSections = target => target.locator('#tabs a:visible').evaluateAll(links => links.map(link => link.id));
  assert.deepEqual(await visibleSections(manager), ['tab-new', 'tab-orders', 'tab-daily']);
  assert.equal((await manager.request.get('/api/customers')).status(), 403);
  assert.equal((await manager.request.get('/api/reports/daily')).status(), 200);
  await manager.close();

  const cashier = await openStaffPage('Till');
  assert.deepEqual(await visibleSections(cashier), ['tab-new', 'tab-orders']);
  assert.equal(await cashier.locator('#kpi-strip').isVisible(), false);
  await cashier.locator('#customer-select option[value="1"]').waitFor({ state: 'attached' });
  assert.equal((await cashier.request.get('/api/customers')).status(), 403);
  const cashierProducts = await cashier.request.get('/api/products').then(response => response.json());
  assert.equal(cashierProducts[0].stock, undefined);
  assert.ok(cashierProducts[0].sellable > 0);
  await cashier.press('#qty-1', 'ArrowUp');
  await cashier.press('#products-form button:has-text("Continue to customer")', 'Enter');
  await cashier.fill('#customer', 'Sample walk-in');
  await cashier.press('#customer-form button:has-text("Continue to payment")', 'Enter');
  await cashier.locator('#payment-total:has-text("₹")').waitFor();
  const [saleResponse] = await Promise.all([
    cashier.waitForResponse(response => response.url().endsWith('/api/orders') && response.request().method() === 'POST'),
    cashier.press('#place', 'Enter')
  ]);
  assert.equal(saleResponse.status(), 201);
  const cashierSale = await saleResponse.json();
  assert.equal(cashierSale.paymentMode, 'cash');
  assert.equal(cashierSale.customer, 'Sample walk-in');
  assert.equal(cashierSale.status, 'completed');
  assert.equal((await cashier.request.get('/orders/' + cashierSale.id + '/invoice')).status(), 200);
  await cashier.press('#tab-orders', 'Enter');
  await cashier.locator('#orders tbody tr[data-row="' + cashierSale.id + '"]').waitFor();
  assert.equal(await cashier.locator('#orders button[onclick^="cancelOrder"]').count(), 0);
  await cashier.close();


  const description = 'Bulk item ' + 'LongProductName'.repeat(7);
  const largeInvoice = local('lib/invoice').render({ ...order,
    items: Array.from({ length: 65 }, (_, i) => ({
      ...order.items[i % order.items.length], name: description, description, price: 2147483647
    }))
  });
  const largeStatement = local('lib/statement').print({
    customerId: 1, name: description, openingBalance: 0, closingBalance: 139586437055,
    sales: 139586437055, reversals: 0, settlements: 0,
    entries: Array.from({ length: 65 }, (_, i) => ({
      type: 'Sale', date: '2026-12-29', reference: 'Order #' + i, note: description,
      amount: 2147483647, balance: (i + 1) * 2147483647
    }))
  });
  for (const [name, html] of [['invoice', largeInvoice], ['statement', largeStatement]]) {
    await page.route('**/layout-check-' + name, route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('/layout-check-' + name);
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('.btn-print').isVisible(), false);
    assert.deepEqual(await page.locator('.document-table table').evaluate(table => {
      const header = table.tHead;
      return [getComputedStyle(header).display, getComputedStyle(table.tBodies[0].rows[0]).breakInside,
        getComputedStyle(table).color];
    }), ['table-header-group', 'avoid', 'rgb(0, 0, 0)']);
    const pdf = await page.pdf({ preferCSSPageSize: true });
    assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length > 1);
  }
  assert.deepEqual([...failures], []);
});
