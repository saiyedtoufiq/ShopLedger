'use strict';
const provider = require('./razorpay');
const store = require('./store');
const orders = require('./orders');
const tables = ['orders', 'products', 'auditLog'];
const base = 'payments/qr_codes';
const enabled = db => provider.available(db) && Boolean(process.env.RAZORPAY_WEBHOOK_SECRET);
exports.enabled = enabled;

function check(ok, status, message) {
  if (!ok) throw Object.assign(Error(message), { status });
}

// Serialize issuance with cancellation and concurrent tills. Never expose a QR
// before the transaction commits. A lost provider response leaves it undisplayed.
async function issue(db, order) {
  const close = Math.floor(Math.min(Date.now() + 600000, Date.parse(order.expiresAt)) / 1000);
  check(close >= Date.now() / 1000 + 125, 409, 'Reservation ends too soon for another QR.');
  const amount = Math.round(order.total * 100);
  const qr = await provider.request(base, {
    type: 'upi_qr', usage: 'single_use', fixed_amount: true, payment_amount: amount,
    close_by: close, notes: { shopledger_order_id: String(order.id) }
  });
  check(/^qr_[a-zA-Z0-9]+$/.test(qr.id) && qr.payment_amount === amount &&
    qr.fixed_amount === true && qr.usage === 'single_use' && qr.status === 'active' &&
    qr.close_by === close && /^https:\/\//.test(qr.image_url) &&
    !db.orders.some(o => o.upi?.some(a => a.qrId === qr.id)), 502, 'Invalid provider QR');
  order.upi.push({ orderId: order.id, amount, currency: 'INR', qrId: qr.id,
    image: qr.image_url, expiresAt: new Date(close * 1000).toISOString(),
    paymentId: null, status: 'waiting' });
  store.appendAudit(db, 'UPI_QR_CREATED', '#' + order.id + ' ' + qr.id);
}

function review(db, order, attempt, payment, reason) {
  order.upiReviews ??= [];
  if (order.upiReviews.some(r => r.paymentId === payment.id && r.reason === reason)) return;
  order.upiReviews.push({ reason, qrId: attempt.qrId, paymentId: payment.id,
    amount: payment.amount, currency: payment.currency, rrn: payment.acquirer_data?.rrn || null,
    at: new Date().toISOString() });
  store.appendAudit(db, 'UPI_REVIEW', '#' + order.id + ' ' + reason + ' ' + payment.id);
}

function apply(db, order, a, p) {
  const flag = reason => review(db, order, a, p, reason);
  if (p.amount !== a.amount || p.amount !== Math.round(order.total * 100) ||
      p.currency !== 'INR' || p.method !== 'upi') return flag('Amount, currency or method mismatch');
  if (p.status !== 'captured' || p.captured !== true) return;
  if (a.status === 'paid' && a.paymentId === p.id) return;
  if (order.paymentReference) return flag('Multiple payments');
  if (db.orders.some(o => o.paymentReference === p.id || o.refund?.paymentReference === p.id))
    return flag('Payment already used');
  if (a !== order.upi.at(-1) || a.status !== 'waiting' || order.status !== 'pending' ||
      !Number.isInteger(p.created_at) || p.created_at * 1000 >= Date.parse(a.expiresAt))
    return flag('Late payment');
  if (order.upiReviews || !p.acquirer_data?.rrn || p.amount_refunded !== 0)
    return flag('Check payment reference or refund');
  order.paymentStatus = 'paid';
  if (!orders.complete(db, order.id).ok) {
    order.paymentStatus = 'waiting';
    return flag('Reservation expired');
  }
  a.status = 'paid';
  a.paymentId = order.paymentReference = p.id;
  a.rrn = String(p.acquirer_data.rrn);
  a.confirmedAt = order.completedAt;
  order.completedBy = 'Razorpay';
  store.appendAudit(db, 'UPI_CONFIRMED', '#' + order.id + ' ' + p.id);
}

async function reconcile(id, qrId, notice) {
  const path = base + '/' + qrId;
  const qr = await provider.request(path);
  check(qr.id === qrId, 502, 'Unexpected provider QR');
  const { items } = await provider.request(path + '/payments?count=100');
  check(Array.isArray(items) && items.every(p => /^pay_[a-zA-Z0-9]+$/.test(p.id)), 502, 'Invalid payments');
  return store.transaction(db => {
    const order = orders.get(db, id);
    const a = order.upi.find(x => x.qrId === qrId);
    if (notice) {
      const match = items.find(p => p.id === notice.id);
      check(match, 503, 'Provider payment not yet visible');
      if (match.amount !== notice.amount || match.currency !== notice.currency)
        review(db, order, a, notice, 'Notification mismatch');
    }
    for (const p of items) apply(db, order, a, p);
    if (a.status === 'waiting' && items.some(p => p.status === 'failed')) {
      a.failedPaymentIds = items.filter(p => p.status === 'failed').map(p => p.id);
    }
    if (a.status === 'waiting' && qr.status === 'closed' && qr.payments_count_received === 0 &&
        items.every(p => p.status === 'failed')) {
      a.status = order.paymentStatus = items.length || qr.closed_at < qr.close_by ? 'failed' : 'expired';
      a.paymentId = items[0]?.id || null;
    }
    return order;
  }, tables);
}

exports.sync = async function (id, retry) {
  const order = await store.transaction(async db => {
    const o = orders.get(db, id);
    check(o?.upi, 404, 'UPI order not found');
    check(enabled(db), 409, 'UPI sandbox unavailable');
    const last = o.upi.at(-1);
    if (retry) check(last?.qrId === retry && ['failed', 'expired'].includes(last.status) &&
      o.status === 'pending' && !o.upiReviews, 409, 'Check latest payment before retrying');
    if ((!last || retry) && o.status === 'pending' && !o.upiReviews) {
      await issue(db, o);
      o.paymentStatus = 'waiting';
      return { issued: o };
    }
    return o;
  }, ['orders', 'auditLog']);
  if (order.issued) return order.issued;
  const a = order.upi.at(-1);
  if (!a || a.status === 'paid' || order.upiReviews) return order;
  return reconcile(order.id, a.qrId);
};

exports.notify = async function (event) {
  if (!['qr_code.credited', 'qr_code.closed'].includes(event.event)) return;
  const qrId = event.payload?.qr_code?.entity?.id;
  const notice = event.payload?.payment?.entity;
  check(qrId && (event.event !== 'qr_code.credited' || notice?.id), 400, 'Missing QR or payment');
  const db = await store.read(['orders']);
  check(enabled(db), 503, 'Sandbox unavailable');
  const order = db.orders.find(o => o.upi?.some(a => a.qrId === qrId));
  if (order) await reconcile(order.id, qrId, notice);
};
