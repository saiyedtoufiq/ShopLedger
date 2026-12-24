'use strict';
const orders = require('./orders');
const inventory = require('./inventory');
const ledger = require('./ledger');
const store = require('./store');
const { isDeepStrictEqual } = require('node:util');

function check(ok, error, status = 409) {
  if (!ok) throw Object.assign(Error(error), { status });
}

function paise(value) {
  const n = Math.round(value * 100);
  check(Number.isSafeInteger(n) && n >= 0, 'Check original invoice amounts');
  return n;
}

// Difference of rounded cumulative shares carries odd paise into later returns.
function allocate(line, before, qty) {
  const sold = BigInt(line.qty);
  function share(value) {
    const amount = BigInt(paise(value));
    const through = n => (amount * BigInt(n) + sold / 2n) / sold;
    return Number(through(before + qty) - through(before));
  }
  check(paise(line.gross) - paise(line.discount) + paise(line.tax) === paise(line.net) &&
    paise(line.cgst) + paise(line.sgst) === paise(line.tax), 'Check original line amounts');
  const gross = share(line.gross);
  const discount = share(line.discount);
  // Split the allocated GST so two half-paise components cannot round up together.
  const tax = share(line.tax);
  const totalTax = BigInt(paise(line.tax));
  function centralThrough(n) {
    if (!totalTax) return 0;
    const allocated = (totalTax * BigInt(n) + sold / 2n) / sold;
    return Number((allocated * BigInt(paise(line.cgst)) + totalTax / 2n) / totalTax);
  }
  const cgst = centralThrough(before + qty) - centralThrough(before);
  const sgst = tax - cgst;
  const amount = gross - discount + cgst + sgst;
  check(amount >= 0, 'Invalid line allocation');
  return { gross, discount, cgst, sgst, tax: cgst + sgst, amount };
}

function record(db, id, body, key, staff, preview) {
  const order = orders.get(db, id);
  check(order, 'Order not found', 404);
  const prior = order.returns || [];
  const reason = typeof body.reason === 'string' && body.reason.trim();
  check(reason && reason.length <= 500 && Array.isArray(body.lines) && body.lines.length,
    'Select items and enter a reason of up to 500 characters', 400);
  const lines = body.lines.map(l => {
    check(Number.isSafeInteger(l?.line) && l.line >= 0 && l.line < order.items.length &&
      Number.isSafeInteger(l.qty) && l.qty > 0 && typeof l.resellable === 'boolean',
    'Check line number, whole quantity and condition', 400);
    return { line: l.line, qty: l.qty, resellable: l.resellable };
  });
  if (!preview) {
    check(typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key), 'Provide an Idempotency-Key', 400);
    const previous = prior.find(r => r.key === key);
    if (previous) {
      check(previous.reason === reason && previous.staff === staff &&
        isDeepStrictEqual(previous.lines.map(({ line, qty, resellable }) => ({ line, qty, resellable })), lines),
      'Return key already used for different details');
      return previous;
    }
  }
  const mode = order.paymentMode;
  check(order.status === 'completed' && order.pricingVersion === 1 && !order.refund &&
    ['cash', 'khata', 'upi'].includes(mode), 'Requires a completed sale with saved line pricing');
  check(!order.returned, 'This order has stock-only returns. Review its stock movements first.');
  if (mode === 'upi') check(order.paymentStatus === 'paid' && order.paymentReference &&
    !order.upiReviews?.length && order.upi?.some(a => a.status === 'paid' && a.paymentId === order.paymentReference),
  'Verify original UPI payment first');
  const used = new Map();
  for (const r of prior) for (const l of r.lines) used.set(l.line, (used.get(l.line) || 0) + l.qty);
  let amount = 0;
  for (const l of lines) {
    const item = order.items[l.line];
    const before = used.get(l.line) || 0;
    check(Number.isSafeInteger(item.qty) && l.qty <= item.qty - before, 'Return exceeds remaining quantity');
    check(inventory.find(db.products, item.id), 'Original product unavailable');
    used.set(l.line, before + l.qty);
    Object.assign(l, { productId: item.id }, allocate(item, before, l.qty));
    amount += l.amount;
  }
  check(prior.reduce((sum, r) => sum + r.amountPaise, amount) <= paise(order.total),
    'Refund exceeds invoice total');
  const result = { id: prior.length + 1, orderId: order.id, reason, lines, mode, amountPaise: amount };
  if (preview) return result;
  check(body.returnId === result.id && body.amountPaise === amount, 'Return changed. Preview again.');
  const at = new Date().toISOString();
  const status = mode === 'upi' && amount ? 'pending' : 'refunded';
  const refund = { amount: amount / 100, amountPaise: amount, status, method: mode,
    requestedAt: at, history: [{ at, actor: staff, status }] };
  if (mode === 'upi') refund.paymentReference = order.paymentReference;
  if (mode === 'khata') {
    const customer = ledger.findCustomer(db, order.customerId);
    check(customer && paise(customer.totalBilled) >= amount, 'Check original khata debit');
    ledger.reverseOrderDebit(db, customer.id, amount / 100);
  }
  for (const l of lines) {
    const product = inventory.find(db.products, l.productId);
    if (!l.resellable) product.damagedReturns = (product.damagedReturns || 0) + l.qty;
    check(!l.resellable || product.stock + l.qty <= 2147483647, 'Return would exceed stock capacity');
    inventory.move(product, l.resellable ? l.qty : 0, 0, {
      orderId: order.id, returnId: result.id, qty: l.qty,
      type: l.resellable ? 'return' : 'damaged return', damaged: l.resellable ? 0 : l.qty,
      reference: '#' + order.id + '/R' + result.id, reason, staff
    });
  }
  Object.assign(result, { at, staff, key, refund });
  (order.returns ||= []).push(result);
  store.appendAudit(db, 'ORDER_RETURN', mode + ' / ' + status + ' / ' + amount + ' paise',
    staff, 'Order #' + order.id + '/R' + result.id, reason);
  return result;
}

exports.run = (id, body, key, staff, preview) => store.transaction(
  db => record(db, id, body, key, staff, preview), ['orders', 'products', 'customers', 'auditLog']);
