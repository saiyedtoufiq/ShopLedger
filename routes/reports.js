var express = require('express');
var config = require('../config');
var store = require('../lib/store');
var reports = require('../lib/reports');
var pricing = require('../lib/pricing');
var inventory = require('../lib/inventory');

var router = express.Router();

router.get('/reports/dashboard', function (req, res) {
  var db = store.read();
  res.json({
    shop: config.shop,
    summary: reports.getDashboardSummary(db),
    recentAudit: (db.auditLog || []).slice(0, 12)
  });
});

router.get('/reports/gst-reconciliation', function (req, res) {
  var db = store.read();
  res.json(reports.getGstReconciliation(db));
});

// Cart live preview calculation for the POS drawer
router.post('/pricing/preview', function (req, res) {
  var db = store.read();
  var body = req.body || {};
  var result = pricing.resolveItems(db.products, body.items === undefined ? [] : body.items);
  if (result.error) return res.status(400).json({ error: result.error });
  var stock = inventory.check(db.products, result.items);
  if (!stock.ok) return res.status(409).json({ error: stock.msg });
  res.json(pricing.priceCart(result.items, body.coupon));
});

router.get('/admin/export', require('./session').allow('admin'), function (req, res) {
  var db = store.read();
  store.appendAudit(db, 'STORE_EXPORTED', req.staff.name);
  store.write(db);
  res.json(db);
});

module.exports = router;
