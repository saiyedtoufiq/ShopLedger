var session = null;
var inventoryProducts = [];
var allProducts = [];
var cartQuantities = {}; // productId -> qty
var activeCategory = 'all';
var customersList = [];
var previewVersion = 0;
var pendingCheckout = null;
var checkoutInFlight = false;
let checkoutStep = 'products';
let savedSale = null;
let cartPreviewReady = false;

function canAccess(grant) {
  return session?.permissions.includes(grant) === true;
}

function get(url, cb) {
  var x = new XMLHttpRequest();
  x.open('GET', url);
  if (session) x.setRequestHeader('X-Desk-User', session.name);
  x.timeout = 15000;
  x.onload = function () {
    if (x.status === 401 && session) lockSession();
    var parsed = null;
    try { parsed = JSON.parse(x.responseText); } catch {}
    if (parsed?.code === 'permission_denied') refreshSessionPermissions();
    cb(parsed, x.status);
  };
  x.onerror = x.ontimeout = x.onabort = function () { cb(null, 0); };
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
    if (parsed?.code === 'permission_denied') refreshSessionPermissions();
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

function showState(id, text, state = '') {
  const element = document.getElementById(id);
  element.dataset.state = state;
  if (element.textContent !== text) element.textContent = text;
}

function updateTable(id, html) {
  const body = document.querySelector('#' + id + ' tbody');
  const trigger = document.activeElement;
  const row = body.contains(trigger) && trigger.closest('tr');
  const identity = row && row.dataset.row;
  const controlKey = item => item.id || item.getAttribute('onclick') || item.getAttribute('href');
  const action = identity && controlKey(trigger);
  body.innerHTML = html;
  if (!action) return;
  const replacement = Array.from(body.rows).find(item => item.dataset.row === identity);
  const controls = Array.from(replacement?.querySelectorAll('button:enabled, input:enabled, a[href]') || []);
  const control = controls.find(item => controlKey(item) === action);
  (control || controls[0] || body.closest('.table-wrap')).focus({ preventScroll: true });
}

function containDialogFocus(dialog) {
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const stops = Array.from(dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
      .filter(control => control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length);
    const first = stops[0], last = stops.at(-1);
    const active = document.activeElement;
    if (first && (active === (event.shiftKey ? first : last) || (event.shiftKey && !stops.includes(active)))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });
}

document.querySelectorAll('dialog').forEach(containDialogFocus);

function openDialog(dialog, fallback) {
  const trigger = document.activeElement;
  const action = trigger.getAttribute('onclick');
  dialog.addEventListener('close', () => {
    if (!session) return;
    if (trigger.isConnected && trigger !== document.body && trigger.getClientRects().length && !trigger.disabled) {
      trigger.focus();
      return;
    }
    const replacement = action && Array.from(document.querySelectorAll('button[onclick]'))
      .find(button => button.getAttribute('onclick') === action && button.getClientRects().length && !button.disabled);
    (replacement || document.getElementById(fallback))?.focus();
  }, { once: true });
  dialog.showModal();
}

var expiryTimer;
function loadDashboardSummary() {
  if (!session) return;
  const dashboard = canAccess('dashboard');
  get(dashboard ? '/api/reports/dashboard' : '/api/checkout/status', function (data) {
    if (!session || dashboard !== canAccess('dashboard')) return;
    var s = dashboard ? data?.summary : data;
    if (!s) {
      if (dashboard) document.getElementById('recon-alert-text').textContent = 'Unable to load shop summary';
      return;
    }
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

    if (!dashboard) return;
    document.getElementById('kpi-revenue').textContent = fmtMoney(s.grossRevenue);
    document.getElementById('kpi-tax').textContent =
      'GST Collected: ' + fmtMoney(s.totalTaxCollected) + ' · Discounts: ' + fmtMoney(s.totalDiscountGiven);

    document.getElementById('kpi-orders').textContent = s.totalOrders + ' Orders';
    document.getElementById('kpi-orders-sub').textContent =
      s.completedCount + ' completed / ' + s.pendingCount + ' pending (' + fmtMoney(s.pendingValue) + ') / ' + s.cancelledCount + ' cancelled / ' + s.expiredCount + ' expired';

    if (canAccess('khata')) document.getElementById('kpi-khata').textContent = fmtMoney(s.totalKhataReceivable);
    document.getElementById('badge-orders').textContent = s.totalOrders;
    if (!canAccess('inventory')) return;

    var inv = s.inventory || {};
    document.getElementById('kpi-stock').textContent = (inv.totalSkus || 0) + ' SKUs';
    document.getElementById('kpi-stock-sub').textContent =
      (inv.outOfStockCount || 0) + ' out of stock · ' + (inv.lowStockCount || 0) + ' low stock';

    var alertBtn = document.getElementById('recon-alert-btn');
    var alertText = document.getElementById('recon-alert-text');
    var badgeAudit = document.getElementById('badge-audit');

    if (s.reconciliationMismatchCount > 0) {
      alertBtn.className = 'alert-chip';
      alertText.textContent = s.reconciliationMismatchCount + ' GST mismatches (Δ ' + fmtMoney(s.reconciliationTotalDelta) + ')';
      badgeAudit.className = 'tab-badge warn';
      badgeAudit.textContent = s.reconciliationMismatchCount;
    } else {
      alertBtn.className = 'alert-chip ok';
      alertText.textContent = 'GST reconciled';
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
    var availability = stockBadge(sellable, curQty, p.reorderLevel);

    html += '<tr data-row="' + Number(p.id) + '">' +
      '<th scope="row"><span class="sku-code">' + orderText(p.sku) + '</span><span class="prod-name">' + orderText(p.name) + '</span>' +
      '<div class="prod-cat">' + orderText(p.category) + ' · per ' + orderText(p.unit || 'unit') + '</div>' +
      '<div class="prod-cat">HSN ' + orderText(p.hsn) + ' · ' + orderText(p.gstPercent) + '% GST</div>' +
      '<div class="catalog-mobile-pricing"><strong>' + fmtMoney(p.price) + '</strong><div id="mobile-stock-' +
      Number(p.id) + '">' + availability + '</div>' + reservedNote + '</div></th>' +
      '<td class="r catalog-pricing"><strong>' + fmtMoney(p.price) + '</strong><div id="stock-' + Number(p.id) +
      '">' + availability + '</div>' + reservedNote + '</td>' +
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
    html = '<tr><td colspan="3" class="empty-cell">No products match your search.</td></tr>';
  }

  updateTable('products', html);
}

window.stepQty = function (productId, delta) {
  const button = document.activeElement;
  window.onQtyInput(productId, (cartQuantities[productId] || 0) + delta);
  if (button.classList.contains('qty-btn') && button.disabled) document.getElementById('qty-' + productId)?.focus();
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
  showState('products-step-error', '');
  showState('cart-warning', '');
  const availability = stockBadge(limit, val, product.reorderLevel);
  for (const prefix of ['stock-', 'mobile-stock-']) {
    const badge = document.getElementById(prefix + productId);
    if (badge) badge.innerHTML = availability;
  }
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
  cartPreviewReady = false;
  var items = getSelectedCartItems();
  var lines = items.map(function (item) { return { id: item.id, qty: item.qty }; });
  var countEl = document.getElementById('cart-count');
  var listEl = document.getElementById('cart-items-list');
  const removingItem = listEl.contains(document.activeElement);
  var feedbackEl = document.getElementById('coupon-feedback');
  var couponCode = document.getElementById('coupon').value;
  var retryButton = document.getElementById('retry-preview');
  retryButton.hidden = true;
  feedbackEl.className = 'field-hint';
  feedbackEl.textContent = items.length ? 'Calculating totals…' : '';
  const coupon = document.getElementById('coupon');
  coupon.removeAttribute('aria-invalid');

  var totalUnits = 0;
  for (var i = 0; i < items.length; i++) {
    totalUnits += items[i].qty;
  }
  countEl.textContent = 'Cart items (' + totalUnits + ')';

  document.getElementById('preview-subtotal').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-discount').textContent = items.length ? '—' : '-₹0.00';
  document.getElementById('preview-tax').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-cgst').textContent = items.length ? '—' : '₹0.00';
  document.getElementById('preview-sgst').textContent = items.length ? '—' : '₹0.00';
  setCartTotal(items.length ? '—' : '₹0.00');

  if (!items.length) {
    listEl.className = 'cart-items-empty';
    listEl.textContent = 'Your cart is empty.';
    if (document.getElementById('cart-announcement').textContent) {
      showState('cart-announcement', 'Cart is empty.');
    }
    if (document.activeElement === document.body && removingItem) document.getElementById('checkout-title').focus();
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
    cartPreviewReady = res.couponStatus?.valid !== false;
    renderCartItems(listEl, items, t.lines);
    document.getElementById('preview-subtotal').textContent = fmtMoney(t.subtotal);
    document.getElementById('preview-discount').textContent = '-' + fmtMoney(t.discount);
    document.getElementById('preview-tax').textContent = fmtMoney(t.tax);
    document.getElementById('preview-cgst').textContent = fmtMoney(t.cgst);
    document.getElementById('preview-sgst').textContent = fmtMoney(t.sgst);
    setCartTotal(fmtMoney(t.total));
    showState('cart-announcement', totalUnits + (totalUnits === 1 ? ' unit. ' : ' units. ') +
      'Total payable ' + fmtMoney(t.total));

    if (couponCode && res.couponStatus) {
      if (res.couponStatus.valid) {
        feedbackEl.className = 'field-hint ok';
        feedbackEl.textContent = 'Promo applied: saved ' + fmtMoney(t.discount);
      } else {
        feedbackEl.className = 'field-hint err';
        feedbackEl.textContent = res.couponStatus.error;
        coupon.setAttribute('aria-invalid', 'true');
      }
    } else {
      feedbackEl.textContent = '';
    }
  });
}

function setCartTotal(value) {
  document.getElementById('preview-total').textContent = value;
  document.getElementById('shortcut-total').textContent = value;
  document.getElementById('payment-total').textContent = value;
}

function renderCartItems(listEl, items, lines) {
  const focused = document.activeElement.closest('.remove-item')?.id;
  listEl.innerHTML = items.map(function (item, index) {
    var gross = lines ? fmtMoney(lines[index].gross) : '—';
    return '<div class="cart-mini-item">' +
      '<div><span>' + orderText(item.name) + ' &times; ' + orderText(item.qty) + '</span>' +
      '<div class="prod-cat">' + (item.sellable - item.qty) + ' left after cart</div></div>' +
      '<div class="r"><strong>' + gross + '</strong>' +
      '<button type="button" id="remove-' + Number(item.id) + '" aria-label="Remove ' + orderText(item.name) + '" class="remove-item"' + (pendingCheckout ? ' disabled' : '') +
      ' onclick="onQtyInput(' + Number(item.id) + ', 0)">Remove</button></div></div>';
  }).join('');
  if (focused) (document.getElementById(focused) || listEl.querySelector('.remove-item'))?.focus({ preventScroll: true });
}

let productRequest = 0;
function loadProducts() {
  const version = ++productRequest;
  const inventoryAccess = canAccess('inventory');
  var include = inventoryAccess && document.getElementById('include-archived').checked;
  get('/api/products' + (include ? '?archived=all' : ''), function (data) {
    if (version !== productRequest || !session || inventoryAccess !== canAccess('inventory')) return;
    if (!Array.isArray(data)) {
      showState('catalog-state', 'Could not load products. Use Refresh to try again.', 'error');
      showState('inventory-state', 'Could not load inventory. Use Refresh to try again.', 'error');
      return;
    }
    showState('catalog-state', '');
    showState('inventory-state', data.length ? '' : 'No products in inventory.');
    inventoryProducts = inventoryAccess ? data : [];
    data = data.filter(p => !p.archived);
    var previous = getSelectedCartItems();
    allProducts = data;
    const categories = [...new Set(data.map(p => p.category))];
    if (!categories.includes(activeCategory)) activeCategory = 'all';
    document.getElementById('pos-categories').innerHTML = ['all', ...categories].map((cat, index) =>
      '<button type="button" class="cat-pill' + (cat === activeCategory ? ' active' : '') +
      '" aria-pressed="' + (cat === activeCategory) + '" data-index="' + index + '">' +
      (index ? orderText(cat) : 'All products') + '</button>').join('');
    document.getElementById('pos-categories').onclick = function (event) {
      const button = event.target.closest('button');
      if (!button) return;
      activeCategory = categories[Number(button.dataset.index) - 1] || 'all';
      for (const pill of this.children) {
        pill.classList.toggle('active', pill === button);
        pill.setAttribute('aria-pressed', pill === button);
      }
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
        showState('cart-warning', msg.textContent, 'error');
      }
      updateCartPreview();
    }
    renderCatalogTable();
    if (inventoryAccess) renderInventoryAuditTable();
  });
}

var customerLoadVersion = 0;
function loadCustomersDropdown() {
  const version = ++customerLoadVersion;
  const khata = canAccess('khata');
  get(khata ? '/api/customers' : '/api/checkout/customers', function (data) {
    if (version !== customerLoadVersion || !session || khata !== canAccess('khata')) return;
    if (!data?.customers) {
      showState('customers-state', 'Could not load accounts. Use Refresh to try again.', 'error');
      return;
    }
    showState('customers-state', data.customers.length ? '' : 'No customer accounts yet.');
    customersList = data.customers;

    var posSelect = document.getElementById('customer-select');
    var settleSelect = document.getElementById('settle-customer');

    var posOpts = '<option value="">Walk-in customer</option>';
    var settleOpts = '<option value="">Choose an account</option>';

    for (var i = 0; i < customersList.length; i++) {
      var c = customersList[i];
      if (!c.archived) posOpts += '<option value="' + Number(c.id) + '">#' + Number(c.id) + ' · ' + orderText(c.name) + '</option>';
      if (c.balance > 0) settleOpts += '<option value="' + Number(c.id) + '">#' + Number(c.id) + ' · ' + orderText(c.name) + (c.archived ? ' [Archived]' : '') + '</option>';
    }

    var selectedCustomer = getSelectedCartItems().length ? posSelect.value : '';
    posSelect.innerHTML = posOpts;
    posSelect.value = selectedCustomer;
    if (!posSelect.value) posSelect.value = '';
    syncCheckoutAccount();
    const selected = settleSelect.value;
    settleSelect.innerHTML = settleOpts;
    settleSelect.value = selected;
    updateSettlementAccount();
    document.getElementById('new-customer').hidden = !khata;

    if (khata) renderKhataTable(data.customers, data.settlements || []);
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

  const fromField = document.getElementById('orders-from');
  const toField = document.getElementById('orders-to');
  const validation = document.getElementById('orders-filter-error');
  fromField.removeAttribute('aria-invalid');
  toField.removeAttribute('aria-invalid');
  validation.textContent = '';
  if (from && to && from > to) {
    ++orderRequest;
    showState('orders-state', '');
    toField.setAttribute('aria-invalid', 'true');
    validation.textContent = 'Enter an end date on or after the start date.';
    toField.focus();
    return;
  }
  showState('orders-state', 'Loading orders…');
  get('/api/orders' + qs, function (data) {
    if (version !== orderRequest) return;
    var error = document.getElementById('orders-filter-error');
    error.textContent = '';
    showState('orders-state', '');
    if (!session) return;
    if (!Array.isArray(data)) {
      error.textContent = (data && data.error) || 'Could not load orders.';
      updateTable('orders', '');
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
        if (o.upi) actions += ' <button class="btn btn-secondary" aria-label="UPI status for order ' + Number(o.id) + '" onclick="openUpi(' + Number(o.id) + ')">UPI status</button>';
        else actions += ' <button class="btn btn-secondary" aria-label="Complete for order ' + Number(o.id) + '" onclick="completeOrder(' + Number(o.id) + ')">Complete</button>';
      }
      if (o.returns?.length) details += ' / ' + o.returns.map(r =>
        'R' + r.id + ' ' + fmtMoney(r.amountPaise / 100) + ' ' + r.refund.status).join(' / ');
      if (canAccess('orderManagement') && st === 'completed' && o.pricingVersion === 1 && !o.returned) {
        actions += ' <button class="btn btn-secondary" aria-label="Returns for order ' + Number(o.id) + '" onclick="openReturns(' + Number(o.id) + ')">Returns</button>';
      }
      if (canAccess('orderManagement') && !o.returns?.length && (st === 'pending' || st === 'completed')) {
        actions += ' <button class="btn btn-danger-outline" aria-label="Cancel for order ' + Number(o.id) + '" onclick="cancelOrder(' + Number(o.id) + ')">Cancel</button>';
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
        if (canAccess('orderManagement') && o.refund.status !== 'refunded') {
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

      html += '<tr data-row="' + Number(o.id) + '">' +
        '<th scope="row">#' + Number(o.id) + '</th>' +
        '<td>' + orderText(o.date) + '</td>' +
        '<td><strong>' + orderText(o.customer || 'Walk-in') + '</strong></td>' +
        '<td class="item-summary">' + orderText(itemSummary) + '</td>' +
        '<td><span class="sku-code">' + orderText((o.paymentMode || 'cash').toUpperCase()) + '</span></td>' +
        '<td>' + (o.coupon ? '<span class="gst-badge">' + orderText(o.coupon) + '</span>' : '<span style="color:#94a3b8">-</span>') + '</td>' +
        '<td class="r">' + fmtMoney(o.subtotal) + '</td>' +
        '<td class="r" style="color:#15803d">' + (o.discount ? '-' + fmtMoney(o.discount) : '₹0.00') + '</td>' +
        '<td class="r">' + fmtMoney(o.tax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(o.total) + '</strong></td>' +
        '<td><span class="status-pill ' + orderText(st) + '">' + orderText(st) + '</span><div class="prod-cat">' + orderText(details) + '</div></td>' +
        '<td class="r"><div class="row-actions">' +
        '<a class="btn-link" aria-label="Invoice for order ' + Number(o.id) + '" href="/orders/' + Number(o.id) + '/invoice" target="_blank">Invoice &nearr;</a>' +
        actions +
        '</div></td>' +
        '</tr>';
    }

    if (!html) {
      html = '<tr><td colspan="12" class="empty-cell">No orders match the selected criteria.</td></tr>';
    }

    updateTable('orders', html);
    showState('orders-state', data.length ? data.length + (data.length === 1 ? ' order found.' : ' orders found.') :
      'No orders match the selected criteria.');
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
  const dialog = document.getElementById('cancel-dialog');
  const form = document.getElementById('cancel-form');
  const reason = document.getElementById('cancel-reason');
  document.getElementById('cancel-title').textContent = 'Cancel order #' + id;
  reason.value = '';
  reason.setCustomValidity('');
  reason.oninput = () => reason.setCustomValidity('');
  form.onsubmit = event => {
    event.preventDefault();
    if (!reason.value.trim()) {
      reason.setCustomValidity('Enter a reason for cancellation.');
      reason.reportValidity();
      return;
    }
    dialog.close();
    changeOrder(id, 'cancel', { reason: reason.value });
  };
  openDialog(dialog, 'screen-title');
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
    html += '<tr data-row="' + Number(c.id) + '">' +
      '<th scope="row"><strong>#' + Number(c.id) + ' · ' + orderText(c.name) + (c.archived ? ' [Archived]' : '') + '</strong><div class="prod-cat">' + orderText(c.phone || '') + '</div></th>' +
      '<td><span class="sku-code">' + orderText(c.type) + '</span>' +
      (c.gstin ? '<div class="prod-cat">' + orderText(c.gstin) + '</div>' : '') + '</td>' +
      '<td class="r">' + fmtMoney(c.creditLimit) + '</td>' +
      '<td class="r">' + fmtMoney(c.openingBalance) + '</td>' +
      '<td class="r">' + fmtMoney(c.totalBilled) + '</td>' +
      '<td class="r">' + fmtMoney(c.totalSettled) + '</td>' +
      '<td class="r"><strong style="color:' + balColor + '">' + fmtMoney(c.balance) + '</strong></td>' +
      '<td class="r"><div class="row-actions"><button class="btn btn-secondary btn-sm" aria-label="Statement for ' +
      orderText(c.name) + '" onclick="showStatement(' + Number(c.id) + ')">Statement</button>' +
      (c.balance > 0 ? '<button class="btn btn-ghost btn-sm" onclick="prefillSettlement(' + Number(c.id) + ')">Settle</button>' : '') +
      (!c.archived && canAccess('khata') ? '<button class="btn btn-ghost btn-sm" onclick="editCustomer(' + Number(c.id) + ')">Edit</button>' : '') +
      '</div></td>' +
      '</tr>';
  }
  updateTable('customers-table', html);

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
  updateSettlementAccount();
  document.getElementById('settle-amount').focus();
};

function renderInventoryAuditTable() {
  var html = '';
  var manage = canAccess('inventory');
  document.getElementById('add-product').hidden = !manage;
  for (var p of inventoryProducts) {
    var sellable = p.sellable ?? p.stock;
    var health = p.archived ? 'Archived' : sellable <= p.reorderLevel ?
      '<span class="stock-pill low">Reorder · ≤ ' + orderText(p.reorderLevel) + '</span>' :
      '<span class="stock-pill in">Healthy</span>';
    var actions = '<button class="btn btn-secondary btn-sm" onclick="openCatalog(' + Number(p.id) + ', true)">Stock</button>';
    if (manage && !p.archived) actions += '<button class="btn btn-ghost btn-sm" onclick="openCatalog(' + Number(p.id) + ')">Edit</button>';

    html += '<tr data-row="' + Number(p.id) + '">' +
      '<td><span class="sku-code">' + orderText(p.sku) + '</span></td>' +
      '<td><strong>' + orderText(p.name) + '</strong></td>' +
      '<td>' + orderText(p.category) + '</td>' +
      '<td><span class="hsn-badge">' + orderText(p.hsn) + '</span></td>' +
      '<td class="r">' + orderText(p.gstPercent) + '%</td>' +
      '<td class="r">' + fmtMoney(p.price) + '</td>' +
      '<td class="r">' + orderText(p.stock) + '</td>' +
      '<td class="r">' + orderText(p.reserved || 0) + '</td>' +
      '<td class="r"><strong>' + Number(sellable) + '</strong></td>' +
      '<td>' + health + '</td><td class="r"><div class="row-actions">' + actions + '</div></td>' +
      '</tr>';
  }
  updateTable('inventory-audit-table', html);
}

function loadGstReconciliation() {
  if (!canAccess('inventory')) return;
  var pill = document.getElementById('recon-summary-pill');
  pill.className = 'status-pill';
  pill.textContent = 'Loading reconciliation…';
  get('/api/reports/gst-reconciliation', function (data) {
    if (!canAccess('inventory')) return;
    if (!data?.rows) {
      pill.className = 'status-pill cancelled';
      pill.textContent = 'Could not load reconciliation';
      return;
    }
    if (data.mismatchCount > 0) {
      pill.className = 'status-pill cancelled';
      pill.textContent = data.mismatchCount + ' of ' + data.totalChecked + ' Orders Mismatched (Δ ' + fmtMoney(data.totalDelta) + ')';
    } else {
      pill.className = 'status-pill completed';
      pill.textContent = data.totalChecked ? data.totalChecked + ' invoices matched' : 'No invoices to reconcile';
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

if (window.matchMedia) {
  const compact = window.matchMedia('(max-width: 48rem)');
  const summary = document.getElementById('kpi-strip');
  summary.open = !compact.matches;
  compact.addEventListener('change', event => { summary.open = !event.matches; });
}

const sectionTitles = {
  new: 'New sale', orders: 'Order history', khata: 'Customer khata', audit: 'Inventory and GST',
  daily: 'Daily closing', activity: 'Staff activity', staff: 'Staff'
};

const sectionGrants = { new: 'sales', orders: 'orders', khata: 'khata', audit: 'inventory',
  daily: 'daily', activity: 'activity', staff: 'admin' };
let currentSection = 'new';

function applyAccess() {
  for (const [section, permission] of Object.entries(sectionGrants)) {
    document.getElementById('tab-' + section).hidden = !canAccess(permission);
  }
  const dashboard = canAccess('dashboard');
  document.getElementById('kpi-strip').hidden = !dashboard || currentSection !== 'new';
  document.getElementById('badge-orders').hidden = !dashboard;
  document.getElementById('recon-alert-btn').hidden = !dashboard || !canAccess('inventory');
  document.getElementById('khata-kpi').hidden = !canAccess('khata');
  document.getElementById('inventory-kpi').hidden = !canAccess('inventory');

  if (!canAccess('inventory')) {
    inventoryProducts = [];
    for (const id of ['inventory-audit-table', 'recon-table']) document.querySelector('#' + id + ' tbody')?.replaceChildren?.();
    document.getElementById('catalog-dialog').close?.();
  }
  if (!canAccess('khata')) {
    customersList = customersList.filter(customer => !customer.archived).map(({ id, name }) => ({ id, name }));
    document.querySelector('#customers-table tbody')?.replaceChildren?.();
    document.getElementById('settlements-list').textContent = '';
    document.getElementById('statement-content').textContent = '';
    for (const id of ['account-dialog', 'statement-dialog']) document.getElementById(id).close?.();
  }
  if (!canAccess('activity')) document.getElementById('activity-rows').textContent = '';
  if (!canAccess('daily')) {
    document.getElementById('daily-results').hidden = true;
    for (const id of ['daily-totals', 'daily-history', 'daily-matches', 'daily-entries']) {
      document.getElementById(id).textContent = '';
    }
  }
  if (!canAccess('orderManagement')) {
    refundOrders = {};
    document.getElementById('cancel-dialog').close?.();
    document.getElementById('return-dialog').close?.();
  }
  if (!canAccess(sectionGrants[currentSection])) showTab('new');
}

let refreshingPermissions = false;
function refreshSessionPermissions() {
  if (session?.role !== 'manager' || refreshingPermissions) return;
  const active = session;
  refreshingPermissions = true;
  get('/api/session', (account, status) => {
    refreshingPermissions = false;
    if (session !== active || status !== 200) return;
    if (account.permissions.join(',') === active.permissions.join(',')) return;
    session = account;
    applyAccess();
    loadProducts();
    loadCustomersDropdown();
    loadDashboardSummary();
    if (currentSection === 'orders') loadOrders();
  });
}

function showTab(which, moveFocus = true) {
  if (!Object.hasOwn(sectionGrants, which) || !canAccess(sectionGrants[which])) return;
  currentSection = which;
  const heading = document.getElementById('screen-title');
  heading.textContent = sectionTitles[which];
  document.getElementById('kpi-strip').hidden = which !== 'new' || !canAccess('dashboard');
  var tabs = Object.keys(sectionTitles);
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
  if (which === 'staff') { loadStaff(); loadRolePermissions(); }
  if (which === 'daily') loadDaily();
  if (which === 'new') loadProducts();
  if (which === 'khata') loadCustomersDropdown();
  if (which === 'audit') {
    loadGstReconciliation();
    loadProducts();
  }
  if (moveFocus) heading.focus();
}

// Event bindings
document.getElementById('tab-new').onclick = function () { showTab('new'); return false; };
document.getElementById('tab-orders').onclick = function () { showTab('orders'); return false; };
document.getElementById('tab-khata').onclick = function () { showTab('khata'); return false; };
document.getElementById('tab-audit').onclick = function () { showTab('audit'); return false; };
document.getElementById('recon-alert-btn').onclick = function () { showTab('audit'); };
document.getElementById('tab-staff').onclick = function () { showTab('staff'); return false; };
document.getElementById('staff-refresh').onclick = loadStaff;
document.getElementById('products-refresh').onclick = loadProducts;
document.getElementById('customers-refresh').onclick = loadCustomersDropdown;
document.getElementById('audit-refresh').onclick = () => { loadProducts(); loadGstReconciliation(); };
const checkoutBar = document.querySelector('.cart-shortcut');
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => {
    document.getElementById('view-new').style.setProperty('--checkout-bar-height', checkoutBar.offsetHeight + 'px');
  }).observe(checkoutBar);
  document.getElementById('view-new').addEventListener('focusin', event => {
    if (checkoutBar.contains(event.target)) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== event.target || getComputedStyle(checkoutBar).position !== 'sticky') return;
      const bar = checkoutBar.getBoundingClientRect();
      const focus = event.target.getBoundingClientRect();
      if (focus.bottom > bar.top && focus.top < bar.bottom) window.scrollBy(0, focus.top - bar.bottom - 8);
    });
  });
}

document.querySelector('.cart-shortcut a').onclick = event => {
  event.preventDefault();
  document.getElementById('checkout-title').focus();
};

let staffDirectoryRequest = 0;
function loadStaff() {
  if (!canAccess('admin')) return;
  const version = ++staffDirectoryRequest;
  const account = session;
  const button = document.getElementById('staff-refresh');
  const body = document.querySelector('#staff-table tbody');
  button.setAttribute('aria-busy', 'true');
  showState('staff-state', 'Loading staff accounts…');
  get('/api/staff', (data, status) => {
    if (version !== staffDirectoryRequest) return;
    button.removeAttribute('aria-busy');
    if (session !== account) return;
    if (status !== 200 || !Array.isArray(data?.accounts)) {
      showState('staff-state', 'Could not load staff accounts. Use Refresh to try again.', 'error');
      return;
    }
    showState('staff-state', data.accounts.length ? '' : 'No staff accounts.');
    body.replaceChildren();
    for (const user of data.accounts) {
      const row = body.insertRow();
      row.insertCell().textContent = user.name;
      row.insertCell().textContent = user.role;
    }
  });
}

document.getElementById('pos-search').onkeydown = event => {
  if (event.key === 'Enter') event.preventDefault();
};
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

function updateSettlementAccount() {
  const choice = document.getElementById('settle-customer');
  const account = customersList.find(item => item.id === Number(choice.value));
  document.getElementById('settle-account-info').textContent = account ? 'Balance due ' + fmtMoney(account.balance) : '';
}

function syncCheckoutAccount() {
  var val = document.getElementById('customer-select').value;
  const account = customersList.find(item => item.id === Number(val));
  const khata = document.getElementById('payment-mode').value === 'khata';
  document.getElementById('customer-select').required = khata;
  document.getElementById('checkout-account-info').textContent = account
    ? canAccess('khata') && account.type ? account.type + ' · Balance ' + fmtMoney(account.balance) : ''
    : khata ? 'An account is required for a khata sale.' : '';
  var walkinGroup = document.getElementById('walkin-name-group');
  if (val) {
    walkinGroup.style.display = 'none';
  } else {
    walkinGroup.style.display = '';
  }
}

const checkoutPanels = {
  products: ['products-form', 'products-title'],
  customer: ['customer-form', 'customer-title'],
  payment: ['payment-step', 'payment-title']
};
const checkoutFeedback = {
  'customer-select': 'checkout-account-error', customer: 'customer-error',
  'customer-email': 'customer-email-error', 'customer-phone': 'customer-phone-error',
  'payment-mode': 'checkout-mode-error', coupon: 'coupon-feedback'
};

function checkoutFieldFeedback(id, message = '') {
  const field = document.getElementById(id);
  if (message) field.setAttribute('aria-invalid', 'true');
  else field.removeAttribute('aria-invalid');
  const hint = document.getElementById(checkoutFeedback[id]);
  hint.textContent = message;
  hint.className = message ? 'field-hint err' : 'field-hint';
}

function showCheckoutStep(step, focus = true) {
  checkoutStep = step;
  document.getElementById('cart-continue').hidden = step !== 'products';
  for (const [name, [panel]] of Object.entries(checkoutPanels)) {
    document.getElementById(panel).hidden = name !== step;
    const indicator = document.getElementById('flow-' + name);
    if (name === step) indicator.setAttribute('aria-current', 'step');
    else indicator.removeAttribute('aria-current');
  }
  const account = customersList.find(item => item.id === Number(document.getElementById('customer-select').value));
  document.getElementById('payment-customer').textContent =
    account?.name || document.getElementById('customer').value.trim() || 'Walk-in customer';
  if (step === 'payment') renderCheckoutControls();
  if (focus) document.getElementById(checkoutPanels[step][1]).focus();
}

document.getElementById('products-form').onsubmit = event => {
  event.preventDefault();
  if (!getSelectedCartItems().length) {
    showState('products-step-error', 'Add at least one product to continue.', 'error');
    document.getElementById('products-step-error').focus();
    return;
  }
  showState('products-step-error', '');
  showCheckoutStep('customer');
};

function validateCustomerStep() {
  const name = document.getElementById('customer');
  const email = document.getElementById('customer-email');
  const phone = document.getElementById('customer-phone');
  const number = phone.value.trim();
  const digits = number.replace(/\D/g, '');
  const checks = [
    [name, !document.getElementById('customer-select').value && name.value.trim().length > 120,
      'Enter a customer name up to 120 characters.'],
    [email, email.value && (email.validity.typeMismatch || email.value.length > 254), 'Enter a valid email address.'],
    [phone, number && (number.length > 28 || !/^\+?[0-9 ()-]+$/.test(number) || digits.length < 7 || digits.length > 15),
      'Enter a phone number with 7 to 15 digits.']
  ];
  for (const [field, invalid, message] of checks) checkoutFieldFeedback(field.id, invalid ? message : '');
  const failed = checks.find(([, invalid]) => invalid);
  if (failed) failed[0].focus();
  return !failed;
}

document.getElementById('customer-form').onsubmit = event => {
  event.preventDefault();
  if (validateCustomerStep()) showCheckoutStep('payment');
};

document.getElementById('customer-back').onclick = () => showCheckoutStep('products');
document.getElementById('payment-back').onclick = () => {
  if (!pendingCheckout) showCheckoutStep('customer');
};
document.getElementById('customer-select').onchange = () => {
  syncCheckoutAccount();
  checkoutFieldFeedback('customer-select');
};
for (const id of ['customer', 'customer-email', 'customer-phone']) {
  document.getElementById(id).oninput = () => checkoutFieldFeedback(id);
}

function resetSale() {
  cartQuantities = {};
  for (const id of ['coupon', 'customer', 'customer-select', 'customer-email', 'customer-phone']) {
    document.getElementById(id).value = '';
    checkoutFieldFeedback(id);
  }
  document.getElementById('payment-mode').value = 'cash';
  document.getElementById('order-status').value = 'completed';
  document.getElementById('msg').className = 'checkout-message';
  document.getElementById('msg').innerHTML = '';
  checkoutFieldFeedback('payment-mode');
  showState('products-step-error', '');
  showState('cart-warning', '');
  savedSale = null;
  syncCheckoutAccount();
  renderCheckoutControls();
  updateCartPreview();
  showCheckoutStep('products');
}

document.getElementById('clear-cart').onclick = () => {
  if (!pendingCheckout) resetSale();
};
document.getElementById('next-sale').onclick = resetSale;
document.getElementById('sale-payment-status').onclick = () => {
  if (savedSale?.paymentMode === 'upi') openUpi(savedSale.id, savedSale.total);
};

function renderCheckoutControls() {
  const locked = Boolean(pendingCheckout);
  document.querySelectorAll('.remove-item').forEach(button => { button.disabled = locked; });
  for (const id of ['clear-cart', 'customer-select', 'customer', 'customer-email', 'customer-phone',
    'payment-mode', 'order-status', 'coupon', 'payment-back']) {
    document.getElementById(id).disabled = locked;
  }
  document.querySelectorAll('.promo-chip').forEach(button => { button.disabled = locked; });
  const button = document.getElementById('place');
  const mode = document.getElementById('payment-mode').value;
  const pending = document.getElementById('order-status').value === 'pending';
  document.getElementById('order-status').disabled = locked || mode === 'upi';
  button.setAttribute('aria-disabled', String(checkoutInFlight));
  button.textContent = checkoutInFlight ? 'Saving order…' :
    locked ? 'Retry Checkout' : mode === 'upi' ? 'Show UPI QR' :
    pending ? 'Reserve Stock' : mode === 'khata' ? 'Record khata sale' : 'Record cash payment';
  document.getElementById('payment-instruction').textContent = mode === 'upi'
    ? 'Scan the QR code and wait for payment confirmation.'
    : pending ? 'Payment is due when the reservation is completed.'
      : mode === 'khata' ? 'The total will be charged to the selected customer account.'
        : 'Collect the total in cash before recording payment.';
  document.getElementById('checkout-form').hidden = Boolean(savedSale);
  document.getElementById('sale-result').hidden = !savedSale;
  document.getElementById('pos-cart').hidden = Boolean(savedSale);
  document.querySelector('.cart-shortcut').hidden = Boolean(savedSale);
  document.getElementById('view-new').classList.toggle('sale-finished', Boolean(savedSale));
  renderCatalogTable();
}

document.getElementById('payment-mode').onchange = () => {
  checkoutFieldFeedback('payment-mode');
  checkoutFieldFeedback('customer-select');
  syncCheckoutAccount();
  renderCheckoutControls();
};
document.getElementById('order-status').onchange = renderCheckoutControls;

function updateSavedUpi(order, statusText) {
  if (savedSale?.id !== order.id) return;
  savedSale.status = order.status;
  const confirmed = order.status === 'completed' && !order.upiReviews?.length;
  document.getElementById('sale-payment-status').hidden = confirmed || order.status === 'cancelled';
  document.getElementById('sale-result-summary').textContent = '#' + order.id + ' · ' + fmtMoney(order.total) +
    (confirmed ? ' · Paid by UPI' : '');
  const msg = document.getElementById('msg');
  if (confirmed) showSaleInvoice(order);
  else if (statusText && msg.textContent !== statusText) {
    msg.className = 'checkout-message state';
    msg.textContent = statusText;
  }
}

function showSaleInvoice(order) {
  const msg = document.getElementById('msg');
  msg.className = 'ok checkout-message';
  msg.innerHTML = 'Order #' + Number(order.id) + ' completed. ' +
    '<a href="/orders/' + Number(order.id) + '/invoice" target="_blank">Open GST invoice &nearr;</a>';
}

document.getElementById('checkout-form').onsubmit = function (event) {
  event.preventDefault();
  if (checkoutInFlight || savedSale || checkoutStep !== 'payment') return;
  const msg = document.getElementById('msg');
  if (!pendingCheckout) {
    const items = getSelectedCartItems().map(item => ({ id: item.id, qty: item.qty }));
    if (!items.length) {
      showCheckoutStep('products');
      showState('products-step-error', 'Add at least one product to continue.', 'error');
      document.getElementById('products-step-error').focus();
      return;
    }

    const selectedCustId = document.getElementById('customer-select').value;
    const paymentMode = document.getElementById('payment-mode').value;
    if (paymentMode === 'khata' && !selectedCustId) {
      checkoutFieldFeedback('customer-select', 'Choose a customer account for a khata sale.');
      showCheckoutStep('customer', false);
      document.getElementById('customer-select').focus();
      return;
    }
    if (!cartPreviewReady) {
      msg.className = 'err checkout-message';
      msg.textContent = 'Check the cart summary and wait for a valid total before recording payment.';
      msg.focus();
      return;
    }
    checkoutFieldFeedback('customer-select');
    checkoutFieldFeedback('payment-mode');
    pendingCheckout = {
      key: requestKey(),
      payload: {
        items,
        customerId: selectedCustId ? Number(selectedCustId) : null,
        customer: document.getElementById('customer').value,
        customerEmail: document.getElementById('customer-email').value.trim(),
        customerPhone: document.getElementById('customer-phone').value.trim(),
        paymentMode,
        status: document.getElementById('order-status').value,
        coupon: document.getElementById('coupon').value
      }
    };
  }

  checkoutInFlight = true;
  msg.className = 'state checkout-message';
  msg.textContent = 'Saving order…';
  const submitter = event.submitter || document.getElementById('place');
  if (document.getElementById('checkout-form').contains(document.activeElement)) submitter.focus();
  renderCheckoutControls();
  post('/api/orders', pendingCheckout.payload, function (status, res) {
    checkoutInFlight = false;
    let invalidField;
    if (status === 201 && res && Number.isSafeInteger(res.id) && Number.isFinite(res.total)) {
      pendingCheckout = null;
      savedSale = res;
      cartQuantities = {};
      document.getElementById('sale-result-summary').textContent = '#' + res.id + ' · ' + fmtMoney(res.total);
      document.getElementById('sale-payment-status').hidden = !res.upi;
      msg.className = 'state checkout-message';
      if (res.upi) {
        msg.textContent = 'Waiting for verified UPI payment.';
      } else if (res.status === 'pending') {
        msg.textContent = 'Order #' + res.id + ' reserved until ' + orderTime(res.expiresAt) +
          '. Complete or cancel it in Order History.';
      } else showSaleInvoice(res);
      loadProducts();
      updateCartPreview();
      loadDashboardSummary();
      loadCustomersDropdown();
    } else if ((status === 400 || status === 409) && res?.error) {
      pendingCheckout = null;
      msg.className = 'err checkout-message';
      invalidField = { customerId: 'customer-select', customer: 'customer',
        customerEmail: 'customer-email', customerPhone: 'customer-phone',
        paymentMode: 'payment-mode', coupon: 'coupon' }[res.field];
      if (invalidField) checkoutFieldFeedback(invalidField, res.error);
      msg.textContent = res.error;
      if (status === 409 && !invalidField) loadProducts();
    } else {
      msg.className = 'err checkout-message';
      msg.textContent = 'Could not confirm whether the order was saved. Use Retry Checkout to check the same order.';
    }
    renderCheckoutControls();
    if (savedSale && document.getElementById('view-new').style.display !== 'none') {
      if (savedSale.upi) openUpi(savedSale.id, savedSale.total, document.getElementById('sale-payment-status'));
      else msg.focus();
    } else if (invalidField && document.activeElement === submitter) {
      if (invalidField.startsWith('customer')) showCheckoutStep('customer', false);
      document.getElementById(invalidField).focus();
    } else if (document.activeElement === document.body && msg.getClientRects().length) msg.focus();
  }, pendingCheckout.key);
};

document.getElementById('orders-filters').onsubmit = function (event) {
  event.preventDefault();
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
  document.getElementById('staff-create-dialog').close?.();
  document.getElementById('cancel-dialog').close?.();
  document.getElementById('return-dialog').close?.();
  document.getElementById('upi-dialog').close?.();
  for (const id of ['catalog-dialog', 'account-dialog', 'statement-dialog']) document.getElementById(id).close?.();
  session = null;
  document.body.className = 'locked';
  document.querySelector('#staff-table tbody').replaceChildren();
  showState('staff-created', '');
  document.getElementById('signin-error').textContent = 'Session ended. Sign in again.';
  document.getElementById('staff-name').focus();
}

function startSession(account) {
  if (!account || !account.name) return;
  if (previousName && previousName !== account.name) return window.location.reload();
  previousName = account.name;
  session = account;
  const upiOption = document.getElementById('upi-payment-option');
  upiOption.disabled = !account.sandbox;
  upiOption.textContent = account.sandbox ? 'UPI QR' : 'UPI QR (unavailable)';
  document.body.className = '';
  applyAccess();
  document.getElementById('screen-title').focus({ preventScroll: true });
  if (typeof resumeUpi === 'function') resumeUpi();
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
  const username = document.getElementById('staff-name');
  const error = document.getElementById('signin-error');
  for (const field of [username, password]) field.removeAttribute('aria-invalid');
  error.textContent = '';
  post('/api/login', { name: username.value.trim(), password: password.value },
    function (status, data) {
      password.value = '';
      if (status === 200) {
        notifyOtherTabs();
        return startSession(data);
      }
      error.textContent = data?.error || 'Could not sign in.';
      if (status === 401) {
        for (const field of [username, password]) field.setAttribute('aria-invalid', 'true');
        password.focus();
      }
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
  window.addEventListener('focus', refreshSessionPermissions);
  window.addEventListener('storage', function (event) {
    if (event.key === 'shopledger-session' && session) lockSession();
  });
}
function notifyOtherTabs() {
  try { window.localStorage.setItem('shopledger-session', String(Date.now())); } catch (e) {}
}
get('/api/session', startSession);
