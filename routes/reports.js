var express = require('express');
var config = require('../config');
var transaction = require('./transaction');
var store = require('../lib/store');
var reports = require('../lib/reports');
var pricing = require('../lib/pricing');
var inventory = require('../lib/inventory');

var router = express.Router();
const daily = require('../lib/daily');
const dailyTables = ['orders', 'settlements', 'auditLog'];

router.get('/reports/daily', transaction.route(dailyTables, (req, db) => daily.report(db, req.query)));
router.post('/reports/daily/close', transaction.route(dailyTables, (req, db) =>
  daily.close(db, req.body || {}, req.staff.name, req.get('Idempotency-Key'))));
router.post('/reports/daily/match', transaction.route(dailyTables, (req, db) =>
  daily.match(db, req.body || {})));

router.get('/reports/dashboard', transaction.route(['products', 'customers', 'orders', 'auditLog'], function (req, db) {
  return { body: {
    shop: config.shop,
    summary: reports.getDashboardSummary(db),
    recentAudit: (db.auditLog || []).slice(0, 12)
  } };
}));

router.get('/reports/gst-reconciliation', transaction.route(['orders'], function (req, db) {
  return { body: reports.getGstReconciliation(db) };
}));

// Cart live preview calculation for the POS drawer
router.post('/pricing/preview', transaction.route(['products'], function (req, db) {
  var body = req.body || {};
  var result = pricing.resolveItems(db.products, body.items === undefined ? [] : body.items);
  if (result.error) return { status: 400, body: { error: result.error } };
  var stock = inventory.check(db.products, result.items);
  if (!stock.ok) return { status: 409, body: { error: stock.msg } };
  return { body: pricing.priceCart(result.items, body.coupon) };
}));

router.get('/admin/export', require('./session').allow('admin'), transaction.route(undefined, function (req, db) {
  store.appendAudit(db, 'STORE_EXPORTED', req.staff.name);
  return { body: db };
}));

module.exports = router;
