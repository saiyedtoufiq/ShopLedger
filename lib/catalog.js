'use strict';
const inventory = require('./inventory');
const dates = require('./dates');
const max = 2147483647;

function label(value, length) {
  return typeof value === 'string' && value.trim().length <= length &&
    /[\p{L}\p{N}]/u.test(value) && !/[<>\x00-\x1f]/.test(value) ? value.trim() : '';
}

function quantity(value) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

exports.save = function (db, current, body, staff) {
  const input = { ...current, ...body };
  const sku = label(input.sku, 64).toUpperCase();
  const name = label(input.name, 150);
  const category = label(input.category, 80);
  const { price, hsn, reorderLevel } = input;
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(sku)) return { error: 'Enter a valid SKU.' };
  if (db.products.some(p => p !== current && (p.sku || 'SKU-' + p.id).trim().toUpperCase() === sku))
    return { error: 'SKU already in use.', status: 409 };
  if (!name || !category) return { error: 'Enter a product name and category.' };
  if (!Number.isFinite(price) || price <= 0 || price > max || !/^\d+(\.\d{1,2})?$/.test(String(price)))
    return { error: 'Enter a positive price with up to two decimal places.' };
  if (typeof hsn !== 'string' || !/^\d{4}(?:\d{2}){0,2}$/.test(hsn))
    return { error: 'Enter a 4, 6 or 8 digit HSN.' };
  if (!quantity(reorderLevel)) return { error: 'Enter a non-negative whole reorder level.' };
  if ('reserved' in body || 'stock' in body || (current && 'openingQuantity' in body))
    return { error: 'Use a stock movement to change quantities.' };
  const product = current || { id: db.products.reduce((n, p) => Math.max(n, p.id + 1), 1) };
  if (!current) {
    if (!quantity(body.openingQuantity)) return { error: 'Enter a non-negative whole opening quantity.' };
    inventory.move(product, body.openingQuantity, 0, { type: 'opening', reason: 'New product', staff });
    db.products.push(product);
  }
  Object.assign(product, { sku, name, category, price, hsn, reorderLevel });
  return { product };
};

exports.adjust = function (db, product, body, staff) {
  const { type, qty, orderId } = body;
  const reason = label(body.reason, 500);
  const reference = label(body.reference, 120);
  const date = typeof body.date === 'string' && dates.normalizeDateKey(body.date);
  if (!['receipt', 'damage', 'count', 'return'].includes(type) || !quantity(qty) || (!qty && type !== 'count'))
    return { error: 'Choose a movement and enter a whole quantity. Only counts can be zero.' };
  if (!date || !reason || !reference) return { error: 'Enter a valid date, reason and reference.' };
  const delta = type === 'count' ? qty - product.stock : type === 'damage' ? -qty : qty;
  if (!quantity(product.stock + delta) || product.stock + delta < (product.reserved || 0))
    return { error: 'Check available stock and reserved units.', status: 409 };
  const details = { type, qty, reason, date, reference, staff };
  if (type === 'return') {
    const order = db.orders.find(o => o.id === orderId);
    if (!order || (order.status || 'completed') !== 'completed')
      return { error: 'Select a completed order.' };
    if (order.returns?.length) return { error: 'Use Order History for the remaining returns.', status: 409 };
    const sold = order.items.reduce((sum, line) =>
      Number(line.id ?? line.productId) === product.id ? sum + Number(line.qty) : sum, 0);
    const total = (order.returned?.[product.id] || 0) + qty;
    if (!Number.isSafeInteger(sold) || total > sold)
      return { error: 'Return exceeds unreturned units on this order.', status: 409 };
    order.returned ??= {};
    order.returned[product.id] = total;
    details.orderId = order.id;
  }
  inventory.move(product, delta, 0, details);
  return { product };
};
