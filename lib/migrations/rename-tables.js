'use strict';

// MySQL commits each rename independently. Leave the metadata marker until
// last so an interrupted upgrade can resume without re-importing JSON.
const names = [
  ['sl_products', 'products'], ['sl_customers', 'customers'],
  ['sl_orders', 'orders'], ['sl_settlements', 'settlements'],
  ['sl_refunds', 'refunds'], ['sl_staff', 'staff'],
  ['sl_audit', 'audit_log'], ['sl_checkout', 'checkout_requests'],
  ['sl_state', 'metadata']
];

module.exports = async function renameTables(orm) {
  const schema = orm.getQueryInterface();
  const existing = new Set(await schema.showAllTables());
  if (!existing.has('sl_state')) return;
  for (const [oldName, name] of names) {
    if (existing.has(oldName) && existing.has(name)) throw Error('Conflicting tables for ' + name);
  }
  async function migrate(transaction) {
    for (const [oldName, name] of names) {
      if (existing.has(oldName)) await schema.renameTable(oldName, name, { transaction });
    }
  }
  if (orm.getDialect() === 'sqlite') await orm.transaction(migrate);
  else await migrate();
};

module.exports.names = names;
