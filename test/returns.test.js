const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('partial returns, credits and provider retries', async t => {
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
      { id: 1, name: 'Sample Rice', description: 'Sample Rice 5 kg bag', sku: 'R001', category: 'Grains', hsn: '1006', price: 1300, stock: 30, reserved: 1 },
      { id: 2, name: 'Sample Tea', sku: 'T002', category: 'Drinks', hsn: '0902', price: 700, stock: 1 }
    ],
    customers: [{ id: 1, name: 'Sample Account', creditLimit: 5000 }],
    orders: [], auditLog: [], checkoutRequests: {}, settlements: [], nextOrderId: 1001, nextSettlementId: 501
  };
  initial.sandbox = true;
  fs.writeFileSync(dataFile, JSON.stringify(initial));
  const settings = require(path.join(fixture, 'config.js')).database;
  settings.client = 'sqlite';
  settings.storage = path.join(fixture, 'data', 'test.sqlite');
  store = require(path.join(fixture, 'lib/store'));
  const crypto = require('node:crypto');
  const password = crypto.randomUUID().slice(0, 12);
  await require(path.join(fixture, 'lib/staff')).setAccount('Till', 'manager', password);
  const server = require(path.join(fixture, 'server')).listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const headers = { 'Content-Type': 'application/json' };
  const post = (route, body = {}) => fetch(url + route, { method: 'POST', headers, body: JSON.stringify(body) });
  headers.cookie = (await post('login', { name: 'Till', password })).headers.get('set-cookie').split(';')[0];
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_local', RAZORPAY_KEY_SECRET: 'test',
    RAZORPAY_WEBHOOK_SECRET: 'callback' });
  const get = route => fetch(url + route, { headers });
  const line = (line, qty, resellable = true) => ({ line, qty, resellable });
  async function submit(order, lines, key) {
    const route = 'orders/' + order.id + '/returns';
    const body = { reason: 'Sample <reason>', lines };
    const preview = await (await post(route + '/preview', body)).json();
    assert.ok(preview.id, preview.error);
    Object.assign(body, { returnId: preview.id, amountPaise: preview.amountPaise });
    headers['Idempotency-Key'] = key;
    const send = () => post(route, body);
    const replies = await Promise.all([send(), send()]);
    delete headers['Idempotency-Key'];
    const saved = await replies[0].json();
    assert.equal(replies[0].status, 200, saved.error);
    assert.deepEqual(await replies[1].json(), saved);
    return saved;
  }

  const cart = { items: [{ id: 1, qty: 3 }, { id: 2, qty: 1 }], coupon: 'WELCOME' };
  const priced = await (await post('pricing/preview', cart)).json();
  const cash = await (await post('orders', cart)).json();
  assert.equal(cash.total, priced.totals.total);
  assert.equal(cash.discount, 100);
  assert.deepEqual(cash.items.map(i => i.gstPercent), [5, 18]);
  await store.transaction(db => { db.products[0].price = 50; });
  const a = await submit(cash, [line(0, 1), line(0, 1, false)], 'one');
  assert.equal(a.refund.status, 'refunded');
  assert.equal(a.staff, 'Till');
  const rice = (await store.read()).products[0];
  assert.equal(rice.stock, 28);
  assert.equal(rice.damagedReturns, 1);
  assert.equal((await post('products/1/movements', { type: 'return', qty: 1, orderId: cash.id,
    reason: 'Stock only', date: '2025-01-01', reference: 'sample' })).status, 409);
  assert.equal((await post('orders/' + cash.id + '/returns/preview', {
    reason: 'Invalid', lines: [line(0, 0.5)] })).status, 400);
  const base = 'orders/' + cash.id;
  assert.equal((await post(base + '/cancel', { reason: 'duplicate' })).status, 409);
  assert.equal((await post(base + '/returns/preview', {
    reason: 'too many', lines: [line(0, 1), line(0, 1)] })).status, 409);
  const b = await submit(cash, [line(0, 1), line(1, 1)], 'two');
  assert.equal(a.amountPaise + b.amountPaise, Math.round(cash.total * 100));
  for (const field of ['discount', 'tax', 'cgst', 'sgst']) {
    assert.equal([...a.lines, ...b.lines].reduce((n, l) => n + l[field], 0), Math.round(cash[field] * 100));
  }
  const print = await (await get('../' + base + '/invoice')).text();
  assert.match(print, /Sample &lt;reason&gt;/);
  assert.match(print, /damaged/);
  assert.ok(print.includes(cash.total.toFixed(2)));
  assert.equal((await (await get('reports/gst-reconciliation')).json()).mismatchCount, 0);

  const items = [{ id: 1, qty: 2 }];
  const khata = await (await post('orders', { items, customerId: 1, paymentMode: 'khata' })).json();
  assert.equal((await post('customers/1/settle', { amount: khata.total })).status, 201);
  const credit = await submit(khata, [line(0, 1)], 'three');
  const statement = await (await get('customers/1/statement')).json();
  assert.equal(statement.closingBalance, -credit.amountPaise / 100);
  assert.equal(statement.unitemizedBalance, 0);
  assert.equal((await store.read()).customers[0].balance, statement.closingBalance);

  const upi = await (await post('orders', { items, paymentMode: 'upi' })).json();
  await store.transaction(db => {
    const sale = db.orders.at(-1);
    sale.paymentReference = 'pay_original';
    sale.paymentStatus = 'paid';
    sale.upi.push({ status: 'paid', paymentId: sale.paymentReference });
    assert.ok(require(path.join(fixture, 'lib/orders')).complete(db, sale.id).ok);
  });
  const partial = await submit(upi, [line(0, 1)], 'four');
  assert.equal(partial.refund.status, 'pending');
  assert.equal(partial.refund.paymentReference, 'pay_original');
  const keys = [];
  let status = 'pending';
  t.mock.method(require(path.join(fixture, 'lib/razorpay')), 'request', async (path, body, key) => {
    if (path === 'payments/pay_original') return { id: 'pay_original', amount: Math.round(upi.total * 100),
      amount_refunded: 0, method: 'upi', captured: true, status: 'captured', currency: 'INR' };
    if (body) {
      keys.push(key);
      assert.equal(body.amount, partial.amountPaise);
      if (keys.length === 1) throw Error('lost response');
    } else assert.equal(path, 'refunds/rfnd_part');
    return { id: 'rfnd_part', payment_id: 'pay_original', currency: 'INR', amount: partial.amountPaise, status };
  });
  const refund = () => post('orders/' + upi.id + '/refund', { action: 'sandbox', returnId: 1 });
  assert.equal((await refund()).status, 502);
  assert.equal((await refund()).status, 200);
  assert.ok(keys[0] && keys[0] === keys[1]);
  status = 'failed';
  assert.equal((await refund()).status, 200);
  status = 'processed';
  assert.equal((await refund()).status, 200);
  assert.equal((await refund()).status, 409);
  const saved = (await store.order(upi.id)).returns[0].refund;
  assert.deepEqual(saved.history.map(h => h.status), ['pending', 'submitting', 'processing', 'failed', 'refunded']);
  assert.equal(saved.reference, 'rfnd_part');
  assert.equal(keys.length, 2);
});

test('return dialog previews mixed conditions and posts the reviewed amount', () => {
  const elements = {};
  const button = { focus() {} };
  const fields = [{ valueAsNumber: 1 }, { valueAsNumber: 1 }];
  const element = () => ({
    dataset: {}, style: {}, showModal() { this.open = true; },
    reset() {}, replaceChildren() {}, prepend() {}, append() {},
    querySelectorAll: () => fields, querySelector: () => button
  });
  const requests = [];
  const sale = { items: [{ name: 'Rice', qty: 2 }] };
  const context = {
    canAccess: grant => grant === 'orderManagement',
    session: { role: 'manager' },
    document: { getElementById: id => elements[id] ??= element(), createElement: element },
    get: (_, cb) => cb(sale), post: (url, body, cb, key) => requests.push({ url, body, cb, key }),
    openDialog: dialog => dialog.showModal(),
    showState: (id, text) => { (elements[id] ??= element()).textContent = text; },
    requestKey: () => 'example', window: { confirm: () => true }, fmtMoney: String,
    loadOrders() {}, loadProducts() {}, loadCustomersDropdown() {}, loadDashboardSummary() {}
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/returns.js'), 'utf8'), context);
  context.openReturns(12);
  context.document.getElementById('return-reason').value = 'Exchange';
  elements['return-form'].onsubmit({ preventDefault() {} });
  const preview = requests.shift();
  assert.equal(preview.url, '/api/orders/12/returns/preview');
  assert.deepEqual(Array.from(preview.body.lines, l => l.resellable), [true, false]);
  preview.cb(200, { id: 1, mode: 'cash', amountPaise: 101 });
  const commit = requests.shift();
  assert.equal(commit.url, '/api/orders/12/returns');
  assert.equal(commit.key, 'example');
  assert.equal(commit.body.amountPaise, 101);
  commit.cb(200, { ...commit.body, id: 1, mode: 'cash', refund: { amount: 1.01, status: 'refunded' } });
  assert.equal(elements['return-form'].style.display, 'none');
  assert.match(elements['return-note'].textContent, /Saved R1/);
});
