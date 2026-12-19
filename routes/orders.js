var express = require('express');
var crypto = require('crypto');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var dates = require('../lib/dates');
var router = express.Router();

router.get('/orders', function (req, res) {
  var db = store.read();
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
    return res.status(400).json({ error: 'Enter valid dates with the start on or before the end.' });
  }
  res.json(orders.list(db, filters));
});

router.get('/orders/:id', function (req, res) {
  var db = store.read();
  var o = orders.get(db, req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
});

router.post('/orders', function (req, res) {
  var db = store.read();
  var body = req.body || {};
  var key = req.get('Idempotency-Key');
  var fingerprint;

  if (key !== undefined) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
      return res.status(400).json({ error: 'Invalid Idempotency-Key' });
    }
    key = 'checkout:' + key;
    fingerprint = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    var previous = Object.hasOwn(db.checkoutRequests, key) && db.checkoutRequests[key];
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        return res.status(409).json({ error: 'This checkout key was already used for a different request' });
      }
      return res.status(201).json(previous.order);
    }
  }

  var result = pricing.resolveItems(db.products, body.items === undefined ? [] : body.items);
  if (result.error) return res.status(400).json({ error: result.error });
  var items = result.items;
  if (!items.length) {
    return res.status(400).json({ error: 'Pick at least one item to place an order' });
  }

  var paymentMode = body.paymentMode === undefined ? 'cash' : body.paymentMode;
  if (typeof paymentMode === 'string') paymentMode = paymentMode.toLowerCase();
  if (['cash', 'upi', 'khata'].indexOf(paymentMode) === -1) {
    return res.status(400).json({ error: 'Select a valid payment mode (cash, UPI, or Khata)' });
  }
  var status = body.status === undefined ? 'completed' : body.status;
  if (status !== 'completed' && status !== 'pending') {
    return res.status(400).json({ error: 'Select a valid fulfillment status' });
  }

  var customerId = null;
  var customerName = typeof body.customer === 'string' ? body.customer.trim() : '';
  if (body.customerId != null && body.customerId !== '') {
    customerId = pricing.positiveInteger(body.customerId);
    var customer = customerId && ledger.findCustomer(db, customerId);
    if (!customer) return res.status(400).json({ error: 'Select a registered customer account' });
    customerName = customer.name;
  }
  if (paymentMode === 'khata' && !customerId) {
    return res.status(400).json({ error: 'Select a registered Khata customer account for credit billing' });
  }
  customerName = customerName || 'Walk-in';

  var stock = inventory.check(db.products, items);
  if (!stock.ok) {
    return res.status(409).json({ error: stock.msg });
  }

  var priced = pricing.priceCart(items, body.coupon);
  if (!priced.couponStatus.valid) {
    return res.status(400).json({ error: priced.couponStatus.error });
  }

  var totals = priced.totals;
  if (paymentMode === 'khata' && status === 'completed') {
    var khataRes = ledger.chargeOrderToKhata(db, customerId, totals.total);
    if (!khataRes.ok) {
      return res.status(409).json({ error: khataRes.error });
    }
  }


  var order = orders.add(db, {
    customer: customerName,
    customerId: customerId,
    paymentMode: paymentMode,
    status: status,
    coupon: priced.couponStatus.code,
    pricing: totals
  });

  if (key !== undefined) {
    db.checkoutRequests[key] = { fingerprint: fingerprint, order: order };
  }
  store.appendAudit(db, 'ORDER_CREATED', 'Order #' + order.id + ' (' + customerName + ') ₹' + order.total.toFixed(2));
  store.write(db);

  res.status(201).json(order);
});

function field(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function transition(action, event, apply) {
  router.post('/orders/:id/' + action, function (req, res) {
    var db = store.read();
    var id = req.params.id;
    if (!orders.get(db, id)) return res.status(404).json({ error: 'Order not found' });
    var body = req.body || {};
    var staff = field(body.staff);
    var detail = field(action === 'cancel' ? body.reason : body.reference);
    if (action !== 'complete' && (!staff || !detail)) {
      return res.status(400).json({ error: 'Staff name and ' +
        (action === 'cancel' ? 'cancellation reason' : 'refund reference') + ' are required.' });
    }
    var result = apply(db, id, detail, staff);
    if (!result.ok) return res.status(409).json({ error: result.error });
    store.appendAudit(db, event, 'Order #' + id + ' ' + staff + ' ' + detail);
    store.write(db);
    res.json(result.order);
  });
}

transition('complete', 'ORDER_COMPLETED', orders.complete);
transition('cancel', 'ORDER_CANCELLED', orders.cancel);
transition('refund', 'REFUND_RECORDED', orders.recordRefund);

module.exports = router;
