var config = require('../config');
var pricing = require('./pricing');
var round2 = require('./tax').round2;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

exports.computeInvoiceFigures = function (order) {
  var items = order.items || [];
  var savedPricing = order.pricingVersion === 1;
  var totals = savedPricing ? sumSavedLines(items) : pricing.computeLegacyTotals(items, order.coupon);
  var lineRows = items.map(function (it, index) {
    var line = savedPricing ? it : totals.lines[index];
    return {
      name: it.name,
      description: it.description,
      sku: it.sku || '-',
      hsn: it.hsn || '-',
      qty: it.qty,
      price: Number(it.price),
      gstPercent: line.gstPercent,
      line: line.gross,
      lineTax: line.tax,
      discount: line.discount,
      taxable: line.taxable,
      net: line.net
    };
  });

  return {
    subtotal: totals.subtotal,
    discount: totals.discount,
    taxable: totals.taxable,
    tax: totals.tax,
    cgst: totals.cgst,
    sgst: totals.sgst,
    total: totals.total,
    rows: lineRows
  };
};

function sumSavedLines(items) {
  var fields = { subtotal: 'gross', discount: 'discount', taxable: 'taxable', tax: 'tax', cgst: 'cgst', sgst: 'sgst', total: 'net' };
  var totals = {};
  Object.keys(fields).forEach(function (field) {
    var lineField = fields[field];
    totals[field] = round2(items.reduce(function (sum, item) { return sum + item[lineField]; }, 0));
  });
  return totals;
}

exports.compareToLedger = function (order, figures) {
  return {
    subtotal: round2(figures.subtotal - Number(order.subtotal || 0)),
    discount: round2(figures.discount - Number(order.discount || 0)),
    tax: round2(figures.tax - Number(order.tax || 0)),
    total: round2(figures.total - Number(order.total || 0))
  };
};

exports.render = function (order) {
  var calc = exports.computeInvoiceFigures(order);
  var rowsHtml = '';

  calc.rows.forEach(function (r, idx) {
    rowsHtml += '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td><strong>' + esc(r.name) + '</strong>' +
      (r.description && r.description !== r.name ? '<div>' + esc(r.description) + '</div>' : '') +
      '<div class="meta">SKU: ' + esc(r.sku) + '</div></td>' +
      '<td>' + esc(r.hsn) + '</td>' +
      '<td class="r">' + esc(r.qty) + '</td>' +
      '<td class="r">₹' + (Number(r.price.toFixed(2)) === r.price ? r.price.toFixed(2) : r.price) + '</td>' +
      '<td class="r">₹' + r.line.toFixed(2) + '</td>' +
      '<td class="r">₹' + r.discount.toFixed(2) + '</td>' +
      '<td class="r">₹' + r.taxable.toFixed(2) + '</td>' +
      '<td class="r">' + esc(r.gstPercent) + '%</td>' +
      '<td class="r">₹' + r.lineTax.toFixed(2) + '</td>' +
      '<td class="r"><strong>₹' + r.net.toFixed(2) + '</strong></td>' +
      '</tr>';
  });

  var differences = exports.compareToLedger(order, calc);
  var labels = { subtotal: 'Subtotal', discount: 'Discount', tax: 'GST', total: 'Total' };
  var changes = Object.keys(labels).filter(function (field) {
    return differences[field] !== 0;
  }).map(function (field) {
    var diff = differences[field];
    return labels[field] + ' ' + (diff > 0 ? '+₹' : '-₹') + Math.abs(diff).toFixed(2);
  });
  var mismatchBanner = '';
  if (changes.length) {
    mismatchBanner = '<div class="warn-box">' +
      '<strong>Accountant Reconciliation Notice</strong><br>Order #' + esc(order.id) +
      ' &middot; Invoice amounts minus recorded ledger amounts &middot; ' + changes.join(', ') +
      '</div>';
  }

  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>Tax Invoice #' + esc(order.id) + ' - ' + esc(config.shop.name) + '</title>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<link rel="stylesheet" href="/css/print.css"></head><body class="invoice">' +
    '<main class="sheet">' +
    '<div class="hdr">' +
    '<div><h1 class="shop-title">' + esc(config.shop.name) + '</h1>' +
    '<div class="meta">' + esc(config.shop.address) + '<br>Phone: ' + esc(config.shop.phone) + '<br><strong>GSTIN: ' + esc(config.shop.gstin) + '</strong> &middot; State: ' + esc(config.shop.stateCode) + '</div></div>' +
    '<div class="invoice-id"><span class="badge">Tax Invoice</span>' +
    '<h2>INV-' + esc(order.id) + '</h2>' +
    '<div class="meta">Date: ' + esc(order.date) + '<br>Status: ' + esc((order.status || 'completed').toUpperCase()) + '</div></div>' +
    '</div>' +
    '<div class="info-grid">' +
    '<div><strong>Billed To:</strong><br>' + esc(order.customer || 'Walk-in Customer') + '</div>' +
    '<div><strong>Payment Mode:</strong><br>' + esc((order.paymentMode || 'cash').toUpperCase()) + '</div>' +
    '<div><strong>Promo Applied:</strong><br>' + (order.coupon ? esc(order.coupon) : 'None') + '</div>' +
    '</div>' +
    '<div class="document-table"><table class="invoice-lines" aria-label="Invoice items"><thead><tr><th scope="col">#</th><th scope="col">Item Description</th><th scope="col">HSN</th><th scope="col" class="r">Qty</th><th scope="col" class="r">Unit Price</th><th scope="col" class="r">Gross</th><th scope="col" class="r">Discount</th><th scope="col" class="r">Taxable</th><th scope="col" class="r">GST %</th><th scope="col" class="r">GST Amt</th><th scope="col" class="r">Line Total</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table></div>' +
    '<div class="totals-wrap"><table class="totals-table">' +
    '<caption>Totals for INV-' + esc(order.id) + '</caption>' +
    '<tr><td>Gross Subtotal</td><td class="r">₹' + calc.subtotal.toFixed(2) + '</td></tr>' +
    (calc.discount ? '<tr><td>Coupon Discount (' + esc(order.coupon) + ')</td><td class="r">-₹' + calc.discount.toFixed(2) + '</td></tr>' : '') +
    '<tr><td>Taxable Subtotal</td><td class="r">₹' + calc.taxable.toFixed(2) + '</td></tr>' +
    '<tr><td>CGST</td><td class="r">₹' + calc.cgst.toFixed(2) + '</td></tr>' +
    '<tr><td>SGST</td><td class="r">₹' + calc.sgst.toFixed(2) + '</td></tr>' +
    '<tr><td>Total GST</td><td class="r">₹' + calc.tax.toFixed(2) + '</td></tr>' +
    '<tr class="grand"><td>Invoice Total</td><td class="r">₹' + calc.total.toFixed(2) + '</td></tr>' +
    '</table></div>' +
    mismatchBanner +
    (order.returns || []).map(r => '<section class="document-return"><h3>Return #' + esc(order.id) + '/R' + esc(r.id) +
      ' · ₹' + (r.amountPaise / 100).toFixed(2) + ' · ' + esc(r.mode) + ' ' + esc(r.refund.status) +
      '</h3><p>' + esc(r.at + ' · ' + r.staff + ' · ' + r.reason) + '</p>' +
      r.lines.map(l => '<div>' + esc(order.items[l.line].name) + ' × ' + esc(l.qty) +
        (l.resellable ? ' restocked' : ' damaged') + ' · Discount ₹' + (l.discount / 100).toFixed(2) +
        ' · GST ₹' + (l.tax / 100).toFixed(2) + ' · ₹' + (l.amount / 100).toFixed(2) + '</div>').join('') +
      '<p>' + esc(r.refund.paymentReference) + '</p>' +
      r.refund.history.map(h => '<div>' + esc([h.at, h.actor, h.status, h.reference, h.reason].filter(Boolean).join(' · ')) +
        '</div>').join('') + '</section>').join('') +
    '<div class="actions">' +
    '<span>Computer generated tax invoice &middot; Subject to Pune Jurisdiction</span>' +
    '<button class="btn-print" onclick="window.print()">Print Invoice</button>' +
    '</div>' +
    '</main></body></html>';
};
