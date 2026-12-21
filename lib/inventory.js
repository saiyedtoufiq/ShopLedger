var config = require('../config');

function find(products, id) {
  for (var i = 0; i < products.length; i++) {
    if (products[i].id == id) return products[i];
  }
  return null;
}

exports.find = find;

// Vikram (2021-06): sellable stock excludes units held for wholesale quotes
function getSellableStock(product) {
  if (!product) return 0;
  var reserved = Number(product.reserved || 0);
  return Math.max(0, Number(product.stock || 0) - reserved);
}

exports.getSellableStock = getSellableStock;

// returns {ok: true} or {ok: false, msg: '...'}
exports.check = function (products, items) {
  var quantities = new Map();
  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id ?? items[i].productId);
    if (!p || p.archived) return { ok: false, msg: 'Unknown product ' + items[i].id };

    var sellable = getSellableStock(p);
    var requested = (quantities.get(p.id) || 0) + Number(items[i].qty);
    if (requested > sellable) {
      return {
        ok: false,
        msg: p.name + ' is out of stock (' + sellable + ' sellable available)'
      };
    }
    quantities.set(p.id, requested);
  }
  return { ok: true };
};


const dates = require('./dates');

exports.move = function (product, delta, held, details) {
  const stock = Number(product.stock || 0);
  const reserved = Number(product.reserved || 0);
  product.movements ??= [];
  if (!product.movements.length && (stock || reserved)) {
    product.movements.push({ type: 'opening', date: dates.today(), delta: stock, held: reserved,
      stock, reserved, reason: 'Existing balance' });
  }
  product.stock = stock + delta;
  product.reserved = reserved + held;
  product.movements.push({ date: dates.today(), ...details, recordedAt: new Date().toISOString(),
    delta, held, stock: product.stock, reserved: product.reserved });
};

function apply(products, items, physical, held, type, order) {
  for (const line of items) {
    const p = find(products, line.id ?? line.productId);
    if (!p) continue;
    exports.move(p, physical * line.qty, held * line.qty, {
      type, reference: order ? '#' + order.id : '', reason: order?.cancelReason || type
    });
  }
}

exports.reserve = (products, items, order) => apply(products, items, -1, 0, 'sale', order);
exports.adjustHeld = (products, items, direction, order, type) =>
  apply(products, items, 0, direction, type || 'reservation', order);
exports.release = (products, items, order) => apply(products, items, 1, 0, 'cancellation', order);

exports.summarize = function (products) {
  products = products.filter(p => !p.archived);
  var totalSkus = products.length;
  var outOfStockCount = 0;
  var lowStockCount = 0;
  var totalValuation = 0;

  for (var i = 0; i < products.length; i++) {
    var p = products[i];
    var sellable = getSellableStock(p);
    var reorder = p.reorderLevel ?? config.inventory.defaultReorderLevel;

    totalValuation += Number(p.stock || 0) * Number(p.price || 0);
    if (sellable === 0) {
      outOfStockCount++;
    } else if (sellable <= reorder) {
      lowStockCount++;
    }
  }

  return {
    totalSkus: totalSkus,
    outOfStockCount: outOfStockCount,
    lowStockCount: lowStockCount,
    totalValuation: Math.round(totalValuation * 100) / 100
  };
};
