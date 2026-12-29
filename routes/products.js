var express = require('express');
var transaction = require('./transaction');
var inventory = require('../lib/inventory');
var tax = require('../lib/tax');
var coupons = require('../lib/coupons');

const catalog = require('../lib/catalog');
const { can, requirePermission } = require('./session');
const manage = requirePermission('inventory');
const store = require('../lib/store');
const defaultLevel = require('../config').inventory.defaultReorderLevel;

var router = express.Router();

router.get('/products', requirePermission('sales'), transaction.route(['products'], function (req, db) {
  var category = req.query.category;
  var search = (req.query.search || '').toLowerCase().trim();

  const inventoryAccess = can(req, 'inventory');
  const archived = req.query.archived === 'all';
  if (archived && !inventoryAccess) return { status: 403, body: {
    error: 'Insufficient staff permissions', code: 'permission_denied'
  } };
  var list = db.products.filter(p => !p.archived || archived).map(function (p) {
    return {
      id: p.id,
      sku: p.sku || ('SKU-' + p.id),
      name: p.name,
      category: p.category || 'General',
      unit: p.unit || 'unit',
      hsn: p.hsn || '',
      gstPercent: tax.getSlabPercent(p),
      price: p.price,
      sellable: inventory.getSellableStock(p),
      ...(inventoryAccess ? {
        stock: p.stock,
        reserved: p.reserved || 0,
        archived: !!p.archived,
        lowStock: !p.archived && inventory.getSellableStock(p) <= (p.reorderLevel ?? defaultLevel),
        reorderLevel: p.reorderLevel ?? defaultLevel
      } : {})
    };
  });

  if (category && category !== 'all') {
    list = list.filter(function (p) {
      return p.category.toLowerCase() === category.toLowerCase();
    });
  }

  if (search) {
    list = list.filter(function (p) {
      return p.name.toLowerCase().indexOf(search) !== -1 ||
        p.sku.toLowerCase().indexOf(search) !== -1 ||
        p.category.toLowerCase().indexOf(search) !== -1 ||
        String(p.hsn).indexOf(search) !== -1;
    });
  }

  return { body: list };
}));

router.get('/products/:id/movements', manage, transaction.route(['products'], (req, db) => {
  const p = inventory.find(db.products, req.params.id);
  if (!p) return { status: 404, body: { error: 'Unknown product' } };
  return { body: { stock: p.stock, reserved: p.reserved || 0,
    sellable: inventory.getSellableStock(p), movements: p.movements || [] } };
}));

function change(action) {
  return transaction.route(['products', 'orders', 'auditLog'], (req, db) => {
    const p = inventory.find(db.products, req.params.id);
    const body = req.body || {};
    if (typeof body !== 'object' || Array.isArray(body))
      return { status: 400, body: { error: 'Invalid request' } };
    if (action !== 'create' && !p) return { status: 404, body: { error: 'Unknown product' } };
    if (p?.archived && action !== 'movement')
      return { status: 409, body: { error: 'Product is archived' } };
    let result;
    if (action === 'archive') {
      p.archived = true;
      result = { product: p };
    } else if (action === 'movement') {
      result = catalog.adjust(db, p, body, req.staff.name);
    } else {
      result = catalog.save(db, p, body, req.staff.name);
    }
    if (result.error) return { status: result.status || 400, body: { error: result.error } };
    const { movements, ...product } = result.product;
    const move = action === 'movement' ? movements.at(-1) : null;
    const details = move ? [move.type, move.qty, 'delta ' + move.delta, move.reference].join(' / ') : product.name;
    store.appendAudit(db, 'PRODUCT_' + action.toUpperCase(), details, req.staff.name,
      'Product #' + product.id + ' / ' + product.sku + (move?.orderId ? ' / Order #' + move.orderId : ''),
      move?.reason);
    return { status: action === 'create' ? 201 : 200,
      body: { ...product, sellable: inventory.getSellableStock(product) } };
  });
}

router.post('/products', manage, change('create'));
router.post('/products/:id/edit', manage, change('edit'));
router.post('/products/:id/archive', manage, change('archive'));
router.post('/products/:id/movements', manage, change('movement'));

router.get('/coupons', requirePermission('sales'), function (req, res) {
  res.json(coupons.listActive());
});

module.exports = router;
