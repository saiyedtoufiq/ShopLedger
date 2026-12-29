'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { isDeepStrictEqual: equal } = require('node:util');
const { Transaction } = require('sequelize');
const settings = require('../config').database;
const connect = require('./database');
const renameTables = require('./migrations/rename-tables');
const sql = connect(settings);
const dataDir = path.join(__dirname, '..', 'data');
const StateRepository = require('./repositories');
const repo = new StateRepository(sql);

function legacy() {
  const db = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
  const file = path.join(dataDir, 'staff.json');
  const users = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  for (const key of [...Object.keys(sql.collections), 'auditLog']) {
    db[key] ??= [];
    if (!Array.isArray(db[key])) throw Error('Invalid source collection: ' + key);
  }
  db.checkoutRequests ??= {};
  db.nextOrderId ??= db.orders.reduce((max, row) => Math.max(max, row.id + 1), 1001);
  db.nextSettlementId ??= db.settlements.reduce((max, row) => Math.max(max, row.id + 1), 501);
  return { db, users };
}

async function seed() {
  if (settings.client !== 'mysql' || !fs.existsSync(settings.storage)) return legacy();
  const source = connect({ client: 'sqlite', storage: settings.storage });
  const original = new StateRepository(source);
  try {
    await renameTables(source.orm);
    return await source.orm.transaction(async transaction => ({
      db: await original.snapshot(transaction),
      users: await original.staff.accounts(transaction)
    }));
  } finally { await source.orm.close(); }
}

const txOptions = settings.client === 'sqlite' ? { type: Transaction.TYPES.IMMEDIATE } : {};
async function initialize() {
  await renameTables(sql.orm);
  await sql.orm.sync();
  await sql.orm.transaction(txOptions, async transaction => {
    const state = await repo.find(1, transaction, true);
    if (state) {
      if (state.version !== repo.version) throw Error('Unsupported database version');
      return;
    }
    for (const model of Object.values(sql.orm.models)) {
      if (await model.count({ transaction })) throw Error('Refusing to import into a partially populated database');
    }
    const { db, users } = await seed();
    await repo.persist(null, db, transaction);
    await repo.staff.insertMany(users, transaction);
    assert.deepEqual(await repo.snapshot(transaction), db);
    const byName = (a, b) => a.name.localeCompare(b.name);
    const imported = await repo.staff.accounts(transaction);
    assert.deepEqual(imported.sort(byName), users.sort(byName));
  });
}

let ready;
exports.ready = () => ready ||= initialize();
let closing;
exports.close = () => closing ||= sql.orm.close();
exports.staff = async () => { await exports.ready(); return repo.staff; };
exports.managerPermissions = async () => {
  await exports.ready();
  return (await repo.find(1)).extra.managerPermissions;
};

// Serialize local writers. The state row lock (SQLite IMMEDIATE) also protects
// read-modify-write operations from another process using the same database.
let queue = Promise.resolve();
exports.transaction = function (work, tables) {
  const run = queue.then(async () => {
    await exports.ready();
    return sql.orm.transaction(txOptions, async transaction => {
      const now = Date.now();
      const db = await repo.snapshot(transaction, true, tables, now);
      const before = structuredClone(db);
      if (db.orders && db.products && db.auditLog) {
        for (const order of require('./orders').expireDue(db, now)) {
          exports.appendAudit(db, 'ORDER_EXPIRED', 'Reservation expired', 'System', 'Order #' + order.id);
        }
      }
      const result = await work(db, transaction);
      if (!equal(before, db)) await repo.persist(before, db, transaction);
      return result;
    });
  });
  queue = run.catch(() => {});
  return run;
};

exports.read = tables => exports.transaction(db => db, tables);
exports.order = id => exports.transaction(async (db, transaction) =>
  db.orders ? require('./orders').get(db, id) : repo.tables.orders.byId(id, transaction), []);

exports.appendAudit = function (db, action, details, actor = 'System', record = '', reason = '') {
  db.auditLog ??= [];
  db.auditLog.unshift({ ts: new Date().toISOString(), actor, action, record, reason, details });
};

if (require.main === module) {
  exports.read().then(db => console.log(settings.client + ' ready. Orders: ' + db.orders.length +
    ', products: ' + db.products.length + ', customers: ' + db.customers.length +
    ', settlements: ' + db.settlements.length))
    .catch(err => { console.error('Migration failed:', err.name, err.original?.code || 'Check configuration and source data'); process.exitCode = 1; })
    .finally(exports.close);
}
