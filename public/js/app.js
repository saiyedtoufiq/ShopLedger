var session = null;
var inventoryProducts = [];
var allProducts = [];
var cartQuantities = {}; // productId -> qty
var activeCategory = 'all';
var customersList = [];
var previewVersion = 0;
var pendingCheckout = null;
var checkoutInFlight = false;

function get(url, cb) {
  var x = new XMLHttpRequest();
  x.open('GET', url);
  if (session) x.setRequestHeader('X-Desk-User', session.name);
  x.onload = function () {
    if (x.status === 401 && session) lockSession();
    try {
      cb(JSON.parse(x.responseText), x.status);
    } catch (e) {
      cb(null, x.status);
    }
  };
  x.send();
}

function requestKey() {
  return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function post(url, data, cb, checkoutKey) {
  var x = new XMLHttpRequest();
  x.open('POST', url);
  if (session) x.setRequestHeader('X-Desk-User', session.name);
  x.setRequestHeader('Content-Type', 'application/json');
  if (checkoutKey) x.setRequestHeader('Idempotency-Key', checkoutKey);
  x.timeout = 15000;
  x.onload = function () {
    if (x.status === 401 && session) lockSession();
    var parsed;
    try {
      parsed = JSON.parse(x.responseText);
    } catch (e) {
      return cb(0, { error: 'The server returned an unreadable response.' });
    }
    cb(x.status, parsed);
  };
  x.onerror = x.ontimeout = x.onabort = function () {
    cb(0, { error: 'No response received. Check the connection and try again.' });
  };
  x.send(JSON.stringify(data));
}

function fmtMoney(n) {
  var val = Number(n || 0);
  return '₹' + val.toFixed(2);
}

var expiryTimer;
function loadDashboardSummary() {
  get('/api/reports/dashboard', function (data) {
    if (!data || !data.summary) return;
    var s = data.summary;
    document.getElementById('pending-option').textContent = 'Pending (hold for ' + s.pendingHours + ' h)';
    window.clearTimeout(expiryTimer);
    if (s.nextExpiry) {
      var delay = Math.min(2147483647, Math.max(1000, Date.parse(s.nextExpiry) - Date.now() + 250));
      expiryTimer = window.setTimeout(function () {
        loadDashboardSummary();
        loadProducts();
        if (document.getElementById('view-orders').style.display !== 'none') loadOrders();
      }, delay);
    }

    document.getElementById('kpi-revenue').textContent = fmtMoney(s.grossRevenue);
    document.getElementById('kpi-tax').textContent =
      'GST Collected: ' + fmtMoney(s.totalTaxCollected) + ' · Discounts: ' + fmtMoney(s.totalDiscountGiven);

    document.getElementById('kpi-orders').textContent = s.totalOrders + ' Orders';
    document.getElementById('kpi-orders-sub').textContent =
      s.completedCount + ' completed / ' + s.pendingCount + ' pending (' + fmtMoney(s.pendingValue) + ') / ' + s.cancelledCount + ' cancelled / ' + s.expiredCount + ' expired';

    document.getElementById('kpi-khata').textContent = fmtMoney(s.totalKhataReceivable);

    var inv = s.inventory || {};
    document.getElementById('kpi-stock').textContent = (inv.totalSkus || 0) + ' SKUs';
    document.getElementById('kpi-stock-sub').textContent =
      (inv.outOfStockCount || 0) + ' out of stock · ' + (inv.lowStockCount || 0) + ' low stock';

    document.getElementById('badge-orders').textContent = s.totalOrders;

    var alertBtn = document.getElementById('recon-alert-btn');
    var alertText = document.getElementById('recon-alert-text');
    var badgeAudit = document.getElementById('badge-audit');

    if (s.reconciliationMismatchCount > 0) {
      alertBtn.className = 'alert-chip';
      alertText.textContent = s.reconciliationMismatchCount + ' Invoice GST Mismatches (Δ ' + fmtMoney(s.reconciliationTotalDelta) + ')';
      badgeAudit.className = 'tab-badge warn';
      badgeAudit.textContent = s.reconciliationMismatchCount;
    } else {
      alertBtn.className = 'alert-chip ok';
      alertText.textContent = 'Invoices & Ledger Balanced';
      badgeAudit.className = 'tab-badge ok';
      badgeAudit.textContent = 'OK';
    }
  });
}

function stockBadge(sellable, selected, threshold = 2) {
  var remaining = sellable - selected;
  var state = remaining <= 0 ? 'out' : remaining <= threshold ? 'low' : 'in';
  var label = selected ? remaining + ' left after cart' :
    sellable <= 0 ? 'Out of Stock (0)' :
    sellable <= threshold ? sellable + ' Left (Low)' : sellable + ' Available';
  return '<span class="stock-pill ' + state + '">' + orderText(label) + '</span>';
}

function renderCatalogTable() {
  var search = (document.getElementById('pos-search').value || '').toLowerCase().trim();
  var html = '';

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];
    if (activeCategory !== 'all' && p.category !== activeCategory) continue;
    if (search) {
      var match = p.name.toLowerCase().indexOf(search) !== -1 ||
        p.sku.toLowerCase().indexOf(search) !== -1 ||
        p.category.toLowerCase().indexOf(search) !== -1 ||
        String(p.hsn).indexOf(search) !== -1;
      if (!match) continue;
    }

    var sellable = p.sellable != null ? p.sellable : p.stock;

    var reservedNote = p.reserved ? '<div class="prod-cat">Physical: ' + orderText(p.stock) + ' · Reserved: ' + orderText(p.reserved) + '</div>' : '';
    var curQty = cartQuantities[p.id] || 0;
    var disabled = pendingCheckout || !sellable ? ' disabled' : '';

    html += '<tr>' +
      '<td><div><span class="sku-code">' + orderText(p.sku) + '</span><span class="prod-name">' + orderText(p.name) + '</span></div>' +
      '<div class="prod-cat">' + orderText(p.category) + ' · per ' + orderText(p.unit || 'unit') + '</div></td>' +
      '<td><span class="hsn-badge">HSN ' + orderText(p.hsn) + '</span><span class="gst-badge">' + orderText(p.gstPercent) + '% GST</span></td>' +
      '<td class="r"><strong>' + fmtMoney(p.price) + '</strong></td>' +
      '<td class="r"><span id="stock-' + Number(p.id) + '">' + stockBadge(sellable, curQty, p.reorderLevel) + '</span>' + reservedNote + '</td>' +
      '<td class="c">' +
      '<div class="qty-stepper">' +
      '<button type="button" class="qty-btn" aria-label="Decrease quantity for ' + orderText(p.name) + '"' + (pendingCheckout || !curQty ? ' disabled' : '') + ' onclick="stepQty(' + Number(p.id) + ', -1)">-</button>' +
      '<input aria-label="Quantity for ' + orderText(p.name) + '" type="number" min="0" max="' + Number(sellable) + '" step="1" value="' + Number(curQty) + '" id="qty-' + Number(p.id) + '"' + disabled + ' oninput="onQtyInput(' + Number(p.id) + ', this.value)" onblur="this.value = cartQuantities[' + Number(p.id) + '] || 0">' +
      '<button type="button" class="qty-btn" aria-label="Increase quantity for ' + orderText(p.name) + '"' + (pendingCheckout || curQty >= sellable ? ' disabled' : '') + ' onclick="stepQty(' + Number(p.id) + ', 1)">+</button>' +
      '</div>' +
      '</td>' +
      '</tr>';
  }

  if (!html) {
    html = '<tr><td colspan="5" class="c" style="padding:24px;color:#64748b">No products match the current filter.</td></tr>';
  }

  document.querySelector('#products tbody').innerHTML = html;
}

window.stepQty = function (productId, delta) {
  window.onQtyInput(productId, (cartQuantities[productId] || 0) + delta);
};

window.onQtyInput = function (productId, rawVal) {
  if (pendingCheckout) return;
  var product = allProducts.find(function (p) { return p.id === productId; });
  if (!product) return;
  var limit = product.sellable != null ? product.sellable : product.stock;
  var val = Math.min(limit, Math.max(0, Math.floor(Number(rawVal) || 0)));
  var input = document.getElementById('qty-' + productId);
  if (input) {
    if (rawVal !== '') input.value = val;
    input.previousElementSibling.disabled = val === 0;
    input.nextElementSibling.disabled = val >= limit;
  }
  if (val === (cartQuantities[productId] || 0)) return;
  if (val) cartQuantities[productId] = val;
  else delete cartQuantities[productId];
  var badge = document.getElementById('stock-' + productId);
  if (badge) badge.innerHTML = stockBadge(limit, val, product.reorderLevel);
  updateCartPreview();
};

function getSelectedCartItems() {
  var items = [];
  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];
    var q = parseInt(cartQuantities[p.id] || 0, 10);
    if (q > 0) {
      items.push({
        id: p.id,
        name: p.name,
        price: p.price,
        sellable: p.sellable != null ? p.sellable : p.stock,
        qty: q
      });
    }
  }
  return items;
}

function updateCartPreview() {
  var version = ++previewVersion;
  var items = getSelectedCartItems();
  var lines = items.map(function (item) { return { id: item.id, qty: item.qty }; });
  var countEl = document.getElementById('cart-count');
  var listEl = document.getElementById('cart-items-list');
  var feedbackEl = document.getElementById('coupon-feedback');
  var couponCode = document.getElementById('coupon').value;
  var retryButton = document.getElementById('retry-preview');
  retryButton.hidden = true;
  feedbackEl.className = 'field-hint';
  feedbackEl.textContent = '';

  var totalUnits = 0;
  for (var i = 0; i < items.length; i++) {
    totalUnits += items[i].qty;
  }
  countEl.textContent = items.length + ' SKUs, ' + totalUnits + ' units';

  document.getElementById('preview-subtotal').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-discount').textContent = items.length ? '—' : '-₹0.00';
  document.getElementById('preview-tax').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-cgst').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-sgst').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-total').textContent = items.length ? '—' : '₹0.00';

  if (!items.length) {
    listEl.className = 'cart-items-empty';
    listEl.innerHTML = 'No items selected yet. Adjust quantities in the catalog table.';
    return;
  }

  listEl.className = '';
  renderCartItems(listEl, items);

  post('/api/pricing/preview', { items: lines, coupon: couponCode }, function (status, res) {
    if (version !== previewVersion) return;
    if (status !== 200 || !res || !res.totals) {
      feedbackEl.className = 'field-hint err';
      feedbackEl.textContent = (res && res.error) || 'Could not load the cart preview.';
      retryButton.hidden = false;
      if (status === 409 && !pendingCheckout) loadProducts();
      return;
    }
    var t = res.totals;
    renderCartItems(listEl, items, t.lines);
    document.getElementById('preview-subtotal').textContent = fmtMoney(t.subtotal);
    document.getElementById('preview-discount').textContent = '-' + fmtMoney(t.discount);
    document.getElementById('preview-tax').textContent = fmtMoney(t.tax);
    document.getElementById('preview-cgst').textContent = fmtMoney(t.cgst);
    document.getElementById('preview-sgst').textContent = fmtMoney(t.sgst);
    document.getElementById('preview-total').textContent = fmtMoney(t.total);

    if (couponCode && res.couponStatus) {
      if (res.couponStatus.valid) {
        feedbackEl.className = 'field-hint ok';
        feedbackEl.textContent = 'Promo applied: saved ' + fmtMoney(t.discount);
      } else {
        feedbackEl.className = 'field-hint err';
        feedbackEl.textContent = res.couponStatus.error;
      }
    } else {
      feedbackEl.textContent = '';
    }
  });
}

function renderCartItems(listEl, items, lines) {
  listEl.innerHTML = items.map(function (item, index) {
    var gross = lines ? fmtMoney(lines[index].gross) : '—';
    return '<div class="cart-mini-item">' +
      '<div><span>' + orderText(item.name) + ' &times; ' + orderText(item.qty) + '</span>' +
      '<div class="prod-cat">' + (item.sellable - item.qty) + ' left after cart</div></div>' +
      '<div class="r"><strong>' + gross + '</strong>' +
      '<button type="button" class="remove-item"' + (pendingCheckout ? ' disabled' : '') +
      ' onclick="onQtyInput(' + Number(item.id) + ', 0)">Remove</button></div></div>';
  }).join('');
}

function loadProducts() {
  var include = document.getElementById('include-archived').checked;
  get('/api/products' + (include ? '?archived=all' : ''), function (data) {
    if (!Array.isArray(data) || !session) return;
    inventoryProducts = data;
    data = data.filter(p => !p.archived);
    var previous = getSelectedCartItems();
    allProducts = data;
    const categories = [...new Set(data.map(p => p.category))];
    if (!categories.includes(activeCategory)) activeCategory = 'all';
    document.getElementById('pos-categories').innerHTML = ['all', ...categories].map((cat, index) =>
      '<button type="button" class="cat-pill' + (cat === activeCategory ? ' active' : '') +
      '" data-index="' + index + '">' + (index ? orderText(cat) : 'All Items') + '</button>').join('');
    document.getElementById('pos-categories').onclick = function (event) {
      const button = event.target.closest('button');
      if (!button) return;
      activeCategory = categories[Number(button.dataset.index) - 1] || 'all';
      for (const pill of this.children) pill.classList.toggle('active', pill === button);
      renderCatalogTable();
    };
    if (previous.length && !pendingCheckout) {
      var adjusted = {};
      data.forEach(function (p) {
        var limit = p.sellable != null ? p.sellable : p.stock;
        if (cartQuantities[p.id]) adjusted[p.id] = Math.min(cartQuantities[p.id], limit);
      });
      cartQuantities = adjusted;
      if (previous.some(function (item) { return adjusted[item.id] !== item.qty; })) {
        var msg = document.getElementById('msg');
        msg.className = 'err';
        msg.textContent = 'Stock changed. Quantities were reduced to available stock. Review the cart before placing the order.';
      }
      updateCartPreview();
    }
    renderCatalogTable();
    renderInventoryAuditTable();
  });
}

var customerLoadVersion = 0;
function loadCustomersDropdown() {
  const version = ++customerLoadVersion;
  get('/api/customers', function (data) {
    if (version !== customerLoadVersion || !session || !data || !data.customers) return;
    customersList = data.customers;

    var posSelect = document.getElementById('customer-select');
    var settleSelect = document.getElementById('settle-customer');

    var posOpts = '<option value="">-- Walk-in / Custom Name --</option>';
    var settleOpts = '<option value="">Choose an account</option>';

    for (var i = 0; i < customersList.length; i++) {
      var c = customersList[i];
      if (!c.archived) posOpts += '<option value="' + Number(c.id) + '">#' + Number(c.id) + ' · ' + orderText(c.name) + ' (' + orderText(c.type) + ' · Due: ' + fmtMoney(c.balance) + ')</option>';
      if (c.balance > 0) settleOpts += '<option value="' + Number(c.id) + '">#' + Number(c.id) + ' · ' + orderText(c.name) + (c.archived ? ' [Archived]' : '') + ' (Due: ' + fmtMoney(c.balance) + ')</option>';
    }

    var selectedCustomer = getSelectedCartItems().length ? posSelect.value : '';
    posSelect.innerHTML = posOpts;
    posSelect.value = selectedCustomer;
    if (!posSelect.value) posSelect.value = '';
    posSelect.onchange();
    const selected = settleSelect.value;
    settleSelect.innerHTML = settleOpts;
    settleSelect.value = selected;
    document.getElementById('new-customer').hidden = session?.role === 'cashier';

    renderKhataTable(data.customers, data.settlements || []);
  });
}

function orderText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function orderTime(value) {
  return new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
}

var refundOrders = {};
var orderRequest = 0;
function loadOrders() {
  var version = ++orderRequest;
  var search = document.getElementById('orders-search').value || '';
  var status = document.getElementById('orders-status').value || 'all';
  var from = document.getElementById('orders-from').value || '';
  var to = document.getElementById('orders-to').value || '';

  var qs = '?status=' + encodeURIComponent(status) +
    '&search=' + encodeURIComponent(search) +
    '&from=' + encodeURIComponent(from) +
    '&to=' + encodeURIComponent(to);

  get('/api/orders' + qs, function (data) {
    if (version !== orderRequest) return;
    var error = document.getElementById('orders-filter-error');
    error.textContent = '';
    if (!Array.isArray(data)) {
      error.textContent = (data && data.error) || 'Could not load orders.';
      document.querySelector('#orders tbody').innerHTML = '';
      return;
    }
    var html = '';
    for (var i = 0; i < data.length; i++) {
      var o = data[i];
      var itemSummary = (o.items || []).map(function (it) {
        return it.name + ' (' + it.qty + ')';
      }).join(', ');

      var st = o.status || 'completed';
      var details = '';
      var actions = '';
      if (st === 'pending') {
        details = o.expiresAt ? 'Expires ' + orderTime(o.expiresAt) : 'Legacy order / no expiry';
        if (o.upi) actions += ' <button class="btn btn-secondary" onclick="openUpi(' + Number(o.id) + ')">UPI status</button>';
        else actions += ' <button class="btn btn-secondary" onclick="completeOrder(' + Number(o.id) + ')">Complete</button>';
      }
      if (o.returns?.length) details += ' / ' + o.returns.map(r =>
        'R' + r.id + ' ' + fmtMoney(r.amountPaise / 100) + ' ' + r.refund.status).join(' / ');
      if (session.role !== 'cashier' && st === 'completed' && o.pricingVersion === 1 && !o.returned) {
        actions += ' <button class="btn btn-secondary" onclick="openReturns(' + Number(o.id) + ')">Returns</button>';
      }
      if (session.role !== 'cashier' && !o.returns?.length && (st === 'pending' || st === 'completed')) {
        actions += ' <button class="btn btn-danger-outline" onclick="cancelOrder(' + Number(o.id) + ')">Cancel</button>';
      }
      if (st === 'cancelled') {
        details = [o.cancelReason, o.cancelledBy, o.cancelledAt && (String(o.cancelledAt).includes('T') ?
          orderTime(o.cancelledAt) : o.cancelledAt)].filter(Boolean).join(' / ');
      }
      if (st === 'expired') details = orderTime(o.expiredAt);
      if (o.upi) {
        details += ' / UPI ' + o.paymentStatus;
        for (const a of o.upi) if (a.rrn) details += ' / RRN ' + a.rrn + ' ' + orderTime(a.confirmedAt);
        for (const r of o.upiReviews || []) details += ' / REVIEW ' + r.reason + ' ' + r.paymentId;
      }
      if (o.refund) {
        details += ' / UPI refund ' + o.refund.status + ' ' + fmtMoney(o.refund.amount) +
          ' ' + (o.refund.paymentReference || '') + ' ' + (o.refund.reference || '');
        details += ' ' + (o.refund.proposedPayment || '') + ' ' + (o.refund.submittedBy || '');
        if (session.role !== 'cashier' && o.refund.status !== 'refunded') {
          refundOrders[o.id] = o;
          if (o.refund.status === 'awaiting_approval') {
            if (session.role === 'admin' && session.name !== o.refund.submittedBy) {
              actions += ' <button class="btn btn-secondary" onclick="reviewRefund(' + Number(o.id) + ', true)">Approve</button>' +
                ' <button class="btn btn-danger-outline" onclick="reviewRefund(' + Number(o.id) + ', false)">Reject</button>';
            }
          } else if (!o.refund.key) {
            actions += ' <button class="btn btn-secondary" onclick="recordRefund(' + Number(o.id) + ')">Record external refund</button>';
          }
          if (session.sandbox && o.refund.status !== 'awaiting_approval') {
            actions += ' <button class="btn btn-secondary" onclick="sandboxRefund(' + Number(o.id) + ')">' +
              (o.refund.key ? 'Check test refund' : 'Test refund') + '</button>';
          }
        }
      }

      html += '<tr>' +
        '<td><strong>#' + Number(o.id) + '</strong></td>' +
        '<td>' + orderText(o.date) + '</td>' +
        '<td><strong>' + orderText(o.customer || 'Walk-in') + '</strong></td>' +
        '<td style="max-width:260px;font-size:12px;color:#475569">' + orderText(itemSummary) + '</td>' +
        '<td><span class="sku-code">' + orderText((o.paymentMode || 'cash').toUpperCase()) + '</span></td>' +
        '<td>' + (o.coupon ? '<span class="gst-badge">' + orderText(o.coupon) + '</span>' : '<span style="color:#94a3b8">-</span>') + '</td>' +
        '<td class="r">' + fmtMoney(o.subtotal) + '</td>' +
        '<td class="r" style="color:#15803d">' + (o.discount ? '-' + fmtMoney(o.discount) : '₹0.00') + '</td>' +
        '<td class="r">' + fmtMoney(o.tax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(o.total) + '</strong></td>' +
        '<td><span class="status-pill ' + orderText(st) + '">' + orderText(st) + '</span><div class="prod-cat">' + orderText(details) + '</div></td>' +
        '<td class="r" style="white-space:nowrap">' +
        '<a class="btn-link" href="/orders/' + Number(o.id) + '/invoice" target="_blank">Invoice &nearr;</a>' +
        actions +
        '</td>' +
        '</tr>';
    }

    if (!html) {
      html = '<tr><td colspan="12" class="c" style="padding:24px;color:#64748b">No orders match the selected criteria.</td></tr>';
    }

    document.querySelector('#orders tbody').innerHTML = html;
  });
}

function changeOrder(id, action, payload) {
  var msg = document.getElementById('orders-action-msg');
  post('/api/orders/' + id + '/' + action, payload, function (status, res) {
    msg.className = status === 200 ? 'ok' : 'err';
    msg.textContent = status === 200 ? 'Order #' + id + ' ' + res.status +
      (res.refund ? '. UPI refund: ' + res.refund.status : '') :
      (res && res.error) || 'Check the order status before retrying.';
    loadOrders();
    loadProducts();
    loadCustomersDropdown();
    loadDashboardSummary();
  });
}

window.completeOrder = function (id) {
  if (window.confirm('Complete order #' + id + ' and commit stock?')) changeOrder(id, 'complete', {});
};

window.cancelOrder = function (id) {
  var reason = window.prompt('Reason for cancelling order #' + id + '?');
  if (!reason || !reason.trim()) return;
  changeOrder(id, 'cancel', { reason: reason });
};

window.recordRefund = function (id) {
  var r = refundOrders[id].refund;
  var payment = r.paymentReference || window.prompt('Original UPI payment reference for #' + id);
  if (!payment) return;
  var ref = window.prompt('Only after refunding ' + fmtMoney(r.amount) + ' externally, enter the successful refund reference for administrator review.');
  if (ref) changeOrder(id, 'refund', { action: 'record', reference: ref, paymentReference: payment,
    amountPaise: Math.round(r.amount * 100) });
};

window.reviewRefund = function (id, approve) {
  var r = refundOrders[id].refund;
  var reason = approve ? '' : window.prompt('Reason for rejecting the refund record');
  if (!approve && !reason) return;
  if (approve && !window.confirm('Verified ' + fmtMoney(r.amount) + ' refunded for payment ' +
      r.proposedPayment + ' under reference ' + r.reference + ' with the provider?')) return;
  changeOrder(id, 'refund', { action: approve ? 'approve' : 'reject', reference: r.reference,
    reason: reason, paymentReference: r.proposedPayment, amountPaise: Math.round(r.amount * 100) });
};

window.sandboxRefund = function (id) {
  var r = refundOrders[id].refund;
  var payment = r.paymentReference || window.prompt('Razorpay test payment ID for #' + id);
  if (payment && window.confirm('Submit or check test refund of ' + fmtMoney(r.amount) + ' for ' + payment + '?')) {
    changeOrder(id, 'refund', { action: 'sandbox', paymentReference: payment });
  }
};

function renderKhataTable(customers, settlements) {
  var html = '';
  for (var i = 0; i < customers.length; i++) {
    var c = customers[i];
    var balColor = c.balance > 0 ? '#b91c1c' : '#15803d';
    html += '<tr>' +
      '<td><strong>#' + Number(c.id) + ' · ' + orderText(c.name) + (c.archived ? ' [Archived]' : '') + '</strong><div class="prod-cat">' + orderText(c.phone || '') + '</div></td>' +
      '<td><span class="sku-code">' + orderText(c.type) + '</span>' +
      (c.gstin ? '<div class="prod-cat">' + orderText(c.gstin) + '</div>' : '') + '</td>' +
      '<td class="r">' + fmtMoney(c.creditLimit) + '</td>' +
      '<td class="r">' + fmtMoney(c.openingBalance) + '</td>' +
      '<td class="r">' + fmtMoney(c.totalBilled) + '</td>' +
      '<td class="r">' + fmtMoney(c.totalSettled) + '</td>' +
      '<td class="r"><strong style="color:' + balColor + '">' + fmtMoney(c.balance) + '</strong></td>' +
      '<td class="r"><button class="btn btn-secondary btn-sm" onclick="showStatement(' + Number(c.id) + ')">Statement</button>' +
      (c.balance > 0 ? '<button class="btn btn-ghost btn-sm" onclick="prefillSettlement(' + Number(c.id) + ')">Settle</button>' : '') +
      (!c.archived && session?.role !== 'cashier' ? '<button class="btn btn-ghost btn-sm" onclick="editCustomer(' + Number(c.id) + ')">Edit</button>' : '') +
      '</td>' +
      '</tr>';
  }
  document.querySelector('#customers-table tbody').innerHTML = html;

  var feedHtml = '';
  for (var j = 0; j < settlements.length; j++) {
    var s = settlements[j];
    feedHtml += '<div class="settlement-card">' +
      '<div class="settlement-card-top"><span>' + orderText(s.customerName) + '</span><span style="color:#15803d">+' + fmtMoney(s.amount) + '</span></div>' +
      '<div class="settlement-card-sub">' + orderText(s.date) + ' · ' + orderText(String(s.mode).toUpperCase()) + ' · ' + orderText(s.reference || '#' + s.id) + ' · ' + orderText(s.note || '') + '</div>' +
      '</div>';
  }
  document.getElementById('settlements-list').innerHTML = feedHtml || '<div class="prod-cat">No settlements logged yet.</div>';
}

window.prefillSettlement = function (customerId) {
  if (document.getElementById('settle-customer').disabled) return;
  document.getElementById('settle-customer').value = String(customerId);
  document.getElementById('settle-amount').focus();
};

function renderInventoryAuditTable() {
  var html = '';
  var manage = session && session.role !== 'cashier';
  document.getElementById('add-product').hidden = !manage;
  for (var p of inventoryProducts) {
    var sellable = p.sellable ?? p.stock;
    var health = p.archived ? 'Archived' : sellable <= p.reorderLevel ?
      '<span class="stock-pill low">Reorder · ≤ ' + orderText(p.reorderLevel) + '</span>' :
      '<span class="stock-pill in">Healthy</span>';
    var actions = '<button class="btn btn-secondary btn-sm" onclick="openCatalog(' + Number(p.id) + ', true)">Stock</button>';
    if (manage && !p.archived) actions += '<button class="btn btn-ghost btn-sm" onclick="openCatalog(' + Number(p.id) + ')">Edit</button>';

    html += '<tr>' +
      '<td><span class="sku-code">' + orderText(p.sku) + '</span></td>' +
      '<td><strong>' + orderText(p.name) + '</strong></td>' +
      '<td>' + orderText(p.category) + '</td>' +
      '<td><span class="hsn-badge">' + orderText(p.hsn) + '</span></td>' +
      '<td class="r">' + orderText(p.gstPercent) + '%</td>' +
      '<td class="r">' + fmtMoney(p.price) + '</td>' +
      '<td class="r">' + orderText(p.stock) + '</td>' +
      '<td class="r">' + orderText(p.reserved || 0) + '</td>' +
      '<td class="r"><strong>' + Number(sellable) + '</strong></td>' +
      '<td>' + health + '</td><td>' + actions + '</td>' +
      '</tr>';
  }
  document.querySelector('#inventory-audit-table tbody').innerHTML = html;
}

function loadGstReconciliation() {
  get('/api/reports/gst-reconciliation', function (data) {
    if (!data || !data.rows) return;
    var pill = document.getElementById('recon-summary-pill');
    if (data.mismatchCount > 0) {
      pill.className = 'status-pill cancelled';
      pill.textContent = data.mismatchCount + ' of ' + data.totalChecked + ' Orders Mismatched (Δ ' + fmtMoney(data.totalDelta) + ')';
    } else {
      pill.className = 'status-pill completed';
      pill.textContent = 'All ' + data.totalChecked + ' Active Invoices Balanced';
    }

    var html = '';
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      var badge = r.matched
        ? '<span class="status-pill completed">Matched</span>'
        : '<span class="status-pill cancelled">Mismatch</span>';

      var deltaStr = (r.delta > 0 ? '+' : '') + fmtMoney(r.delta);
      var otherDeltas = { Subtotal: r.subtotalDelta, Discount: r.discountDelta, GST: r.taxDelta };
      var deltaDetails = Object.keys(otherDeltas).filter(function (label) {
        return otherDeltas[label];
      }).map(function (label) {
        var amount = otherDeltas[label];
        return '<div class="prod-cat">' + label + ' ' + (amount > 0 ? '+' : '') + fmtMoney(amount) + '</div>';
      }).join('');
      var deltaStyle = r.matched ? 'color:#15803d' : 'color:#b91c1c;font-weight:700';

      html += '<tr>' +
        '<td><a class="btn-link" href="/orders/' + Number(r.orderId) + '/invoice" target="_blank">#' + Number(r.orderId) + ' &nearr;</a></td>' +
        '<td>' + orderText(r.date) + '</td>' +
        '<td>' + orderText(r.customer) + '</td>' +
        '<td>' + (r.coupon ? '<span class="gst-badge">' + orderText(r.coupon) + '</span>' : '-') + '</td>' +
        '<td class="r">' + fmtMoney(r.ledgerSubtotal) + '</td>' +
        '<td class="r">-' + fmtMoney(r.ledgerDiscount) + '</td>' +
        '<td class="r">' + fmtMoney(r.ledgerTax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(r.ledgerTotal) + '</strong></td>' +
        '<td class="r">-' + fmtMoney(r.invoiceDiscount) + '</td>' +
        '<td class="r">' + fmtMoney(r.invoiceTax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(r.invoiceTotal) + '</strong></td>' +
        '<td class="r" style="' + deltaStyle + '">' + deltaStr + deltaDetails + '</td>' +
        '<td>' + badge + '</td>' +
        '</tr>';
    }
    document.querySelector('#recon-table tbody').innerHTML = html;
  });
}

function showTab(which) {
  var tabs = ['new', 'orders', 'khata', 'audit', 'daily', 'activity'];
  for (var i = 0; i < tabs.length; i++) {
    var t = tabs[i];
    document.getElementById('view-' + t).style.display = (t === which) ? '' : 'none';
    document.getElementById('tab-' + t).ariaCurrent = t === which ? 'page' : null;
    document.getElementById('tab-' + t).className = (t === which) ? 'tab-link active' : 'tab-link';
  }
  if (which === 'orders') {
    loadOrders();
    loadDashboardSummary();
  }
  if (which === 'activity') loadActivity();
  if (which === 'daily') loadDaily();
  if (which === 'new') loadProducts();
  if (which === 'khata') loadCustomersDropdown();
  if (which === 'audit') {
    loadGstReconciliation();
    loadProducts();
  }
}

// Event bindings
document.getElementById('tab-new').onclick = function () { showTab('new'); return false; };
document.getElementById('tab-orders').onclick = function () { showTab('orders'); return false; };
document.getElementById('tab-khata').onclick = function () { showTab('khata'); return false; };
document.getElementById('tab-audit').onclick = function () { showTab('audit'); return false; };
document.getElementById('recon-alert-btn').onclick = function () { showTab('audit'); };

document.getElementById('pos-search').oninput = function () {
  renderCatalogTable();
};

var promoChips = document.querySelectorAll('#promo-chips .promo-chip');
for (var pIdx = 0; pIdx < promoChips.length; pIdx++) {
  promoChips[pIdx].onclick = function () {
    if (pendingCheckout) return;
    document.getElementById('coupon').value = this.getAttribute('data-code');
    updateCartPreview();
  };
}

document.getElementById('coupon').oninput = function () {
  updateCartPreview();
};

document.getElementById('retry-preview').onclick = updateCartPreview;

document.getElementById('customer-select').onchange = function () {
  var val = this.value;
  var walkinGroup = document.getElementById('walkin-name-group');
  if (val) {
    walkinGroup.style.display = 'none';
  } else {
    walkinGroup.style.display = '';
  }
};

document.getElementById('clear-cart').onclick = function () {
  if (pendingCheckout) return;
  cartQuantities = {};
  document.getElementById('coupon').value = '';
  document.getElementById('customer').value = '';
  document.getElementById('customer-select').value = '';
  document.getElementById('walkin-name-group').style.display = '';
  document.getElementById('msg').className = '';
  document.getElementById('msg').innerHTML = '';
  renderCatalogTable();
  updateCartPreview();
};

function renderCheckoutControls() {
  var locked = Boolean(pendingCheckout);
  document.querySelectorAll('.remove-item').forEach(function (button) {
    button.disabled = locked;
  });
  ['clear-cart', 'customer-select', 'customer', 'payment-mode', 'order-status', 'coupon'].forEach(function (id) {
    document.getElementById(id).disabled = locked;
  });
  var button = document.getElementById('place');
  var qr = document.getElementById('payment-mode').value === 'upi';
  document.getElementById('order-status').disabled = locked || qr;
  button.disabled = checkoutInFlight;
  button.textContent = checkoutInFlight ? 'Saving Order…' :
    locked ? 'Retry Checkout' : qr ? 'Show UPI QR' :
    document.getElementById('order-status').value === 'pending' ? 'Reserve Stock' : 'Place Order & Commit Stock';
  renderCatalogTable();
}

document.getElementById('payment-mode').onchange = renderCheckoutControls;
document.getElementById('order-status').onchange = renderCheckoutControls;

document.getElementById('place').onclick = function () {
  if (checkoutInFlight) return;
  var msg = document.getElementById('msg');
  if (!pendingCheckout) {
    var items = getSelectedCartItems().map(function (item) { return { id: item.id, qty: item.qty }; });
    if (!items.length) {
      msg.className = 'err';
      msg.textContent = 'Pick at least one item from the catalog';
      return;
    }

    var key = requestKey();
    var selectedCustId = document.getElementById('customer-select').value;
    pendingCheckout = {
      key: key,
      payload: {
        items: items,
        customerId: selectedCustId ? Number(selectedCustId) : null,
        customer: document.getElementById('customer').value,
        paymentMode: document.getElementById('payment-mode').value,
        status: document.getElementById('order-status').value,
        coupon: document.getElementById('coupon').value
      }
    };
  }

  checkoutInFlight = true;
  msg.className = '';
  msg.textContent = '';
  renderCheckoutControls();
  post('/api/orders', pendingCheckout.payload, function (status, res) {
    checkoutInFlight = false;
    if (status === 201 && res && Number.isSafeInteger(res.id) && Number.isFinite(res.total)) {
      pendingCheckout = null;
      cartQuantities = {};
      msg.className = 'ok';
      if (res.upi) {
        msg.textContent = 'Order #' + Number(res.id) + ' · Reopen UPI status in Order History.';
        openUpi(res.id);
      } else if (res.status === 'pending') {
        msg.textContent = 'Order #' + Number(res.id) + ' reserved until ' + orderTime(res.expiresAt) +
          '. Complete or cancel it in Order History.';
      } else msg.innerHTML = '<strong>Order #' + Number(res.id) + ' placed!</strong> Ledger Total: ' + fmtMoney(res.total) +
        ' &middot; <a href="/orders/' + Number(res.id) + '/invoice" target="_blank">Open GST Invoice &nearr;</a>';
      loadProducts();
      updateCartPreview();
      loadDashboardSummary();
      loadCustomersDropdown();
    } else if ((status === 400 || status === 409) && res && res.error) {
      pendingCheckout = null;
      msg.className = 'err';
      msg.textContent = res.error;
      if (status === 409) loadProducts();
    } else {
      msg.className = 'err';
      msg.textContent = 'Could not confirm whether the order was saved. Use Retry Checkout to check the same order.';
    }
    renderCheckoutControls();
  }, pendingCheckout.key);
};

document.getElementById('btn-filter-orders').onclick = function () {
  loadOrders();
};

document.getElementById('btn-reset-orders').onclick = function () {
  document.getElementById('orders-search').value = '';
  document.getElementById('orders-status').value = 'all';
  document.getElementById('orders-from').value = '';
  document.getElementById('orders-to').value = '';
  loadOrders();
};

var expiryLock;
var previousName;
function lockSession() {
  document.getElementById('return-dialog').close?.();
  document.getElementById('upi-dialog').close?.();
  for (const id of ['catalog-dialog', 'account-dialog', 'statement-dialog']) document.getElementById(id).close?.();
  session = null;
  document.body.className = 'locked';
  document.getElementById('signin-error').textContent = 'Session ended. Sign in again.';
}

function startSession(account) {
  if (!account || !account.name) return;
  if (previousName && previousName !== account.name) return window.location.reload();
  previousName = account.name;
  session = account;
  document.getElementById('tab-activity').style.display = account.role === 'cashier' ? 'none' : '';
  if (document.getElementById('view-activity').style.display === '') {
    showTab(account.role === 'cashier' ? 'new' : 'activity');
  }
  if (typeof resumeUpi === 'function') resumeUpi();
  document.body.className = '';
  document.getElementById('account').textContent = account.name + ' / ' + account.role + (account.sandbox ? ' / TEST' : '');
  window.clearTimeout(expiryLock);
  expiryLock = window.setTimeout(lockSession, Math.max(0, account.expiresAt - Date.now()));
  loadProducts();
  loadCustomersDropdown();
  loadDashboardSummary();
  loadGstReconciliation();
  if (document.getElementById('view-orders').style.display !== 'none') loadOrders();
}

document.getElementById('signin').onsubmit = function (event) {
  event.preventDefault();
  var password = document.getElementById('staff-password');
  post('/api/login', { name: document.getElementById('staff-name').value.trim(), password: password.value },
    function (status, data) {
      password.value = '';
      if (status === 200) {
        notifyOtherTabs();
        return startSession(data);
      }
      document.getElementById('signin-error').textContent = (data && data.error) || 'Could not sign in.';
    });
};

document.getElementById('signout').onclick = function () {
  post('/api/logout', {}, function (status) {
    if (status === 200) {
      notifyOtherTabs();
      window.location.reload();
    }
    else window.alert('Could not sign out. Retry before leaving this desk.');
  });
};
if (window.addEventListener) {
  window.addEventListener('storage', function (event) {
    if (event.key === 'shopledger-session' && session) lockSession();
  });
}
function notifyOtherTabs() {
  try { window.localStorage.setItem('shopledger-session', String(Date.now())); } catch (e) {}
}
get('/api/session', startSession);
