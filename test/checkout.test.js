const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

test('checkout validates input and commits a retried sale only once', async (t) => {
  const root = path.join(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(__dirname, 'checkout-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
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
    orders: [], auditLog: [], settlements: [], nextOrderId: 1001, nextSettlementId: 501
  };
  fs.writeFileSync(dataFile, JSON.stringify(initial));
  const readStore = () => JSON.parse(fs.readFileSync(dataFile, 'utf8'));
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

  function request(url, options) {
    return fetch('http://127.0.0.1:' + server.address().port + url, options);
  }

  function post(url, body, retryKey) {
    const headers = { 'Content-Type': 'application/json' };
    if (retryKey) headers['Idempotency-Key'] = retryKey;
    return request(url, { method: 'POST', headers, body: JSON.stringify(body) });
  }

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
  assert.deepEqual(readStore(), initial);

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
  assert.deepEqual(readStore(), initial);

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

  const persisted = readStore();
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
  fs.writeFileSync(dataFile, JSON.stringify(persisted));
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

  const cancelled = await post('/api/orders/1001/cancel', {});
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, 'cancelled');
  assert.deepEqual(await post('/api/orders', sale, key).then(response => response.json()), order);
  const afterCancel = readStore();
  assert.equal(afterCancel.orders[0].status, 'cancelled');
  assert.deepEqual(afterCancel.products.map(product => product.stock), [3, 1]);
  assert.equal(afterCancel.customers[0].balance, 0);
});
