var express = require('express');
var transaction = require('./transaction');
var store = require('../lib/store');
var ledger = require('../lib/ledger');

var router = express.Router();

router.get('/customers', transaction.route(['customers', 'settlements'], function (req, db) {
  return { body: {
    customers: ledger.listCustomers(db),
    settlements: (db.settlements || []).slice(0, 25)
  } };
}));

router.post('/customers/:id/settle', transaction.route(['customers', 'settlements', 'auditLog'], function (req, db) {
  var body = req.body || {};

  // Pass amount directly from request payload
  var result = ledger.recordSettlement(
    db,
    req.params.id,
    body.amount,
    body.mode || 'upi',
    body.note || ''
  );

  if (!result.ok) {
    return { status: 400, body: { error: result.error } };
  }

  result.settlement.recordedBy = req.staff.name;
  store.appendAudit(
    db,
    'KHATA_SETTLEMENT',
    req.staff.name + ' / ' + result.customer.name + ' settled ₹' + body.amount + ' via ' + (body.mode || 'upi').toUpperCase()
  );

  return { status: 201, body: result };
}));

module.exports = router;
