const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

test('POS ignores stale previews and retries the same bill after a lost response', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const elements = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, { id, value: '', style: {}, dataset: {}, focus() {},
    removeAttribute(name) { delete this[name]; }, setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name] || null; }, classList: { toggle() {} },
    contains() { return false; }, addEventListener() {}, showModal() {}, close() {}, setCustomValidity() {} }]));
  const catalog = { contains: () => false };
  const register = { contains: () => false };
  const requests = [];
  const element = id => elements.get(id);
  element('cart-items-list').contains = () => false;

  class Request {
    headers = {};

    open(method, url) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name, value) {
      this.headers[name] = value;
    }

    send(body) {
      this.body = body;
      requests.push(this);
    }

    respond(status, body) {
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload();
    }
  }

  const context = {
    window: { crypto: webcrypto, clearTimeout() {}, setTimeout() {} },
    document: {
      body: {},
      activeElement: { closest: () => null, getAttribute: () => null, classList: { contains: () => false } },
      getElementById: element,
      querySelector: selector => selector === '#products tbody' ? catalog : selector === '#orders tbody' ? register : { contains: () => false },
      querySelectorAll: () => []
    },
    XMLHttpRequest: Request
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8'), context);
  assert.equal(requests[0].url, '/api/session');
  requests[0].respond(200, { name: 'Clerk', role: 'manager', expiresAt: Date.now() + 10000,
    permissions: ['sales', 'orders', 'dashboard', 'orderManagement', 'khata', 'inventory', 'activity', 'daily'] });
  element('order-status').value = 'pending';
  element('order-status').onchange();
  assert.equal(element('place').textContent, 'Reserve Stock');
  const submit = id => element(id).onsubmit({ preventDefault() {} });
  submit('orders-filters');
  requests.at(-1).respond(400, { error: 'Invalid dates' });
  assert.equal(element('orders-filter-error').textContent, 'Invalid dates');
  element('btn-reset-orders').onclick();
  requests.at(-1).respond(200, [
    { id: 1, status: 'pending', expiresAt: '2027-01-01T00:00:00Z' },
    { id: 2, date: '<img>', paymentMode: '<img>', status: 'expired', expiredAt: '2026-01-01T00:00:00Z' },
    { id: 3, status: 'cancelled', cancelReason: '<test>', cancelledBy: 'Clerk',
      refund: { status: 'pending', amount: 40 } }
  ]);
  assert.doesNotMatch(register.innerHTML, /<img/i);
  assert.match(register.innerHTML, /&lt;img&gt;/);
  assert.match(register.innerHTML, /Expires/);
  assert.match(register.innerHTML, /completeOrder\(1\)/);
  assert.doesNotMatch(register.innerHTML, /cancelOrder\(2\)/);
  assert.match(register.innerHTML, /&lt;test&gt; \/ Clerk/);
  assert.match(register.innerHTML, /recordRefund\(3\)/);
  context.window.cancelOrder(1);
  element('cancel-reason').value = ' Test ';
  submit('cancel-form');
  assert.equal(requests.at(-1).url, '/api/orders/1/cancel');
  assert.deepEqual(JSON.parse(requests.at(-1).body), { reason: ' Test ' });
  element('payment-mode').value = 'cash';
  element('order-status').value = 'completed';
  requests.find(request => request.url === '/api/products').respond(200, [
    { id: 1, sku: 'R001', name: 'Sample Rice', category: 'Grains', unit: '<img>', hsn: '1006<img>', price: 10, stock: 8, reserved: 2, sellable: 6 }
  ]);
  for (const search of ['rice', 'R001', 'grains', '1006']) {
    element('pos-search').value = search;
    element('pos-search').oninput();
    assert.doesNotMatch(catalog.innerHTML, /<img/i);
    assert.match(catalog.innerHTML, /Sample Rice/);
  }

  assert.match(catalog.innerHTML, /max="6"/);
  const quantity = { previousElementSibling: {}, nextElementSibling: {} };
  elements.set('qty-1', quantity);
  elements.set('stock-1', {});
  context.window.onQtyInput(1, '99');
  assert.equal(quantity.value, 6);
  assert.equal(quantity.nextElementSibling.disabled, true);
  assert.equal(JSON.parse(requests.at(-1).body).items[0].qty, 6);
  const count = requests.length;
  context.window.stepQty(1, 1);
  assert.equal(requests.length, count);
  context.window.stepQty(1, -1);
  assert.equal(quantity.nextElementSibling.disabled, false);
  context.window.onQtyInput(1, '-2');
  assert.equal(quantity.value, 0);
  assert.equal(quantity.previousElementSibling.disabled, true);

  context.window.stepQty(1, 1);
  const stalePreview = requests.at(-1);
  context.window.stepQty(1, 1);
  requests.at(-1).respond(200, {
    totals: { total: 21, tax: 1.01, cgst: 0.51, sgst: 0.50, lines: [{ gross: 19.99 }] }
  });
  stalePreview.respond(200, { totals: { total: 10.5 } });
  assert.equal(element('preview-total').textContent, '₹21.00');
  assert.equal(element('shortcut-total').textContent, '₹21.00');
  assert.equal(element('preview-cgst').textContent, '₹0.51');
  assert.equal(element('preview-sgst').textContent, '₹0.50');
  assert.match(element('cart-items-list').innerHTML, /4 left after cart/);
  assert.match(element('stock-1').innerHTML, /4 left after cart/);
  assert.match(element('cart-items-list').innerHTML, /₹19\.99/);

  element('coupon').oninput();
  const failedPreview = requests.at(-1);
  failedPreview.ontimeout();
  assert.match(element('coupon-feedback').textContent, /No response/);
  assert.equal(element('retry-preview').hidden, false);
  assert.match(element('cart-items-list').innerHTML, /Sample Rice &times; 2/);
  element('retry-preview').onclick();
  requests.at(-1).respond(200, { totals: { total: 21 } });
  assert.equal(element('retry-preview').hidden, true);

  const place = element('place');
  submit('products-form');
  assert.equal(element('customer-form').hidden, false);
  submit('customer-form');
  assert.equal(element('payment-step').hidden, false);
  submit('checkout-form');
  const firstSubmit = requests.at(-1);
  assert.equal(place['aria-disabled'], 'true');
  submit('checkout-form');
  assert.equal(requests.filter(request => request.url === '/api/orders').length, 1);
  firstSubmit.onerror();
  assert.match(element('msg').textContent, /Could not confirm/);
  assert.equal(place.textContent, 'Retry Checkout');
  assert.equal(place['aria-disabled'], 'false');
  assert.equal(element('coupon').disabled, true);
  context.window.stepQty(1, 1);
  assert.match(element('cart-items-list').innerHTML, /Sample Rice &times; 2/);

  submit('checkout-form');
  const retry = requests.at(-1);
  assert.match(retry.headers['Idempotency-Key'], /^[a-f0-9]{32}$/);
  assert.equal(retry.headers['Idempotency-Key'], firstSubmit.headers['Idempotency-Key']);
  assert.equal(retry.body, firstSubmit.body);
  retry.respond(201, { id: 1001, total: 21 });
  assert.match(element('msg').innerHTML, /Order #1001 completed/);
  assert.equal(element('cart-items-list').textContent, 'Your cart is empty.');
  assert.equal(element('coupon').disabled, false);
  element('next-sale').onclick();

  context.window.stepQty(1, 1);
  const previewBeforeClear = requests.at(-1);
  element('clear-cart').onclick();
  previewBeforeClear.respond(200, { totals: { total: 10.5 } });
  assert.equal(element('preview-total').textContent, '₹0.00');

  context.allProducts.push({ ...context.allProducts[0], id: 2, name: 'Sample Tea' });
  context.window.stepQty(1, 2);
  context.window.stepQty(2, 1);
  const beforeRemoval = requests.at(-1);
  assert.match(element('cart-items-list').innerHTML, /onclick="onQtyInput\(1, 0\)">Remove/);
  context.window.onQtyInput(1, 0);
  assert.equal(quantity.value, 0);
  assert.match(element('stock-1').innerHTML, /6 Available/);
  assert.deepEqual(JSON.parse(requests.at(-1).body).items, [{ id: 2, qty: 1 }]);
  beforeRemoval.respond(200, { totals: { total: 30 } });
  assert.doesNotMatch(element('cart-items-list').innerHTML, /Sample Rice/);
  context.window.onQtyInput(2, 0);
  assert.equal(element('preview-total').textContent, '₹0.00');

  context.window.stepQty(1, 1);
  requests.at(-1).respond(200, { totals: { total: 10.5 } });
  submit('products-form');
  submit('customer-form');
  submit('checkout-form');
  const rejected = requests.at(-1);
  rejected.respond(400, { error: 'Select a registered customer account' });
  assert.equal(element('msg').textContent, 'Select a registered customer account');
  assert.match(element('cart-items-list').innerHTML, /Sample Rice &times; 1/);
  assert.equal(element('customer-select').disabled, false);
  submit('checkout-form');
  assert.notEqual(requests.at(-1).headers['Idempotency-Key'], rejected.headers['Idempotency-Key']);
  requests.at(-1).respond(409, { error: 'Stock changed' });
  assert.equal(requests.at(-1).url, '/api/products');
  requests.at(-1).respond(200, [
    { ...context.allProducts[0], stock: 2, reserved: 2, sellable: 0 }
  ]);
  assert.match(catalog.innerHTML, /max="0"[^>]*disabled/);
  assert.match(element('msg').textContent, /Review the cart/);
  assert.equal(element('preview-total').textContent, '₹0.00');
  context.window.stepQty(1, 1);
  assert.equal(quantity.value, 0);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/khata.js'), 'utf8'), context);
  for (const id of ['settle-customer', 'settle-amount', 'settle-date']) {
    element(id).removeAttribute = name => delete element(id)[name];
  }
  element('settle-date').validity = { valid: true };
  element('settle-customer').value = '1';
  element('settle-mode').value = 'upi';
  element('settle-reference').value = 'PAY-1';
  element('settle-amount').value = '20.25';
  submit('settlement-form');
  const payment = requests.at(-1);
  assert.equal(payment.url, '/api/customers/1/settle');
  assert.equal(JSON.parse(payment.body).amount, '20.25');
  submit('settlement-form');
  assert.equal(requests.at(-1), payment);
  payment.onerror();
  submit('settlement-form');
  const repeat = requests.at(-1);
  assert.equal(repeat.body, payment.body);
  assert.ok(payment.headers['Idempotency-Key']);
  assert.equal(repeat.headers['Idempotency-Key'], payment.headers['Idempotency-Key']);
  repeat.respond(201, { settlement: { id: 501 }, customer: { name: 'Sample', balance: 79.75 } });
  assert.match(element('khata-msg').textContent, /₹79.75/);
  assert.equal(element('settle-amount').value, '');
});

test('activity uses text cells, retains filters across pages and ignores stale responses', () => {
  const ids = ['activity-clear', 'activity-filters', 'activity-prev', 'activity-next', 'activity-rows', 'activity-message', 'tab-activity'];
  const elements = Object.fromEntries(ids.map(id => [id, {}]));
  const cells = [];
  elements['activity-rows'].replaceChildren = () => { cells.length = 0; };
  elements['activity-rows'].insertRow = () => ({
    insertCell() { const cell = {}; cells.push(cell); return cell; }
  });
  const calls = [];
  const context = {
    session: { role: 'manager' }, canAccess: grant => grant === 'activity', URLSearchParams,
    FormData: class { constructor() { return [['record', 'Order #42']]; } },
    document: { getElementById: id => elements[id] },
    orderTime: value => value,
    showState: (id, text) => { elements[id].textContent = text; },
    get: (url, respond) => calls.push({ url, respond })
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/activity.js'), 'utf8'), context);
  context.loadActivity();
  context.loadActivity();
  calls[1].respond({ total: 51, entries: [{ reason: '<img src=x>' }] }, 200);
  calls[0].respond({ total: 0, entries: [] }, 200);
  assert.equal(cells.at(-1).textContent, '<img src=x>');
  assert.equal(elements['activity-next'].disabled, false);
  elements['activity-next'].onclick();
  assert.equal(calls[2].url, '/api/activity?record=Order+%2342&page=2');
});
