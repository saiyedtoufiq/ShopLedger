var config = require('../config');
var dates = require('./dates');
var inventory = require('./inventory');
var ledger = require('./ledger');

exports.add = function (db, orderData) {
  var pricing = orderData.pricing;
  var order = {
    id: db.nextOrderId++,
    date: orderData.date || dates.today(),
    customer: orderData.customer || 'Walk-in',
    customerId: orderData.customerId || null,
    ...(orderData.customerEmail ? { customerEmail: orderData.customerEmail } : {}),
    ...(orderData.customerPhone ? { customerPhone: orderData.customerPhone } : {}),
    paymentMode: orderData.paymentMode || 'cash',
    status: orderData.status || 'completed',
    pricingVersion: 1,
    items: pricing.lines,
    coupon: orderData.coupon || '',
    subtotal: pricing.subtotal,
    discount: pricing.discount,
    taxable: pricing.taxable,
    tax: pricing.tax,
    cgst: pricing.cgst,
    sgst: pricing.sgst,
    total: pricing.total
  };

  var now = Date.now();
  order.createdAt = new Date(now).toISOString();
  if (order.status === 'pending') {
    order.expiresAt = new Date(now + config.pendingHours * 3600000).toISOString();
    inventory.adjustHeld(db.products, order.items, 1, order);
  } else {
    order.completedAt = order.createdAt;
    inventory.reserve(db.products, order.items, order);
  }
  db.orders.push(order);
  return order;
};

exports.get = function (db, id) {
  for (var i = 0; i < db.orders.length; i++) {
    if (db.orders[i].id == id) return db.orders[i];
  }
  return null;
};

// Legacy pending orders already deducted physical units and billed khata.
function held(order) {
  return order.status === 'pending' && Boolean(order.expiresAt);
}

function failure(error) {
  return { ok: false, error: error };
}

function queueRefund(order, now) {
  if (order.paymentMode !== 'upi' || order.refund) return;
  var payment = order.payment || {};
  var status = String(order.paymentStatus || payment.status || '').toLowerCase();
  var confirmed = ['confirmed', 'paid', 'success', 'captured'].includes(status) || order.paymentConfirmed === true;
  if (!confirmed && ((order.status || 'completed') !== 'completed' || status)) return;
  order.refund = {
    status: confirmed ? 'pending' : 'review',
    paymentReference: order.paymentReference || payment.reference || payment.id || null,
    amount: order.total,
    requestedAt: now
  };
}

function release(db, order, state, now) {
  if (held(order)) {
    inventory.adjustHeld(db.products, order.items, -1, order, state);
  } else {
    if (order.paymentMode === 'khata') {
      if (!ledger.findCustomer(db, order.customerId)) return failure('Khata account missing');
      ledger.reverseOrderDebit(db, order.customerId, order.total);
    }
    // Restore only units that have not already come back as returns.
    const remaining = new Map();
    for (const line of order.items) {
      const id = Number(line.id ?? line.productId);
      remaining.set(id, (remaining.get(id) || 0) + Number(line.qty));
    }
    for (const [id, qty] of remaining) {
      const outstanding = qty - (order.returned?.[id] || 0);
      if (outstanding) inventory.release(db.products, [{ id, qty: outstanding }], order);
    }
  }
  queueRefund(order, now);
  order.status = state;
  return { ok: true, order: order };
}

exports.expireDue = function (db, now) {
  var expired = [];
  for (var order of db.orders) {
    if (held(order) && Date.parse(order.expiresAt) <= now) {
      release(db, order, 'expired', new Date(now).toISOString());
      order.expiredAt = order.expiresAt;
      expired.push(order);
    }
  }
  return expired;
};

exports.complete = function (db, id) {
  var order = exports.get(db, id);
  if (!order || order.status !== 'pending') return failure('Only pending orders can be completed');
  var now = Date.now();
  if (order.upi && order.paymentStatus !== 'paid') return failure('Awaiting verified UPI payment');
  if (held(order)) {
    if (Date.parse(order.expiresAt) <= now) return failure('Reservation expired');
    if (order.paymentMode === 'khata') {
      var charge = ledger.chargeOrderToKhata(db, order.customerId, order.total);
      if (!charge.ok) return charge;
    }
    inventory.adjustHeld(db.products, order.items, -1, order, 'fulfilled');
    inventory.reserve(db.products, order.items, order);
  }
  order.status = 'completed';
  order.completedAt = new Date(now).toISOString();
  return { ok: true, order: order };
};

exports.cancel = function (db, id, reason, staff) {
  var order = exports.get(db, id);
  if (!order || !['pending', 'completed'].includes(order.status || 'completed')) {
    return failure('Only pending or completed orders can be cancelled');
  }
  if (order.returns?.length) return failure('Use returns for the remaining items');
  if (!reason || !staff) return failure('Enter cancellation reason and staff name');
  if (!order.items.every(function (line) {
    return inventory.find(db.products, line.id ?? line.productId) && Number.isSafeInteger(Number(line.qty)) && line.qty > 0;
  })) return failure('Check original product IDs and quantities before cancellation');
  var now = new Date().toISOString();
  var result = release(db, order, 'cancelled', now);
  if (!result.ok) return result;
  order.cancelledAt = now;
  order.cancelReason = reason;
  order.cancelledBy = staff;
  return result;
};

// Lists orders with optional search, status, and date range filters (newest first)
exports.list = function (db, filters) {
  var opts = filters || {};
  var list = db.orders.slice();

  if (opts.status === 'upi-review') {
    list = list.filter(o => o.upiReviews?.length);
  } else if (opts.status === 'refunds') {
    list = list.filter(function (o) {
      return (o.refund && o.refund.status !== 'refunded') ||
        o.returns?.some(r => r.mode === 'upi' && r.refund.status !== 'refunded');
    });
  } else if (opts.status && opts.status !== 'all') {
    list = list.filter(function (o) {
      return (o.status || 'completed') === opts.status;
    });
  }

  if (opts.search) {
    var q = String(opts.search).toLowerCase().trim();
    list = list.filter(function (o) {
      var idMatch = ('#' + o.id).indexOf(q) !== -1;
      var custMatch = String(o.customer || 'Walk-in').toLowerCase().indexOf(q) !== -1;
      var couponMatch = String(o.coupon || '').toLowerCase().indexOf(q) !== -1;
      return idMatch || custMatch || couponMatch;
    });
  }

  if (opts.from) {
    var fromKey = dates.normalizeDateKey(opts.from);
    list = list.filter(function (o) {
      return dates.normalizeDateKey(o.date) >= fromKey;
    });
  }

  if (opts.to) {
    var toKey = dates.normalizeDateKey(opts.to);
    list = list.filter(function (o) {
      var key = dates.normalizeDateKey(o.date);
      return key && key <= toKey;
    });
  }

  // newest first
  return list.sort(function (a, b) {
    var aKey = dates.normalizeDateKey(a.date);
    var bKey = dates.normalizeDateKey(b.date);
    if (aKey === bKey) return b.id - a.id;
    return aKey < bKey ? 1 : -1;
  });
};
