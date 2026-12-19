var inventory = require('./inventory');
var ledger = require('./ledger');
var invoice = require('./invoice');
var round2 = require('./tax').round2;

exports.getDashboardSummary = function (db) {
  var orders = db.orders || [];
  var completedCount = 0;
  var expiredCount = 0;

  var grossRevenue = 0;
  var totalTaxCollected = 0;
  var totalDiscountGiven = 0;
  var nextExpiry = null;
  var pendingValue = 0;
  var pendingCount = 0;
  var cancelledCount = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if (o.status === 'cancelled') {
      cancelledCount++;
      continue;
    }
    if (o.status === 'pending') {
      pendingCount++;
      if (o.expiresAt && (!nextExpiry || o.expiresAt < nextExpiry)) nextExpiry = o.expiresAt;
      pendingValue += Number(o.total || 0);
    }
    if (o.status === 'expired') expiredCount++;
    if ((o.status || 'completed') !== 'completed') continue;
    completedCount++;
    grossRevenue += Number(o.total || 0);
    totalTaxCollected += Number(o.tax || 0);
    totalDiscountGiven += Number(o.discount || 0);
  }

  var customers = ledger.listCustomers(db);
  var totalKhataReceivable = 0;
  for (var j = 0; j < customers.length; j++) {
    totalKhataReceivable += Number(customers[j].balance || 0);
  }

  var invSummary = inventory.summarize(db.products || []);
  var recon = exports.getGstReconciliation(db);

  return {
    grossRevenue: round2(grossRevenue),
    totalTaxCollected: round2(totalTaxCollected),
    totalDiscountGiven: round2(totalDiscountGiven),
    totalOrders: orders.length,
    activeOrdersCount: completedCount + pendingCount,
    completedCount: completedCount,
    expiredCount: expiredCount,
    pendingHours: require('../config').pendingHours,
    nextExpiry: nextExpiry,
    pendingValue: round2(pendingValue),
    pendingCount: pendingCount,
    cancelledCount: cancelledCount,
    totalKhataReceivable: round2(totalKhataReceivable),
    inventory: invSummary,
    reconciliationMismatchCount: recon.mismatchCount,
    reconciliationTotalDelta: recon.totalDelta
  };
};

// Compares stored Order Ledger figures (pricing.js) against Accountant Invoice figures (invoice.js)
exports.getGstReconciliation = function (db) {
  var orders = db.orders || [];
  var rows = [];
  var mismatchCount = 0;
  var totalDelta = 0;

  for (var i = 0; i < orders.length; i++) {
    var o = orders[i];
    if ((o.status || 'completed') !== 'completed') continue;

    var inv = invoice.computeInvoiceFigures(o);
    var differences = invoice.compareToLedger(o, inv);
    var matched = Object.values(differences).every(function (delta) { return delta === 0; });

    if (!matched) {
      mismatchCount++;
      totalDelta = round2(totalDelta + Math.abs(differences.total));
    }

    rows.push({
      orderId: o.id,
      date: o.date,
      customer: o.customer || 'Walk-in',
      coupon: o.coupon || '',
      ledgerSubtotal: round2(o.subtotal),
      ledgerDiscount: round2(o.discount),
      ledgerTax: round2(o.tax),
      ledgerTotal: round2(o.total),
      invoiceSubtotal: inv.subtotal,
      invoiceDiscount: inv.discount,
      invoiceTaxable: inv.taxable,
      invoiceTax: inv.tax,
      invoiceCgst: inv.cgst,
      invoiceSgst: inv.sgst,
      invoiceTotal: inv.total,
      subtotalDelta: differences.subtotal,
      discountDelta: differences.discount,
      taxDelta: differences.tax,
      delta: differences.total,
      matched: matched
    });
  }

  return {
    totalChecked: rows.length,
    mismatchCount: mismatchCount,
    totalDelta: totalDelta,
    rows: rows
  };
};
