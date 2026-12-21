var tax = require('./tax');
var coupons = require('./coupons');
var inventory = require('./inventory');

exports.positiveInteger = function (value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

exports.resolveItems = function (products, requestedItems) {
  if (!Array.isArray(requestedItems)) return { error: 'Items must be an array' };

  var items = [];
  for (var i = 0; i < requestedItems.length; i++) {
    var requested = requestedItems[i];
    var id = exports.positiveInteger(requested && requested.id);
    if (!id) return { error: 'Each item must have a valid product ID' };
    var product = inventory.find(products, id);
    if (!product || product.archived) return { error: 'Unknown product ID ' + id };
    var quantity = exports.positiveInteger(requested.qty);
    if (!quantity) return { error: 'Quantity for ' + product.name + ' must be a positive whole number' };

    var existing = items.find(line => line.id === product.id);
    if (existing) {
      existing.qty += quantity;
      if (!Number.isSafeInteger(existing.qty)) return { error: 'Invalid combined quantity' };
      continue;
    }
    items.push({
      id: product.id,
      sku: product.sku,
      name: product.name,
      description: product.description || product.name,
      hsn: product.hsn,
      gstRate: product.gstRate,
      price: product.price,
      qty: quantity
    });
  }
  return { items: items };
};

var round2 = tax.round2;

function legacySubtotal(items) {
  var s = 0;
  for (var i = 0; i < items.length; i++) {
    s += Number(items[i].price) * Number(items[i].qty);
  }
  return round2(s);
}

function toPaise(amount) {
  return Math.round(round2(amount) * 100);
}

// Give leftover paise to the largest fractional shares, breaking ties in cart order.
function apportionDiscount(grossAmounts, subtotal, discount) {
  if (!discount) return grossAmounts.map(function () { return 0; });

  var divisor = BigInt(subtotal);
  var budget = BigInt(discount);
  var unallocated = discount;
  var shares = grossAmounts.map(function (gross, index) {
    var numerator = BigInt(gross) * budget;
    var whole = Number(numerator / divisor);
    unallocated -= whole;
    return { index: index, whole: whole, remainder: numerator % divisor };
  });
  var ranked = shares.slice().sort(function (a, b) {
    if (a.remainder === b.remainder) return a.index - b.index;
    return a.remainder > b.remainder ? -1 : 1;
  });
  for (var i = 0; i < unallocated; i++) ranked[i].whole++;
  return shares.map(function (share) { return share.whole; });
}

exports.priceCart = function (items, code) {
  var grossAmounts = items.map(function (item) { return toPaise(item.price * item.qty); });
  var subtotal = grossAmounts.reduce(function (sum, amount) { return sum + amount; }, 0);
  var couponStatus = coupons.validate(code, subtotal / 100);
  var discount = toPaise(couponStatus.valid ? couponStatus.discount : 0);
  var lineDiscounts = apportionDiscount(grossAmounts, subtotal, discount);
  var totalTax = 0;
  var totalCgst = 0;

  var lines = items.map(function (item, index) {
    var gross = grossAmounts[index];
    var lineDiscount = lineDiscounts[index];
    var taxable = gross - lineDiscount;
    var rate = tax.getRateForItem(item);
    var gst = toPaise(taxable / 100 * rate);
    totalTax += gst;
    // Split running GST so odd paise balance across lines and the order.
    var cgst = Math.ceil(totalTax / 2) - totalCgst;
    totalCgst += cgst;

    return {
      id: item.id,
      sku: item.sku,
      name: item.name,
      description: item.description || item.name,
      hsn: item.hsn || '',
      price: Number(item.price),
      qty: item.qty,
      gstRate: rate,
      gstPercent: round2(rate * 100),
      gross: gross / 100,
      discount: lineDiscount / 100,
      taxable: taxable / 100,
      tax: gst / 100,
      cgst: cgst / 100,
      sgst: (gst - cgst) / 100,
      net: (taxable + gst) / 100
    };
  });

  return {
    couponStatus: couponStatus,
    totals: {
      subtotal: subtotal / 100,
      discount: discount / 100,
      taxable: (subtotal - discount) / 100,
      tax: totalTax / 100,
      cgst: totalCgst / 100,
      sgst: (totalTax - totalCgst) / 100,
      total: (subtotal - discount + totalTax) / 100,
      lines: lines
    }
  };
};

exports.computeTotals = function (items, code) {
  return exports.priceCart(items, code).totals;
};

// Orders without saved pricing retain the historical invoice calculation.
exports.computeLegacyTotals = function (items, code) {
  var sub = legacySubtotal(items);
  var disc = coupons.calculateDiscount(sub, code);
  var discountRatio = sub > 0 ? disc / sub : 0;

  var totalTax = 0;
  var lineBreakdowns = [];

  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var lineGross = round2(Number(it.price) * Number(it.qty));
    var lineDiscount = round2(lineGross * discountRatio);
    var lineTaxable = round2(lineGross - lineDiscount);
    var rate = tax.getRateForItem(it, true);
    var lineTax = round2(lineTaxable * rate);

    totalTax = round2(totalTax + lineTax);
    lineBreakdowns.push({
      id: it.id,
      name: it.name,
      hsn: it.hsn || '',
      gstPercent: Math.round(rate * 100),
      gross: lineGross,
      discount: lineDiscount,
      taxable: lineTaxable,
      tax: lineTax,
      net: round2(lineTaxable + lineTax)
    });
  }

  var taxable = round2(sub - disc);
  var split = tax.splitCgstSgst(totalTax);

  return {
    subtotal: round2(sub),
    discount: round2(disc),
    taxable: taxable,
    tax: round2(totalTax),
    cgst: split.cgst,
    sgst: split.sgst,
    total: round2(taxable + totalTax),
    lines: lineBreakdowns
  };
};
