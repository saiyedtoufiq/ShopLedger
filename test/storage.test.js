const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

test('SQLite migration, restart, table upgrade and backup recovery preserve historical data', async t => {
  const root = fs.mkdtempSync(path.join(__dirname, 'storage-'));
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const stores = [];
  t.after(async () => {
    for (const store of stores) await store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const entry of ['lib', 'config.js']) {
    fs.cpSync(path.join(__dirname, '..', entry), path.join(root, entry), { recursive: true });
  }
  const settings = require(path.join(root, 'config.js')).database;
  settings.client = 'sqlite';
  settings.storage = path.join(data, 'test.sqlite');
  const connect = require(path.join(root, 'lib/database.js'));
  function open() {
    const filename = path.join(root, 'lib/store.js');
    delete require.cache[filename];
    const store = require(filename);
    stores.push(store);
    return store;
  }
  const order = { id: 32, date: '31/12/2021', status: 'cancelled', paymentMode: 'upi', total: 100,
    items: [{ productId: '1', price: 100, name: 'Sample', hsn: '1006', qty: 1 }],
    refund: { status: 'pending', amount: 100, paymentReference: 'payment-32' } };
  const db = {
    products: [{ id: 1, stock: 7, reserved: 2, name: 'Sample' }],
    orders: [order], customers: [{ id: 10, balance: 23.45 }],
    settlements: [{ id: 25, amount: 10, customerId: 10 }],
    auditLog: [{ action: 'SAMPLE' }], nextSettlementId: 55, nextOrderId: 98,
    checkoutRequests: { 'checkout:last': { order, fingerprint: 'test' } }, extraSetting: true
  };
  const users = [{ name: 'Test', role: 'admin', digest: crypto.randomBytes(64).toString('hex'),
    salt: crypto.randomBytes(16).toString('hex') }];
  fs.writeFileSync(path.join(data, 'db.json'), JSON.stringify(db));
  fs.writeFileSync(path.join(data, 'staff.json'), JSON.stringify(users));
  const first = open();
  assert.deepEqual(await first.read(), db);
  const invoice = require(path.join(root, 'lib/invoice.js'));
  const rendered = invoice.render(order);
  await first.close();
  const backup = path.join(data, 'backup.sqlite');
  fs.copyFileSync(settings.storage, backup);
  fs.writeFileSync(path.join(data, 'db.json'), '{}');
  const sql = connect(settings);
  const schema = sql.orm.getQueryInterface();
  try {
    await schema.renameTable('metadata', 'sl_state');
    await schema.renameTable('orders', 'sl_orders');
    await schema.renameTable('refunds', 'sl_refunds');
  } finally { await sql.orm.close(); }
  const restarted = open();
  assert.deepEqual(await restarted.read(), db);
  await restarted.transaction(snapshot => { snapshot.products[0].stock--; });
  assert.equal((await restarted.read()).products[0].stock, 6);
  await restarted.close();

  settings.storage = path.join(data, 'restored.sqlite');
  fs.copyFileSync(backup, settings.storage);
  const restored = open();
  assert.deepEqual(await restored.read(), db);
  assert.deepEqual(await (await restored.staff()).accounts(), users);
  assert.equal(invoice.render(await restored.order(32)), rendered);
  const check = connect(settings);
  try {
    const names = await check.orm.getQueryInterface().showAllTables();
    assert.deepEqual(names.sort(), ['audit_log', 'checkout_requests', 'customers', 'metadata', 'orders',
      'products', 'refunds', 'settlements', 'staff']);
    await assert.rejects(check.Refund.create({ orderId: 999, details: {} }), { name: 'SequelizeForeignKeyConstraintError' });
  } finally { await check.orm.close(); }
});
