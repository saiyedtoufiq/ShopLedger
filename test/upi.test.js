const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('UPI payment lifecycle', async t => {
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
      { id: 1, name: 'Sample Rice', description: 'Sample Rice 5 kg bag', sku: 'R001', category: 'Grains', hsn: '1006', price: 1300, stock: 3, reserved: 1 },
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
  await require(path.join(fixture, 'lib/staff')).setAccount('Till', 'cashier', password);
  const server = require(path.join(fixture, 'server')).listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const headers = { 'Content-Type': 'application/json' };
  const post = (route, body = {}) => fetch(url + route, { method: 'POST', headers, body: JSON.stringify(body) });
  headers.cookie = (await post('login', { name: 'Till', password })).headers.get('set-cookie').split(';')[0];
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_local', RAZORPAY_KEY_SECRET: 'test',
    RAZORPAY_WEBHOOK_SECRET: 'callback' });
  const codes = {};
  const payments = {};
  t.mock.method(require(path.join(fixture, 'lib/razorpay')), 'request', async (path, body) => {
    if (body) {
      const id = 'qr_' + Object.keys(codes).length;
      payments[id] = [];
      return codes[id] = { ...body, id, status: 'active', image_url: 'https://example.org/qr',
        payments_count_received: 0 };
    }
    const id = path.split('/')[2];
    return path.includes('?') ? { items: payments[id] } : codes[id];
  });
  const create = async id => (await post('orders', { items: [{ id, qty: 1 }], paymentMode: 'upi', total: 1 })).json();
  const order = await create(1);
  assert.equal(order.status, 'pending');
  const route = 'orders/' + order.id;
  assert.equal((await post(route + '/complete')).status, 409);
  const sync = async retry => (await post(route + '/upi', { retry })).json();
  const first = (await sync()).upi[0];
  assert.equal(first.amount, Math.round(order.total * 100));
  assert.deepEqual((await sync()).upi, [first]);
  assert.equal((await post(route + '/upi', { retry: first.qrId })).status, 409);
  assert.equal((await store.read()).products[0].stock, 3);
  codes.qr_0.status = 'closed';
  assert.equal((await sync()).paymentStatus, 'expired');
  assert.equal((await sync('qr_0')).upi.length, 2);
  const p = { id: 'pay_1', amount: first.amount, currency: 'INR', method: 'upi', status: 'captured',
    captured: true, amount_refunded: 0, acquirer_data: { rrn: '123' }, created_at: Math.floor(Date.now()/1000) };
  const notify = (id, payment, valid = true) => {
    const body = JSON.stringify({ event: 'qr_code.credited', payload: {
      qr_code: { entity: { id } }, payment: { entity: payment } } });
    const signature = crypto.createHmac('sha256', valid ? 'callback' : 'invalid').update(body).digest('hex');
    return fetch(url + 'upi/webhook', { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature } });
  };
  payments.qr_1.push(p);
  assert.equal((await notify('qr_1', p, false)).status, 401);
  assert.equal((await sync()).status, 'completed');
  assert.equal((await notify('qr_1', p)).status, 200);
  const late = { ...p, id: 'pay_2' };
  payments.qr_0.push(late);
  await notify('qr_0', late);
  const saved = await store.order(order.id);
  assert.equal(saved.upiReviews[0].reason, 'Multiple payments');
  assert.equal(saved.upi[1].rrn, '123');
  assert.equal((await store.read()).products[0].stock, 2);
  const other = await create(2);
  await post('orders/' + other.id + '/upi');
  const wrong = { ...p, id: 'pay_3', amount: 1 };
  payments.qr_2.push(wrong);
  await notify('qr_2', wrong);
  assert.match((await store.order(other.id)).upiReviews[0].reason, /mismatch/);
  assert.equal((await store.read()).products[1].stock, 1);
  const third = await create(1);
  const path3 = 'orders/' + third.id + '/upi';
  await post(path3);
  codes.qr_3.status = 'closed';
  payments.qr_3.push({ ...p, id: 'pay_4', status: 'failed', captured: false });
  assert.equal((await (await post(path3)).json()).paymentStatus, 'failed');
  assert.equal((await post(path3, { retry: 'qr_3' })).status, 200);
  const delayed = { ...p, id: 'pay_5' };
  payments.qr_3.push(delayed);
  await notify('qr_3', delayed);
  assert.equal((await store.order(third.id)).upiReviews[0].reason, 'Late payment');
  assert.equal((await store.read()).products[0].stock, 2);
});

test('POS refresh restores the QR and reconnects without retrying checkout', () => {
  const storage = new Map();
  const source = fs.readFileSync(path.join(__dirname, '../public/js/upi.js'), 'utf8');
  const elements = {};
  const calls = [];
  let timer;
  function reload() {
    const element = id => elements[id] ??= {
      style: { display: 'none' }, showModal() { this.open = true; },
      querySelector: () => ({}), getAttribute: () => null
    };
    const context = {
      document: { getElementById: element, activeElement: { getAttribute: () => null } },
      showState: (id, text) => { element(id).textContent = text; },
      session: { name: 'Till' }, sessionStorage: {
        getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
      },
      post: (url, body, cb) => calls.push({ url, body, cb }),
      setTimeout: fn => { timer = fn; }, clearTimeout() {}, setInterval() {}, clearInterval() {},
      orderTime: String, fmtMoney: String, loadProducts() {}, loadDashboardSummary() {}
    };
    require('node:vm').runInNewContext(source, context);
    return context;
  }
  reload().openUpi(5);
  const attempt = { status: 'waiting', image: 'https://example.org/code', expiresAt: new Date(Date.now()+60000) };
  calls.shift().cb(200, { status: 'pending', total: 25, upi: [attempt] });
  assert.equal(elements['upi-image'].hidden, false);
  assert.equal(elements['upi-amount'].textContent, '25');
  assert.match(elements['upi-expiry'].textContent, /Time left (?:1:00|0:59)/);
  assert.equal(elements['upi-alternative'].hidden, false);
  elements['upi-dialog'].open = false;
  reload().resumeUpi();
  calls.shift().cb(0, null);
  assert.equal(elements['upi-image'].hidden, true);
  timer();
  assert.equal(calls[0].url, '/api/orders/5/upi');
  assert.equal(calls[0].body.retry, undefined);
  calls.shift().cb(200, { status: 'completed', total: 25, upi: [{ rrn: '456' }] });
  assert.match(elements['upi-status'].textContent, /confirmed.*456/);
});
