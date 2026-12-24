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

router.get('/activity', require('./session').allow('manager', 'admin'),
  transaction.route(['auditLog'], (req, db) => {
    const { from = '', to = '', actor = '', action = '', record = '', page = '1' } = req.query;
    const validDate = require('../lib/dates').normalizeDateKey;
    if (![from, to, actor, action, record, page].every(v => typeof v === 'string') ||
        (from && validDate(from) !== from) || (to && validDate(to) !== to) ||
        (from && to && from > to) || !/^[1-9][0-9]{0,7}$/.test(page)) {
      return { status: 400, body: { error: 'Check the date range and activity filters.' } };
    }
    const matches = (value, query) => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase());
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
    const entries = db.auditLog.filter(event => {
      if (from || to) {
        const time = Date.parse(event.ts);
        if (!Number.isFinite(time)) return false;
        const date = day.format(time);
        if ((from && date < from) || (to && date > to)) return false;
      }
      return matches(event.actor, actor) && matches(event.action, action) &&
        matches(event.record || event.details, record);
    });
    const start = (Number(page) - 1) * 50;
    return { body: { total: entries.length, entries: entries.slice(start, start + 50) } };
  }));

router.get('/reports/dashboard', transaction.route(['products', 'customers', 'orders', 'auditLog'], function (req, db) {
  return { body: {
    shop: config.shop,
    summary: reports.getDashboardSummary(db),
    recentAudit: req.staff.role === 'cashier' ? [] : db.auditLog.slice(0, 12)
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
  store.appendAudit(db, 'STORE_EXPORTED', 'Full export', req.staff.name, 'Store');
  return { body: db };
}));

module.exports = router;
