var express = require('express');
var crypto = require('crypto');
var transaction = require('./transaction');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var dates = require('../lib/dates');
const { can, requirePermission } = require('./session');
const checkoutCreditError = 'Khata credit is unavailable for this sale. Ask a manager or choose another payment method.';
var router = express.Router();

router.get('/orders', requirePermission('orders'), transaction.route(['orders'], function (req, db) {
  var filters = {
    status: req.query.status || 'all',
    search: req.query.search || '',
    from: req.query.from || '',
    to: req.query.to || ''
  };
  var from = dates.normalizeDateKey(filters.from);
  var to = dates.normalizeDateKey(filters.to);
  if (typeof filters.from !== 'string' || typeof filters.to !== 'string' ||
      (filters.from && !from) || (filters.to && !to) || (from && to && from > to)) {
    return { status: 400, body: { error: 'Enter valid dates with the start on or before the end.' } };
  }
  return { body: orders.list(db, filters) };
}));

router.get('/orders/:id', requirePermission('orders'), transaction.orderRoute(order => ({ body: order })));

router.post('/orders', requirePermission('sales'), transaction.route(['orders', 'products', 'customers', 'auditLog', 'checkoutRequests'], function (req, db) {
  var body = req.body || {};
  var key = req.get('Idempotency-Key');
  var fingerprint;

  if (key !== undefined) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
      return { status: 400, body: { error: 'Invalid Idempotency-Key' } };
    }
    key = 'checkout:' + key;
    fingerprint = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    var previous = Object.hasOwn(db.checkoutRequests, key) && db.checkoutRequests[key];
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        return { status: 409, body: { error: 'This checkout key was already used for a different request' } };
      }
      return { status: 201, body: previous.order };
    }
  }

  var result = pricing.resolveItems(db.products, body.items === undefined ? [] : body.items);
  if (result.error) return { status: 400, body: { error: result.error } };
  var items = result.items;
  if (!items.length) {
    return { status: 400, body: { error: 'Pick at least one item to place an order' } };
  }

  var paymentMode = body.paymentMode === undefined ? 'cash' : body.paymentMode;
  if (typeof paymentMode === 'string') paymentMode = paymentMode.toLowerCase();
  if (['cash', 'upi', 'khata'].indexOf(paymentMode) === -1) {
    return { status: 400, body: { error: 'Select a valid payment mode (cash, UPI, or Khata)' } };
  }
  var status = body.status === undefined ? 'completed' : body.status;
  if (status !== 'completed' && status !== 'pending') {
    return { status: 400, body: { error: 'Select a valid fulfillment status' } };
  }

  if (paymentMode === 'upi') {
    if (!require('../lib/upi').enabled(db)) return { status: 409, body: { error: 'UPI sandbox unavailable. Choose cash or khata.', field: 'paymentMode' } };
    status = 'pending';
  }
  var customerId = null;
  var customerName = typeof body.customer === 'string' ? body.customer.trim() : '';
  if (body.customerId != null && body.customerId !== '') {
    customerId = pricing.positiveInteger(body.customerId);
    var customer = customerId && ledger.findCustomer(db, customerId);
    if (!customer || customer.archived) return { status: 400, body: { error: 'Select a registered customer account', field: 'customerId' } };
    customerName = customer.name;
  }
  if (paymentMode === 'khata' && !customerId) {
    return { status: 400, body: { error: 'Select a registered Khata customer account for credit billing', field: 'customerId' } };
  }
  if (!customerId && (customerName.length > 120 || /[\x00-\x1f\x7f]/.test(customerName))) {
    return { status: 400, body: { error: 'Enter a customer name up to 120 characters without control characters.', field: 'customer' } };
  }
  customerName = customerName || 'Walk-in';

  const email = body.customerEmail === undefined ? '' :
    typeof body.customerEmail === 'string' ? body.customerEmail.trim() : null;
  if (email === null || (email && (email.length > 254 || !/^[^\s@<>\x00-\x1f\x7f]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(email)))) {
    return { status: 400, body: { error: 'Enter a valid email address.', field: 'customerEmail' } };
  }
  const phone = body.customerPhone === undefined ? '' :
    typeof body.customerPhone === 'string' ? body.customerPhone.trim() : null;
  if (phone === null || (phone && (phone.length > 28 || !/^\+?[0-9 ()-]+$/.test(phone) ||
      !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))))) {
    return { status: 400, body: { error: 'Enter a phone number with 7 to 15 digits.', field: 'customerPhone' } };
  }

  var stock = inventory.check(db.products, items);
  if (!stock.ok) {
    return { status: 409, body: { error: stock.msg } };
  }

  var priced = pricing.priceCart(items, body.coupon);
  if (!priced.couponStatus.valid) {
    return { status: 400, body: { error: priced.couponStatus.error, field: 'coupon' } };
  }

  var totals = priced.totals;
  if (paymentMode === 'khata' && status === 'completed') {
    var khataRes = ledger.chargeOrderToKhata(db, customerId, totals.total);
    if (!khataRes.ok) {
      return { status: 409, body: { error: can(req, 'khata') ? khataRes.error : checkoutCreditError, field: 'customerId' } };
    }
  }


  var order = orders.add(db, {
    customer: customerName,
    customerEmail: email,
    customerPhone: phone,
    customerId: customerId,
    paymentMode: paymentMode,
    status: status,
    coupon: priced.couponStatus.code,
    pricing: totals
  });

  if (paymentMode === 'upi') {
    order.upi = [];
    order.paymentStatus = 'waiting';
  }
  order.createdBy = req.staff.name;
  if (key !== undefined) {
    db.checkoutRequests[key] = { fingerprint: fingerprint, order: order };
  }
  store.appendAudit(db, 'ORDER_CREATED', customerName + ' / ' + order.total.toFixed(2) + ' INR', req.staff.name, 'Order #' + order.id);

  return { status: 201, body: order };
}));

function transition(action, event, apply, permission) {
  router.post('/orders/:id/' + action, permission, transaction.route(['orders', 'products', 'customers', 'auditLog'], function (req, db) {
    var id = req.params.id;
    if (!orders.get(db, id)) return { status: 404, body: { error: 'Order not found' } };
    var reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (action === 'cancel' && (!reason || reason.length > 500)) {
      return { status: 400, body: { error: 'Enter a cancellation reason of up to 500 characters.' } };
    }
    var result = apply(db, id, reason, req.staff.name);
    if (!result.ok) return { status: 409, body: {
      error: result.field === 'customerId' && !can(req, 'khata') ? checkoutCreditError : result.error
    } };
    if (action === 'complete') result.order.completedBy = req.staff.name;
    store.appendAudit(db, event, result.order.status, req.staff.name, 'Order #' + result.order.id, reason);
    return { body: result.order };
  }));
}

transition('complete', 'ORDER_COMPLETED', orders.complete, requirePermission('sales'));
transition('cancel', 'ORDER_CANCELLED', orders.cancel, requirePermission('orderManagement'));

for (const preview of [true, false]) {
  router.post('/orders/:id/returns' + (preview ? '/preview' : ''), requirePermission('orderManagement'), async (req, res, next) => {
    try {
      const result = await require('../lib/returns').run(req.params.id, req.body || {},
        req.get('Idempotency-Key'), req.staff.name, preview);
      res.json(result);
    } catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  });
}

router.post('/orders/:id/refund', requirePermission('orderManagement'), async function (req, res) {
  try {
    res.json(await require('../lib/refunds').run(req.params.id, req.body, req.staff));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    res.status(502).json({ error: 'Refund unconfirmed. Check status before retrying the same request.' });
  }
});

router.post('/orders/:id/upi', requirePermission('sales'), require('./upi').sync);
module.exports = router;
