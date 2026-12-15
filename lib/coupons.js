var config = require('../config');
var round2 = require('./tax').round2;

exports.normalizeCode = function (code) {
  if (!code) return '';
  return String(code).trim().toUpperCase();
};

exports.getCoupon = function (code) {
  var clean = exports.normalizeCode(code);
  if (!clean) return null;
  var c = Object.hasOwn(config.coupons, clean) ? config.coupons[clean] : null;
  if (!c || c.active === false) return null;
  return {
    code: clean,
    type: c.type,
    value: c.value,
    minOrder: c.minOrder || 0,
    maxDiscount: c.maxDiscount ?? null,
    description: c.description || ''
  };
};

exports.validate = function (code, subtotal) {
  if (code != null && typeof code !== 'string') return { valid: false, error: 'Coupon code must be text' };
  var clean = exports.normalizeCode(code);
  if (!clean) return { valid: true, code: '', discount: 0 };

  var c = Object.hasOwn(config.coupons, clean) ? config.coupons[clean] : null;
  if (!c) {
    return { valid: false, error: 'Invalid coupon code: ' + clean };
  }
  if (c.active === false) {
    return { valid: false, error: 'Coupon ' + clean + ' has expired' };
  }
  if (c.minOrder && subtotal < c.minOrder) {
    return {
      valid: false,
      error: 'Coupon ' + clean + ' requires a minimum order subtotal of ₹' + c.minOrder
    };
  }

  return {
    valid: true,
    code: clean,
    discount: eligibleDiscount(subtotal, c),
    coupon: c
  };
};

exports.calculateDiscount = function (subtotal, code) {
  var c = exports.getCoupon(code);
  if (!c || subtotal <= 0) return 0;
  if (c.minOrder && subtotal < c.minOrder) return 0;
  return eligibleDiscount(subtotal, c);
};

function eligibleDiscount(subtotal, c) {
  var disc = 0;
  if (c.type === 'percent') {
    disc = (subtotal * c.value) / 100;
  } else if (c.type === 'flat') {
    disc = c.value;
  }
  return round2(Math.min(disc, subtotal, c.maxDiscount ?? Infinity));
}

exports.listActive = function () {
  var result = [];
  var keys = Object.keys(config.coupons || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var c = config.coupons[k];
    if (c && c.active !== false) {
      result.push({
        code: k,
        type: c.type,
        value: c.value,
        minOrder: c.minOrder || 0,
        maxDiscount: c.maxDiscount ?? null,
        description: c.description || ''
      });
    }
  }
  return result;
};
