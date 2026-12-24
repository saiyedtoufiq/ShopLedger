'use strict';
const { randomUUID } = require('node:crypto');
const orders = require('./orders');
const store = require('./store');
const provider = require('./razorpay');
const active = new Set();

function check(condition, message, status = 409) {
  if (!condition) throw Object.assign(Error(message), { status });
}

function reference(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(value.trim()), 'Invalid reference', 400);
  return value.trim();
}

function load(db, id, returnId) {
  const order = orders.get(db, id);
  check(order, 'Order not found', 404);
  if (returnId !== undefined) {
    const entry = order.returns?.find(r => r.id === returnId);
    check(entry?.mode === 'upi' && order.status === 'completed' && order.paymentStatus === 'paid' &&
      entry.refund.paymentReference === order.paymentReference && entry.amountPaise > 0 &&
      entry.refund.status !== 'refunded', 'No outstanding return refund');
    return { db, order, refund: entry.refund, amount: entry.amountPaise, returnId };
  }
  const refund = order.refund;
  check(order.paymentMode === 'upi' && ['cancelled', 'expired'].includes(order.status) &&
    refund && refund.status !== 'refunded', 'No outstanding UPI refund');
  const amount = Math.round(Number(order.total) * 100);
  check(Number.isSafeInteger(amount) && amount > 0 && Number(refund.amount) === Number(order.total),
    'Check the original amount');
  return { db, order, refund, amount };
}

function unique(ctx, payment, ref) {
  const { order, refund, db } = ctx;
  check(!refund.paymentReference || refund.paymentReference === payment, 'Original payment mismatch');
  const same = (a, b) => a && b && String(a).toLowerCase() === String(b).toLowerCase();
  for (const other of db.orders) {
    for (const r of other.returns || []) {
      check(r.refund === refund || !same(ref, r.refund.reference), 'Refund already linked');
    }
    if (other === order) continue;
    const r = other.refund || {};
    check(!same(payment, other.paymentReference) && !same(payment, other.payment?.id) &&
      !same(payment, other.payment?.reference) && !same(payment, r.paymentReference) &&
      !same(payment, r.proposedPayment) && !same(ref, r.reference), 'Payment or refund already linked');
  }
}

function save(ctx, status, actor, fields) {
  const { db, order, refund } = ctx;
  const at = new Date().toISOString();
  Object.assign(refund, fields, { status, updatedAt: at });
  (refund.history ||= []).push({ at, actor, status, reference: refund.reference,
    payment: refund.proposedPayment || refund.paymentReference, reason: fields.reason });
  const entry = order.returns?.find(r => r.id === ctx.returnId);
  store.appendAudit(db, 'REFUND_' + status.toUpperCase(), ctx.amount + ' paise', actor,
    'Order #' + order.id + (entry ? '/R' + entry.id : ''), fields.reason || entry?.reason || order.cancelReason);
  return order;
}

function manual(ctx, body, staff) {
  const { refund, amount } = ctx;
  check(!refund.key, 'Provider submission must be reconciled first');
  if (body.action === 'record') {
    check(['review', 'pending'].includes(refund.status), 'Already submitted for review');
    const payment = reference(body.paymentReference);
    const ref = reference(body.reference);
    check(payment.toLowerCase() !== ref.toLowerCase(), 'Use separate payment and refund references', 400);
    check(body.amountPaise === amount, 'Refund must match the requested amount', 400);
    unique(ctx, payment, ref);
    return save(ctx, 'awaiting_approval', staff.name, {
      proposedPayment: payment, reference: ref, submittedBy: staff.name, method: 'external'
    });
  }
  check(['approve', 'reject'].includes(body.action), 'Choose a refund action', 400);
  check(staff.role === 'admin' && staff.name !== refund.submittedBy, 'A different administrator must review this refund', 403);
  check(refund.status === 'awaiting_approval' && body.reference === refund.reference, 'Review the latest submission');
  if (body.action === 'reject') {
    check(typeof body.reason === 'string' && body.reason.trim() && body.reason.length <= 500, 'Enter a rejection reason', 400);
    return save(ctx, 'review', staff.name, { reason: body.reason.trim(), reference: null, proposedPayment: null });
  }
  check(body.paymentReference === refund.proposedPayment && body.amountPaise === amount, 'Check payment and amount');
  unique(ctx, refund.proposedPayment, refund.reference);
  return save(ctx, 'refunded', staff.name, { paymentReference: refund.proposedPayment,
    approvedBy: staff.name, recordedAt: new Date().toISOString() });
}

async function sandbox(ctx, body, staff) {
  check(provider.available(ctx.db), 'Razorpay test mode is not configured for this store', 503);
  const { order, refund, amount } = ctx;
  check(['review', 'pending', 'submitting', 'processing', 'failed'].includes(refund.status), 'Review the current refund');
  const payment = reference(refund.paymentReference || body.paymentReference);
  check(/^pay_[a-zA-Z0-9]+$/.test(payment), 'Expected Razorpay payment ID', 400);
  const change = fn => store.transaction(db => fn(load(db, order.id, ctx.returnId)));
  let key = refund.key;
  if (!key) {
    const p = await provider.request('payments/' + payment);
    check(p.id === payment && p.currency === 'INR' && p.method === 'upi' && p.status === 'captured' &&
      p.captured === true && p.amount === Math.round(order.total * 100) &&
      Number.isSafeInteger(p.amount_refunded) && p.amount_refunded >= 0 && p.amount_refunded + amount <= p.amount &&
      (order.upi ? order.upi.some(a => a.status === 'paid' && a.paymentId === payment) :
        String(p.notes?.shopledger_order_id) === String(order.id)), 'Payment details do not match this order');
    await change(current => {
      check(!current.refund.key && ['pending', 'review'].includes(current.refund.status) &&
        current.amount === amount, 'Refund changed during verification');
      unique(current, payment);
      key = randomUUID();
      // Commit before contacting the provider so retries reuse the same operation.
      save(current, 'submitting', staff.name, { key, paymentReference: payment, method: 'razorpay_test',
        submittedBy: staff.name, amountPaise: amount });
    });
  }
  check(!refund.key || refund.amountPaise === amount, 'Saved refund amount changed');
  const result = refund.reference ?
    await provider.request('refunds/' + refund.reference) :
    await provider.request('payments/' + payment + '/refund', { amount, speed: 'normal' }, key);
  check(/^rfnd_[a-zA-Z0-9]+$/.test(result.id) && (!refund.reference || result.id === refund.reference) &&
    result.payment_id === payment && result.currency === 'INR' && result.amount === amount &&
    ['pending', 'processed', 'failed'].includes(result.status), 'Provider refund mismatch');
  return change(current => {
    check(current.refund.key === key, 'Refund changed during verification');
    unique(current, payment, result.id);
    const status = { processed: 'refunded', pending: 'processing', failed: 'failed' }[result.status];
    return save(current, status, staff.name, { reference: result.id, providerStatus: result.status });
  });
}

exports.run = async function (id, body, staff) {
  if (body.action !== 'sandbox') return store.transaction(db => manual(load(db, id, body.returnId), body, staff));
  const ctx = load(await store.read(), id, body.returnId);
  const key = ctx.order.id;
  check(!active.has(key), 'Refund verification in progress');
  active.add(key);
  try {
    return await sandbox(ctx, body, staff);
  } finally {
    active.delete(key);
  }
};
