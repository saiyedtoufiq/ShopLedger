const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

test('checkout validates input and commits a retried sale only once', async (t) => {
  const root = path.join(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(__dirname, 'checkout-'));
  let store;
  t.after(async () => {
    if (store) await store.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  for (const entry of ['server.js', 'config.js', 'lib', 'routes', 'public']) {
    fs.cpSync(path.join(root, entry), path.join(fixture, entry), { recursive: true });
  }
  const dataFile = path.join(fixture, 'data', 'db.json');
  fs.mkdirSync(path.dirname(dataFile));
  const initial = {
    products: [
      { id: 1, name: 'Sample Rice', description: 'Sample Rice 5 kg bag', sku: 'R001', category: 'Grains', hsn: '1006', price: 1300, stock: 3, reserved: 2 },
      { id: 2, name: 'Sample Tea', sku: 'T002', category: 'Drinks', hsn: '0902', price: 700, stock: 1 }
    ],
    customers: [{ id: 1, name: 'Sample Account', creditLimit: 5000 }],
    orders: [], auditLog: [], checkoutRequests: {}, settlements: [], nextOrderId: 1001, nextSettlementId: 501
  };
  fs.writeFileSync(dataFile, JSON.stringify(initial));
  const settings = require(path.join(fixture, 'config.js')).database;
  settings.client = 'sqlite';
  settings.storage = path.join(fixture, 'data', 'test.sqlite');
  if (process.env.SHOPLEDGER_TEST_MYSQL === '1') {
    const moduleFile = path.join(fixture, 'lib/store.js');
    const sqlite = require(moduleFile);
    try { assert.deepEqual(await sqlite.read(), initial); }
    finally { await sqlite.close(); }
    delete require.cache[moduleFile];
    fs.writeFileSync(dataFile, '{}'); // MySQL must import the newer SQLite copy.
    settings.client = 'mysql';
    settings.mysql.database = 'shopledger_test_' + require('node:crypto').randomBytes(8).toString('hex');
    settings.mysql.host = '127.0.0.1';
    settings.mysql.port = Number(process.env.TEST_MYSQL_PORT);
    settings.mysql.username = process.env.TEST_MYSQL_USER;
    settings.mysql.password = process.env.TEST_MYSQL_PASSWORD || '';
    const { Sequelize } = require('sequelize');
    const admin = new Sequelize({ ...settings.mysql, dialect: 'mysql', logging: false, database: '' });
    const schema = admin.getQueryInterface();
    await schema.createDatabase(settings.mysql.database);
    t.after(async () => {
      try { await schema.dropDatabase(settings.mysql.database); }
      finally { await admin.close(); }
    });
  }
  store = require(path.join(fixture, 'lib/store.js'));
  const readStore = store.read;
  const writeFixture = data => store.transaction(db => Object.assign(db, data));
  await t.test('a late constraint failure rolls back stock, balances, orders and counters', async () => {
    await assert.rejects(store.transaction(db => {
      db.products[0].stock--;
      db.customers[0].balance = 900;
      for (let i = 0; i < 2; i++) db.orders.push({ id: db.nextOrderId++, paymentReference: 'duplicate' });
    }), { name: 'SequelizeUniqueConstraintError' });
    assert.deepEqual(await readStore(), initial);
  });
  const app = require(path.join(fixture, 'server.js'));
  const key = 'checkout-test-1';
  let discardResponse = true;
  const server = http.createServer((req, res) => {
    if (discardResponse && req.headers['idempotency-key'] === key) {
      discardResponse = false;
      res.end = () => res.destroy();
    }
    app(req, res);
  });
  const listen = () => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await listen();
  t.after(() => server.listening && close());

  let cookie = '';
  function request(url, options = {}) {
    options.headers = { ...options.headers, cookie };
    return fetch('http://127.0.0.1:' + server.address().port + url, options);
  }

  function post(url, body, retryKey) {
    const headers = { 'Content-Type': 'application/json' };
    if (retryKey) headers['Idempotency-Key'] = retryKey;
    return request(url, { method: 'POST', headers, body: JSON.stringify(body) });
  }

  const staff = require(path.join(fixture, 'lib/staff.js'));
  const password = require('node:crypto').randomUUID().slice(0, 12);
  await assert.rejects(staff.setAccount('Till', 'cashier', password.slice(0, 7)), /8 to 12/);
  await assert.rejects(staff.setAccount('Till', 'cashier', password + 'x'), /8 to 12/);
  await staff.setAccount('Till', 'cashier', password.slice(0, 8));
  assert.ok(await staff.authenticate('Till', password.slice(0, 8)));
  async function login(name) {
    const response = await post('/api/login', { name, password });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    cookie = response.headers.get('set-cookie').split(';')[0];
    assert.equal((await response.json()).name, name);
  }
  assert.equal((await request('/api/orders')).status, 401);
  assert.equal((await request('/orders/1001/invoice')).status, 401);
  await staff.setAccount('Clerk', 'manager', password);
  await staff.setAccount('Till', 'cashier', password);
  await staff.setAccount('Reviewer', 'admin', password);
  assert.equal((await post('/api/login', { name: 'Clerk', password: 'bad' })).status, 401);
  assert.equal((await request('/api/activity')).status, 401);
  await login('Till');
  assert.equal((await request('/api/activity')).status, 403);
  assert.equal((await post('/api/products/1/movements', {})).status, 403);
  for (const url of ['/api/customers', '/api/customers/1/statement?format=print',
    '/api/products?archived=all', '/api/products/1/movements', '/api/reports/dashboard',
    '/api/reports/gst-reconciliation', '/api/reports/daily', '/api/staff/permissions']) {
    assert.equal((await request(url)).status, 403, url);
  }
  for (const url of ['/api/customers/1/settle', '/api/reports/daily/close', '/api/reports/daily/match',
    '/api/staff/permissions', '/api/orders/1/returns/preview']) {
    assert.equal((await post(url, {})).status, 403, url);
  }
  const checkoutAccounts = await request('/api/checkout/customers').then(response => response.json());
  assert.ok(checkoutAccounts.customers.length);
  assert.deepEqual(Object.keys(checkoutAccounts.customers[0]).sort(), ['id', 'name']);
  assert.equal((await request('/api/checkout/status')).status, 200);
  assert.equal((await request('/api/orders')).status, 200);
  assert.equal((await post('/api/customers', { name: 'Sample' })).status, 403);
  assert.equal((await post('/api/products', {})).status, 403);
  assert.equal((await post('/api/orders/1/cancel', { staff: 'Reviewer', reason: 'X' })).status, 403);
  assert.equal((await post('/api/orders/1/refund', {})).status, 403);
  assert.equal((await request('/api/admin/export')).status, 403);
  assert.equal((await request('/api/orders', { headers: { 'X-Desk-User': 'Clerk' } })).status, 401);
  assert.equal((await post('/api/logout', {})).status, 200);
  assert.equal((await request('/api/orders')).status, 401);
  await login('Clerk');
  assert.equal((await request('/api/admin/export')).status, 403);
  assert.equal((await request('/api/activity')).status, 200);
  for (const url of ['/', '/api/products', '/api/customers', '/api/orders', '/api/reports/dashboard']) {
    const response = await request(url);
    assert.equal(response.status, 200);
    await response.text();
  }
  for (const search of ['rice', 'R001', 'grains', '1006']) {
    const catalog = await request('/api/products?search=' + search).then(response => response.json());
    assert.deepEqual(catalog.map(product => [product.id, product.sellable]), [[1, 1]]);
  }

  const sale = {
    items: [{ id: 1, qty: 1, price: 0.01 }, { id: 2, qty: 1 }],
    coupon: 'SAVE10', customerId: 1, customer: 'Ignored name', paymentMode: 'khata'
  };
  for (const [field, value] of [['customerEmail', 'not-an-email'], ['customerPhone', '+1 ABC']]) {
    const response = await post('/api/orders', { ...sale, [field]: value });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).field, field);
  }
  for (const items of [null, {}, [null], [{ id: true, qty: 1 }], [{ id: 987, qty: 1 }],
    ...[undefined, 0, -1, 1.5, '1 box', true, [1]].map(qty => [{ id: 1, qty }])]) {
    for (const url of ['/api/orders', '/api/pricing/preview']) {
      const invalid = await post(url, { ...sale, items });
      assert.equal(invalid.status, 400);
      assert.ok((await invalid.json()).error);
    }
  }
  for (const fields of [{ paymentMode: 'card' }, { paymentMode: 1 }, { customerId: null },
    { customerId: 99, paymentMode: 'cash' }, { customerId: [1] }, { coupon: 'UNKNOWN' }]) {
    const invalid = await post('/api/orders', { ...sale, ...fields });
    assert.equal(invalid.status, 400);
    assert.ok((await invalid.json()).error);
  }
  for (const url of ['/api/orders', '/api/pricing/preview']) {
    const overStock = await post(url, { ...sale, items: [sale.items[0], sale.items[0]] });
    assert.equal(overStock.status, 409);
    assert.match((await overStock.json()).error, /Sample Rice/);
  }
  assert.deepEqual(await readStore(), initial);

  const preview = await post('/api/pricing/preview', sale).then(response => response.json());
  assert.equal(preview.totals.discount, 150);
  assert.deepEqual(preview.totals.lines.map(line => line.gstPercent), [5, 18]);
  for (const invalidSale of [{ ...sale, coupon: 'UNKNOWN' }, { ...sale, coupon: 'DIWALI20' },
    { ...sale, coupon: 'WHOLESALE15', items: [{ id: 2, qty: 1 }] }, { ...sale, coupon: ['SAVE10'] }]) {
    const invalidPreview = await post('/api/pricing/preview', invalidSale);
    assert.equal(invalidPreview.status, 200);
    const invalid = await invalidPreview.json();
    assert.equal(invalid.couponStatus.valid, false);
    assert.deepEqual(invalid.totals, (await post('/api/pricing/preview', { ...invalidSale, coupon: '' })
      .then(response => response.json())).totals);
    const rejected = await post('/api/orders', invalidSale);
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, invalid.couponStatus.error);
  }
  assert.deepEqual(await readStore(), initial);

  const responses = await Promise.allSettled([post('/api/orders', sale, key), post('/api/orders', sale, key)]);
  assert.equal(responses.filter(response => response.status === 'rejected').length, 1);
  const saved = responses.find(response => response.status === 'fulfilled').value;
  assert.equal(saved.status, 201);
  const order = await saved.json();
  assert.equal(order.id, 1001);
  assert.equal(order.customer, 'Sample Account');
  assert.equal(order.items[0].price, 1300);
  assert.equal(order.items[0].description, 'Sample Rice 5 kg bag');
  assert.deepEqual(order.items, preview.totals.lines);
  for (const field of ['subtotal', 'discount', 'taxable', 'tax', 'cgst', 'sgst', 'total']) {
    assert.equal(order[field], preview.totals[field]);
  }

  await close();
  await listen();
  const retry = await post('/api/orders', sale, key);
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), order);
  const conflict = await post('/api/orders', { ...sale, coupon: '' }, key);
  assert.equal(conflict.status, 409);
  await conflict.json();

  const persisted = await readStore();
  assert.deepEqual(persisted.orders, [order]);
  assert.deepEqual(persisted.products.map(product => product.stock), [2, 0]);
  assert.equal(persisted.customers[0].balance, order.total);
  assert.equal(persisted.nextOrderId, 1002);
  assert.equal(persisted.auditLog.length, 1);

  const invoiceUrl = '/orders/1001/invoice';
  const invoice = await request(invoiceUrl).then(response => response.text());
  for (const [label, key] of [['Taxable Subtotal', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'],
    ['Total GST', 'tax'], ['Invoice Total', 'total']]) {
    assert.ok(invoice.includes(label + '</td><td class="r">₹' + preview.totals[key].toFixed(2)));
  }
  assert.match(invoice, /Sample Rice 5 kg bag/);
  assert.ok(!invoice.includes('Accountant Reconciliation Notice'));

  // Catalog and pricing-rule updates must leave already-issued invoices reproducible.
  persisted.products[0].name = 'Renamed rice';
  persisted.products[0].price = 5000;
  await writeFixture(persisted);
  const config = require(path.join(fixture, 'config.js'));
  config.tax.hsnSlabs['1006'] = 18;
  config.coupons.SAVE10.active = false;
  assert.equal(await request(invoiceUrl).then(response => response.text()), invoice);

  const recon = await request('/api/reports/gst-reconciliation').then(response => response.json());
  const row = recon.rows[0];
  assert.equal(row.orderId, order.id);
  assert.equal(row.matched, true);
  for (const field of ['Subtotal', 'Discount', 'Taxable', 'Tax', 'Cgst', 'Sgst', 'Total']) {
    assert.equal(row['invoice' + field], preview.totals[field.toLowerCase()]);
  }

  const cancelled = await post('/api/orders/1001/cancel', { staff: 'Clerk', reason: 'Duplicate' });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, 'cancelled');
  assert.deepEqual(await post('/api/orders', sale, key).then(response => response.json()), order);
  const afterCancel = await readStore();
  assert.equal(afterCancel.orders[0].status, 'cancelled');
  assert.deepEqual(afterCancel.products.map(product => product.stock), [3, 1]);
  assert.equal(afterCancel.customers[0].balance, 0);

  const audit = { staff: 'Forged', reason: 'Duplicate' };
  assert.equal((await post('/api/orders/1001/cancel', audit)).status, 409);
  assert.deepEqual(await readStore(), afterCancel);

  await t.test('last units are held once, billed at completion, and reversed once', async () => {
    const pending = { ...sale, status: 'pending', coupon: '' };
    const results = await Promise.all([post('/api/orders', pending), post('/api/orders', pending)]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const hold = await results.find(r => r.status === 201).json();
    assert.equal(Date.parse(hold.expiresAt) - Date.parse(hold.createdAt), 86400000);
    const url = '/api/orders/' + hold.id;
    const state = async () => {
      const db = await readStore();
      return [db.products.map(p => [p.stock, p.reserved || 0]), db.customers[0].balance];
    };
    const released = [[[3, 2], [1, 0]], 0];
    assert.deepEqual(await state(), [[[3, 3], [1, 1]], 0]);
    const dashboard = async () => (await (await request('/api/reports/dashboard')).json()).summary;
    const summary = await dashboard();
    assert.equal(summary.nextExpiry, hold.expiresAt);
    assert.equal(summary.pendingValue, hold.total);
    assert.equal(summary.grossRevenue, 0);
    // The earlier price increase now exceeds the account limit.
    assert.equal((await post(url + '/complete', {})).status, 409);
    assert.deepEqual(await state(), [[[3, 3], [1, 1]], 0]);
    const approved = await readStore();
    approved.customers[0].creditLimit = 10000;
    await writeFixture(approved);
    assert.equal((await post(url + '/complete', {})).status, 200);
    assert.equal((await post(url + '/complete', {})).status, 409);
    assert.deepEqual(await state(), [[[2, 2], [0, 0]], hold.total]);
    assert.equal((await dashboard()).grossRevenue, hold.total);
    assert.equal((await post(url + '/cancel', {})).status, 400);
    const cancelled = await (await post(url + '/cancel', audit)).json();
    assert.equal(cancelled.cancelledBy, 'Clerk');
    assert.equal(cancelled.cancelReason, audit.reason);
    assert.ok(Date.parse(cancelled.cancelledAt));
    assert.deepEqual(await state(), released);

    for (const expire of [false, true]) {
      const next = await (await post('/api/orders', pending)).json();
      const base = '/api/orders/' + next.id;
      if (expire) {
        const db = await readStore();
        db.orders.at(-1).expiresAt = new Date(0).toISOString();
        await writeFixture(db);
        assert.equal((await post(base + '/complete', {})).status, 409);
        assert.equal((await readStore()).orders.at(-1).status, 'expired');
      } else {
        assert.equal((await post(base + '/cancel', audit)).status, 200);
      }
      assert.equal((await post(base + '/cancel', audit)).status, 409);
      assert.equal((await post(base + '/complete', {})).status, 409);
      assert.deepEqual(await state(), released);
    }
  });

  await t.test('cancellation preserves an existing settlement as account credit', async () => {
    const completed = await (await post('/api/orders', { ...sale, coupon: '' })).json();
    assert.equal((await post('/api/customers/1/settle', { amount: '50', mode: 'cash' })).status, 201);
    assert.equal((await readStore()).customers[0].balance, completed.total - 50);
    assert.equal((await post('/api/orders/' + completed.id + '/cancel', audit)).status, 200);
    assert.equal((await readStore()).customers[0].balance, -50);
    assert.equal((await readStore()).customers[0].totalSettled, 50);
    assert.deepEqual((await readStore()).products.map(p => p.stock), [3, 1]);
  });

  await t.test('historical dates, invalid ranges, search and manual UPI refunds', async () => {
    const db = await readStore();
    db.orders.push(
      { id: 91, date: '31/12/2023', customer: 'Sample', coupon: 'OLD' },
      { id: 92, date: '1/1/2024', status: 'completed', paymentMode: 'upi',
        paymentStatus: 'confirmed', paymentReference: 'PAY1', total: 12, items: [{ productId: '2', qty: 1 }] },
      { id: 93, date: '2024-02-01', status: 'cancelled' }
    );
    await writeFixture(db);
    for (const [query, ids] of [
      ['from=2023-12-31&to=2024-01-01', [92, 91]],
      ['from=2024-01-01&to=2024-02-01', [93, 92]],
      ['search=%2392', [92]], ['search=sample&status=completed&to=2024-01-01', [91]], ['search=old', [91]]
    ]) {
      const rows = await (await request('/api/orders?' + query)).json();
      assert.deepEqual(rows.map(o => o.id), ids);
    }
    for (const query of ['from=2024-02-30', 'to=bad', 'from=2024-01-01&to=2023-12-31']) {
      assert.equal((await request('/api/orders?' + query)).status, 400);
    }
    const cancelled = await (await post('/api/orders/92/cancel', audit)).json();
    assert.equal(cancelled.refund.status, 'pending');
    assert.equal(cancelled.refund.paymentReference, 'PAY1');
    const queue = await (await request('/api/orders?status=refunds')).json();
    assert.deepEqual(queue.map(o => o.id), [92]);
    const refund = { action: 'record', paymentReference: 'PAY1', amountPaise: 1200, reference: 'REF1' };
    assert.equal((await post('/api/orders/92/refund', { ...refund, amountPaise: 1 })).status, 400);
    assert.equal((await post('/api/orders/92/refund', { ...refund, paymentReference: 'PAY2' })).status, 409);
    assert.equal((await post('/api/orders/92/refund', refund)).status, 200);
    assert.equal((await post('/api/orders/92/refund', refund)).status, 409);
    const stored = async () => (await readStore()).orders.find(o => o.id === 92).refund;
    assert.equal((await stored()).status, 'awaiting_approval');
    const approval = { ...refund, action: 'approve' };
    assert.equal((await post('/api/orders/92/refund', approval)).status, 403);
    await login('Reviewer');
    assert.equal((await post('/api/orders/92/refund', approval)).status, 200);
    assert.equal((await post('/api/orders/92/refund', approval)).status, 409);
    assert.equal((await stored()).reference, 'REF1');
    assert.equal((await stored()).approvedBy, 'Reviewer');
    assert.equal((await stored()).status, 'refunded');
    const exported = await (await request('/api/admin/export')).json();
    assert.ok(exported.orders);
    assert.ok(!JSON.stringify(exported).includes('digest'));
    assert.equal((await readStore()).products[1].stock, 2);
  });

  await t.test('refund verification rejects mismatches and resumes a lost submission without duplicate effects', async t => {
    const provider = require(path.join(fixture, 'lib/razorpay.js'));
    const db = await readStore();
    db.orders.push({ id: 94, paymentMode: 'upi', total: 12, status: 'cancelled',
      refund: { amount: 12, status: 'review' } });
    await writeFixture(db);
    const submit = () => post('/api/orders/94/refund', { action: 'sandbox', paymentReference: 'pay_94' });
    const record = async () => (await readStore()).orders.at(-1).refund;
    assert.equal((await submit()).status, 503);
    assert.equal((await post('/api/orders/94/refund', { action: 'record', amountPaise: 1200,
      paymentReference: 'PAY9', reference: 'ref1' })).status, 409);
    t.mock.method(provider, 'available', () => true);
    const payment = { id: 'pay_94', method: 'upi', amount: 1200, amount_refunded: 0,
      status: 'captured', captured: true, currency: 'INR', notes: { shopledger_order_id: '94' } };
    const providerRefund = { id: 'rfnd_94', payment_id: 'pay_94', amount: 1200, currency: 'INR', status: 'pending' };
    let mismatch = {};
    let sends = 0;
    let release;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    t.mock.method(provider, 'request', async (url, body, key) => {
      if (url === 'payments/pay_94') return { ...payment, ...mismatch };
      if (url === 'refunds/rfnd_94') return providerRefund;
      assert.equal(url, 'payments/pay_94/refund');
      assert.equal(key, (await record()).key);
      assert.deepEqual(body, { amount: 1200, speed: 'normal' });
      if (++sends === 1) {
        entered();
        await new Promise(resolve => { release = resolve; });
        throw Error('Lost provider response');
      }
      return providerRefund;
    });
    for (mismatch of [{ amount: 1 }, { notes: {} }, { currency: 'USD' }, { method: 'card' },
      { amount_refunded: 1 }, { captured: false }, { id: 'pay_95' }]) {
      assert.equal((await submit()).status, 409);
      assert.equal((await record()).status, 'review');
    }
    mismatch = {};
    const first = submit();
    await started;
    assert.equal((await submit()).status, 409);
    const savedKey = (await record()).key;
    release();
    assert.equal((await first).status, 502);
    assert.equal((await submit()).status, 200);
    assert.equal((await record()).key, savedKey);
    assert.equal((await record()).status, 'processing');
    providerRefund.payment_id = 'pay_95';
    assert.equal((await submit()).status, 409);
    providerRefund.payment_id = 'pay_94';
    providerRefund.status = 'processed';
    assert.equal((await submit()).status, 200);
    assert.equal((await record()).status, 'refunded');
    assert.equal((await submit()).status, 409);
    assert.equal(sends, 2);
  });

  await t.test('Razorpay test transport sends only a fixed endpoint and stable operation key', async t => {
    const provider = require(path.join(fixture, 'lib/razorpay.js'));
    const env = { RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET };
    t.after(() => {
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    process.env.RAZORPAY_KEY_ID = 'rzp_live_invalid';
    process.env.RAZORPAY_KEY_SECRET = 'synthetic';
    assert.equal(provider.available({ sandbox: true }), false);
    process.env.RAZORPAY_KEY_ID = 'rzp_test_synthetic';
    assert.equal(provider.available({}), false);
    assert.equal(provider.available({ sandbox: true }), true);
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'https://api.razorpay.com/v1/payments/pay_94/refund');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['X-Refund-Idempotency'], 'unique-operation');
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { amount: 1200, speed: 'normal' });
      return { ok: true, json: async () => ({ status: 'pending' }) };
    });
    const result = await provider.request('payments/pay_94/refund', { amount: 1200, speed: 'normal' }, 'unique-operation');
    assert.equal(result.status, 'pending');
  });

  let savedProductId, savedHistory;
  await t.test('catalog, concurrent checkout and inventory history survive reopening', async () => {
    const url = '/api/products';
    const product = { sku: 'BOX-1', name: 'Sample box', category: 'Packaging', price: 10.25,
      hsn: '0902', openingQuantity: 2, reorderLevel: 0 };
    for (const invalid of [{ sku: ' ' }, { name: '' }, { category: ' ' }, { hsn: 'xyz' },
      { price: 0 }, { price: 1.001 }, { openingQuantity: -1 }, { reorderLevel: 0.5 }]) {
      assert.equal((await post(url, { ...product, ...invalid })).status, 400);
    }
    const created = await post(url, product);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const base = url + '/' + id;
    assert.equal((await post(url, { ...product, sku: ' box-1 ' })).status, 409);
    const move = (type, qty, orderId) => post(base + '/movements',
      { type, qty, orderId, date: '2026-01-01', reason: 'Test stock', reference: 'REF-1' });
    assert.equal((await move('receipt', 4)).status, 200);
    assert.equal((await move('damage', 7)).status, 409);
    assert.equal((await move('damage', 1)).status, 200);
    assert.equal((await move('count', 4)).status, 200);
    const sale = { items: [{ id, qty: 1 }, { id, qty: 3 }] };
    assert.equal((await post('/api/orders', { items: [...sale.items, { id, qty: 1 }] })).status, 409);
    const preview = await (await post('/api/pricing/preview', sale)).json();
    const attempts = await Promise.all([post('/api/orders', sale), post('/api/orders', sale)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409]);
    const order = await attempts.find(r => r.ok).json();
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].qty, 4);
    assert.equal(order.total, preview.totals.total);
    const catalog = async () => (await (await request(url)).json()).find(p => p.id === id);
    assert.equal((await catalog()).lowStock, true);
    assert.equal((await post(base + '/edit', { name: 'Changed', price: 30 })).status, 200);
    assert.equal((await move('return', 1, order.id)).status, 200);
    assert.equal((await move('return', 4, order.id)).status, 409);
    assert.equal((await catalog()).lowStock, false);
    assert.equal((await post(base + '/archive', {})).status, 200);
    assert.equal(await catalog(), undefined);
    for (const path of ['/api/orders', '/api/pricing/preview']) {
      assert.equal((await post(path, { items: [{ id, qty: 1 }] })).status, 400);
    }
    const original = '/api/orders/' + order.id;
    assert.deepEqual((await (await request(original)).json()).items, order.items);
    assert.equal((await post(original + '/cancel', { reason: 'Duplicate' })).status, 200);
    const history = await (await request(base + '/movements')).json();
    assert.deepEqual(history.movements.map(m => m.delta), [2, 4, -1, -1, -4, 1, 3]);
    assert.equal(history.stock, 4);
    savedProductId = id;
    savedHistory = history;
  });

  let accountId;
  await t.test('khata payments, retries, account history and statement exports agree', async () => {
    const url = '/api/customers';
    const created = await post(url, { name: 'Sample buyer', openingBalance: '100.50', creditLimit: 5000 });
    assert.equal(created.status, 201);
    accountId = (await created.json()).id;
    const base = url + '/' + accountId;
    const settle = base + '/settle';
    const statement = base + '/statement';
    for (const amount of [0, '-1', '0.001', '1e1', true, [], ' ', Infinity]) {
      assert.equal((await post(settle, { amount })).status, 400);
    }
    for (const fields of [{ mode: 'card' }, { date: '2024-02-30' }, { note: [] }, { reference: 1 }]) {
      assert.equal((await post(settle, { amount: 1, ...fields })).status, 400);
    }
    assert.equal((await post(settle, { amount: 100.51 })).status, 409);
    const payment = { amount: '20.25', mode: 'upi', date: '2023-12-31', reference: 'UPI-1', note: 'Part payment' };
    const paid = await Promise.all([1, 2].map(async () => (await post(settle, payment, 'pay-1')).json()));
    assert.equal(paid[0].settlement.id, paid[1].settlement.id);
    assert.equal(paid[0].customer.balance, 80.25);
    assert.equal((await post(settle, { ...payment, amount: 2 }, 'pay-1')).status, 409);
    assert.equal((await post(settle, payment)).status, 409);
    const bill = { customerId: accountId, paymentMode: 'khata', items: [{ id: 2, qty: 1 }], status: 'pending' };
    const pending = await (await post('/api/orders', bill, 'khata-hold')).json();
    const action = '/api/orders/' + pending.id;
    const read = async (query = '') => (await request(statement + query)).json();
    assert.equal((await read()).sales, 0);
    assert.equal((await post(action + '/complete', {})).status, 200);
    assert.equal((await post(action + '/complete', {})).status, 409);
    assert.equal((await read()).sales, pending.total);
    assert.equal((await post(base + '/edit', { balance: 0 })).status, 400);
    assert.equal((await post(base + '/edit', { name: 'Renamed buyer' })).status, 200);
    assert.equal((await post(base + '/archive', {})).status, 200);
    assert.equal((await post('/api/orders', bill)).status, 400);
    assert.equal((await (await request(action)).json()).customer, 'Sample buyer');
    assert.equal((await post(action + '/cancel', audit)).status, 200);
    assert.equal((await post(action + '/cancel', audit)).status, 409);
    assert.equal((await post(settle, { amount: 30, mode: 'neft', reference: 'Bank-1', date: '2024-01-01' })).status, 201);
    assert.equal((await post(settle, { amount: '0.25', mode: 'cash', note: '=test', reference: 'Receipt-1' })).status, 201);
    const report = await read();
    assert.equal(report.archived, true);
    assert.equal(report.unitemizedBalance, 0);
    assert.equal(report.openingBalance, 100.5);
    assert.equal(report.sales, pending.total);
    assert.equal(report.reversals, pending.total);
    assert.equal(report.settlements, 50.5);
    assert.equal(report.closingBalance, 50);
    assert.equal(report.entries.length, 5);
    let running = 10050;
    for (const e of report.entries) {
      running += Math.round(e.amount * 100);
      assert.equal(e.balance, running / 100);
    }
    const period = await read('?from=2024-01-01&to=2024-01-01');
    assert.equal(period.openingBalance, 80.25);
    assert.equal(period.closingBalance, 50.25);
    assert.equal(period.entries.length, 1);
    assert.equal((await request(statement + '?from=2024-01-01&to=2023-12-31')).status, 400);
    const print = await (await request(statement + '?format=print')).text();
    assert.match(print, /Closing balance.*50.00/);
    assert.match(print, /UPI-1/);
    const csv = await request(statement + '?format=csv');
    assert.match(csv.headers.get('content-disposition'), /attachment/);
    const text = await csv.text();
    assert.match(text, /Closing balance.*50.00/);
    assert.match(text, /'=test/);
    assert.match(text, /Bank-1/);
  });

  await t.test('activity retains staff, reasons and records across pages and IST dates', async () => {
    const search = async query => {
      const response = await request('/api/activity?' + query);
      assert.equal(response.status, 200);
      return response.json();
    };
    const cancellation = await search('actor=clerk&action=order_cancelled&record=Order%20%2392');
    assert.equal(cancellation.total, 1);
    assert.equal(cancellation.entries[0].reason, 'Duplicate');
    assert.ok(Date.parse(cancellation.entries[0].ts));
    assert.equal((await search('actor=Forged')).total, 0);
    assert.equal((await search('action=refund_refunded&record=92')).entries[0].actor, 'Reviewer');
    assert.equal((await search('action=store_exported')).total, 1);
    assert.equal((await search('action=statement_exported')).total, 2);
    assert.equal((await search('action=product_movement')).entries[0].reason, 'Test stock');
    assert.equal((await search('action=khata_settlement')).entries[0].reason, '=test');
    assert.equal((await request('/api/activity?from=2025-02-29')).status, 400);
    await store.transaction(db => {
      for (let i = 0; i < 101; i++) store.appendAudit(db, 'SAMPLE', String(i));
      db.auditLog[0].ts = '2024-12-31T18:30:00Z';
      db.auditLog[1].ts = '2024-12-31T18:29:59Z';
    }, ['auditLog']);
    assert.equal((await search('action=sample&page=3')).entries[0].details, '0');
    assert.equal((await search('action=store_exported')).total, 1);
    const day = await search('from=2025-01-01&to=2025-01-01&action=sample');
    assert.deepEqual(day.entries.map(e => e.details), ['100']);
  });

  await t.test('administrator manages manager permissions for existing sessions', async () => {
    await login('Clerk');
    const managerCookie = cookie;
    assert.equal((await request('/api/customers')).status, 200);
    assert.equal((await post('/api/staff/permissions', { manager: [], expected: [] })).status, 403);

    // A separate signed-in administrator edits the policy while the manager remains signed in.
    cookie = '';
    await login('Reviewer');
    const adminCookie = cookie;
    const settings = await request('/api/staff/permissions').then(response => response.json());
    assert.equal((await post('/api/staff/permissions', { manager: ['admin'], expected: settings.manager })).status, 400);
    assert.equal((await post('/api/staff/permissions', { manager: ['daily'], expected: settings.manager })).status, 200);
    assert.equal((await post('/api/staff/permissions', { manager: ['inventory'], expected: settings.manager })).status, 409);
    assert.equal((await post('/api/staff/permissions', { manager: ['daily'], expected: settings.manager })).status, 200);
    assert.equal((await request('/api/customers')).status, 200);

    cookie = managerCookie;
    const session = await request('/api/session').then(response => response.json());
    assert.deepEqual(session.permissions, ['sales', 'orders', 'daily']);
    for (const url of ['/api/customers', '/api/reports/dashboard', '/api/products?archived=all',
      '/api/activity', '/api/staff', '/api/admin/export']) assert.equal((await request(url)).status, 403, url);
    assert.equal((await post('/api/orders/1001/cancel', { reason: 'Permission check' })).status, 403);
    assert.equal((await request('/api/reports/daily')).status, 200);
    assert.equal((await request('/api/orders')).status, 200);
    assert.equal((await request('/orders/1001/invoice')).status, 200);

    cookie = adminCookie;
    assert.equal((await post('/api/staff/permissions', { manager: [], expected: ['daily'] })).status, 200);
    assert.equal((await post('/api/staff/permissions', { manager: ['daily'], expected: [] })).status, 200);
    const events = (await readStore()).auditLog.filter(event => event.action === 'ROLE_PERMISSIONS_UPDATED');
    assert.equal(events.length, 3);
    assert.ok(events.every(event => event.actor === 'Reviewer'));
  });

  await t.test('staff creation requires an administrator and never overwrites an existing account', async () => {
    await login('Till');
    assert.equal((await post('/api/staff', { name: 'NewDesk', role: 'manager', password })).status, 403);
    await login('Reviewer');
    const rejected = await post('/api/staff', { name: 'NewDesk', role: 'owner', password });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).field, 'role');
    const attempts = await Promise.all([
      post('/api/staff', { name: 'NewDesk', role: 'manager', password }),
      post('/api/staff', { name: 'NewDesk', role: 'manager', password })
    ]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [201, 409]);
    assert.deepEqual(await attempts.find(response => response.status === 201).json(),
      { name: 'NewDesk', role: 'manager' });
    const duplicate = await post('/api/staff', { name: 'NewDesk', role: 'admin', password: require('node:crypto').randomUUID().slice(0, 12) });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).field, 'name');
    assert.equal((await staff.authenticate('NewDesk', password)).role, 'manager');
    const events = (await readStore()).auditLog.filter(event => event.action === 'STAFF_ACCOUNT_CREATED');
    assert.equal(events.length, 1);
    assert.equal(events[0].actor, 'Reviewer');
    assert.equal(events[0].record, 'Staff account NewDesk');
    assert.ok(!JSON.stringify(events[0]).includes(password));
  });

  await t.test('credential rotation and expiry invalidate existing sessions', async t => {
    await staff.setAccount('Reviewer', 'cashier', password);
    assert.equal((await request('/api/session')).status, 401);
    await login('Till');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 9 * 3600000);
    assert.equal((await request('/api/session')).status, 401);
  });
  await t.test('stock and history persist across a store restart', async () => {
    await close();
    await store.close();
    const moduleFile = path.join(fixture, 'lib/store.js');
    delete require.cache[moduleFile];
    store = require(moduleFile);
    const restarted = await store.read();
    assert.deepEqual(await store.managerPermissions(), ['daily']);
    const account = restarted.customers.find(c => c.id === accountId);
    assert.equal(account.balance, 50);
    assert.equal(account.totalSettled, 50.5);
    assert.equal(restarted.settlements.filter(s => s.customerId === accountId).length, 3);
    assert.equal(restarted.settlements.find(s => s.requestKey === 'pay-1').customerName, 'Sample buyer');
    const saved = restarted.products.find(p => p.id === savedProductId);
    assert.equal(saved.stock, 4);
    assert.equal(saved.archived, true);
    assert.deepEqual(saved.movements, savedHistory.movements);
  });
});
