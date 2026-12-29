'use strict';
const router = require('express').Router();
const transaction = require('./transaction');
const store = require('../lib/store');
const ledger = require('../lib/ledger');
const statement = require('../lib/statement');
const { requirePermission } = require('./session');
const manage = requirePermission('khata');

router.get('/checkout/customers', requirePermission('sales'), transaction.route(['customers'], (req, db) => ({
  body: { customers: db.customers.filter(customer => !customer.archived).map(({ id, name }) => ({ id, name })) }
})));

router.get('/customers', manage, transaction.route(['customers', 'settlements'], (req, db) => ({
  body: {
    customers: ledger.listCustomers(db),
    settlements: db.settlements.slice().sort((a, b) => b.id - a.id).slice(0, 25)
  }
})));

function change(action) {
  return transaction.route(['customers', 'auditLog'], (req, db) => {
    const current = ledger.findCustomer(db, req.params.id);
    if (!current && action !== 'create') return { status: 404, body: { error: 'Unknown customer.' } };
    if (current?.archived) return { status: 409, body: { error: 'Account already archived.' } };
    let customer = current;
    if (action === 'archive') {
      current.archived = true;
    } else {
      const result = ledger.saveCustomer(db, current, req.body);
      if (result.error) return { status: 400, body: result };
      customer = result.customer;
    }
    store.appendAudit(db, 'CUSTOMER_' + action.toUpperCase(), customer.name, req.staff.name, 'Account #' + customer.id);
    return { status: current ? 200 : 201, body: customer };
  });
}

router.post('/customers', manage, change('create'));
router.post('/customers/:id/edit', manage, change('edit'));
router.post('/customers/:id/archive', manage, change('archive'));

router.post('/customers/:id/settle', manage, transaction.route(['customers', 'settlements', 'auditLog'], (req, db) => {
  const { amount, mode, note, date, reference } = req.body || {};
  const result = ledger.recordSettlement(db, req.params.id, amount, mode, note,
    { date, reference, key: req.get('Idempotency-Key'), staff: req.staff.name });
  if (!result.ok) return { status: result.status || 400, body: { error: result.error, field: result.field } };
  if (!result.replay) store.appendAudit(db, 'KHATA_SETTLEMENT',
    result.settlement.mode + ' ' + result.settlement.amount + ' INR / ' + result.settlement.reference,
    req.staff.name, 'Account #' + result.customer.id + ' / Payment #' + result.settlement.id, result.settlement.note);
  return { status: 201, body: result };
}));

router.get('/customers/:id/statement', manage, transaction.route(['customers', 'orders', 'settlements', 'auditLog'], (req, db) => {
  const customer = ledger.findCustomer(db, req.params.id);
  if (!customer) return { status: 404, body: { error: 'Unknown customer.' } };
  const report = statement.build(db, customer, req.query);
  if (report.error) return { status: 400, body: report };
  if (['csv', 'print'].includes(req.query.format)) {
    store.appendAudit(db, 'STATEMENT_EXPORTED', req.query.format, req.staff.name, 'Account #' + customer.id);
  }
  if (req.query.format === 'print') return { html: statement.print(report) };
  if (req.query.format === 'csv') return { csv: statement.csv(report), filename: 'statement-' + customer.id + '.csv' };
  return { body: report };
}));

module.exports = router;
