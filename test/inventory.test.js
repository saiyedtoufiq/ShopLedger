const test = require('node:test');
const assert = require('node:assert/strict');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');

function productWithStock(stock, reserved) {
  return { id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 100, stock, reserved };
}

function orderLine(product, qty) {
  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    hsn: product.hsn,
    price: product.price,
    qty
  };
}

function stockOf(product) {
  return { stock: product.stock, reserved: product.reserved };
}

test('CURRENT BEHAVIOUR: accepts quantity one when one unit is sellable', () => {
  const product = productWithStock(1, 0);

  assert.deepEqual(inventory.check([product], [orderLine(product, 1)]), { ok: true });
});

test('CURRENT BEHAVIOUR: rejects quantity two when one unit is sellable', () => {
  const product = productWithStock(1, 0);

  assert.deepEqual(inventory.check([product], [orderLine(product, 2)]), {
    ok: false,
    msg: 'Rice is out of stock (1 sellable available)'
  });
});

test('CURRENT BEHAVIOUR: inventory check accepts quantity zero when one unit is sellable', () => {
  const product = productWithStock(1, 0);

  assert.deepEqual(inventory.check([product], [orderLine(product, 0)]), { ok: true });
});

test('CURRENT BEHAVIOUR: stock four with three reserved permits its last sellable unit', () => {
  const product = productWithStock(4, 3);

  assert.equal(inventory.getSellableStock(product), 1);
  assert.deepEqual(inventory.check([product], [orderLine(product, 1)]), { ok: true });
});

test('CURRENT BEHAVIOUR: cancelling a pending order restores physical stock', () => {
  const product = productWithStock(4, 1);
  const items = [orderLine(product, 2)];
  const order = { id: 1001, status: 'pending', paymentMode: 'cash', items };
  const db = { products: [product], orders: [order] };

  assert.deepEqual(stockOf(product), { stock: 4, reserved: 1 });
  inventory.reserve(db.products, items);
  assert.deepEqual(stockOf(product), { stock: 2, reserved: 1 });

  assert.equal(orders.cancel(db, order.id, 'Test cancellation', 'Clerk').ok, true);
  assert.equal(order.status, 'cancelled');
  assert.deepEqual(stockOf(product), { stock: 4, reserved: 1 });
});

test('checkout can sell the last sellable unit while keeping reserved stock', () => {
  const product = productWithStock(4, 3);
  const items = [orderLine(product, 1)];

  assert.deepEqual(inventory.check([product], items), { ok: true });
  inventory.reserve([product], items);
  assert.deepEqual(stockOf(product), { stock: 3, reserved: 3 });
  assert.equal(inventory.getSellableStock(product), 0);
  assert.equal(inventory.check([product], items).ok, false);
});

test('the stock limit applies to the combined quantity for each product', () => {
  const product = productWithStock(4, 1);
  const lineOne = orderLine(product, 1);
  const lineTwo = orderLine(product, 2);

  assert.equal(inventory.check([product], [lineTwo, lineTwo]).ok, false);
  assert.deepEqual(inventory.check([product], [lineOne, lineTwo]), { ok: true });
});

test('cancelling a pending order restores physical stock exactly once', () => {
  const product = productWithStock(4, 1);
  const items = [orderLine(product, 2)];
  const order = { id: 1001, status: 'pending', paymentMode: 'cash', items };
  const db = { products: [product], orders: [order] };

  inventory.reserve(db.products, items);
  assert.equal(orders.cancel(db, order.id, 'Test cancellation', 'Clerk').ok, true);
  assert.deepEqual(stockOf(product), { stock: 4, reserved: 1 });

  assert.equal(orders.cancel(db, order.id, 'Test cancellation', 'Clerk').ok, false);
  assert.deepEqual(stockOf(product), { stock: 4, reserved: 1 });
});

test('legacy pending orders have already deducted stock and charged khata', () => {
  const product = productWithStock(2, 1);
  const customer = { id: 5, totalBilled: 200, balance: 200 };
  const order = { id: 10, status: 'pending', customerId: 5, paymentMode: 'khata', total: 200,
    items: [{ productId: '1', qty: 2 }] };
  const db = { products: [product], customers: [customer], orders: [order] };
  assert.deepEqual(orders.expireDue(db, Date.now()), []);
  assert.equal(orders.complete(db, 10).ok, true);
  assert.deepEqual(stockOf(product), { stock: 2, reserved: 1 });
  assert.equal(customer.balance, 200);
  assert.equal(orders.cancel(db, 10, 'Duplicate', 'Clerk').ok, true);
  assert.deepEqual(stockOf(product), { stock: 4, reserved: 1 });
  assert.equal(customer.balance, 0);
});
