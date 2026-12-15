var express = require('express');
var crypto = require('crypto');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var router = express.Router();

router.get('/orders', function (req, res) {
  var db = store.read();
  var filters = {
    status: req.query.status || 'all',
    search: req.query.search || '',
    from: req.query.from || '',
    to: req.query.to || ''
  };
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

  var sub = pricing.subtotal(items);
  var rawCoupon = coupons.normalizeCode(body.coupon);
  if (rawCoupon) {
    var checkCoupon = coupons.validate(rawCoupon, sub);
    if (!checkCoupon.valid) {
      return res.status(400).json({ error: checkCoupon.error });
    }
  }

  var totals = pricing.computeTotals(items, rawCoupon);
  if (paymentMode === 'khata') {
    var khataRes = ledger.chargeOrderToKhata(db, customerId, totals.total);
    if (!khataRes.ok) {
      return res.status(409).json({ error: khataRes.error });
    }
  }

  inventory.reserve(db.products, items);

  var order = orders.add(db, {
    customer: customerName,
    customerId: customerId,
    paymentMode: paymentMode,
    status: status,
    items: items,
    coupon: rawCoupon,
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  });

  if (key !== undefined) {
    db.checkoutRequests[key] = { fingerprint: fingerprint, order: order };
  }
  store.appendAudit(db, 'ORDER_CREATED', 'Order #' + order.id + ' (' + customerName + ') ₹' + order.total.toFixed(2));
  store.write(db);

  res.status(201).json(order);
});

router.post('/orders/:id/cancel', function (req, res) {
  var db = store.read();
  var reason = (req.body && req.body.reason) ? req.body.reason : 'Cancelled from order desk';
  var result = orders.cancel(db, req.params.id, reason);

  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }

  store.appendAudit(db, 'ORDER_CANCELLED', 'Order #' + result.order.id + ' cancelled');
  store.write(db);

  res.json(result.order);
});

module.exports = router;
