'use strict';
const { DatabaseSync, backup } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const settings = require('../config').database;

async function snapshot(storage) {
  settings.client = 'sqlite';
  settings.storage = storage;
  delete require.cache[require.resolve('../lib/store')];
  const store = require('../lib/store');
  try {
    // Avoid normal reads that expire pending orders.
    await store.ready();
    const sql = require('../lib/database')(settings);
    try {
      const repo = new (require('../lib/repositories'))(sql);
      return await sql.orm.transaction(async tx => {
        const db = await repo.snapshot(tx);
        const staff = await repo.staff.accounts(tx);
        const invoices = db.orders.map(order => require('../lib/invoice').render(order));
        return { db, staff, invoices };
      });
    } finally { await sql.orm.close(); }
  } finally { await store.close(); }
}

async function verify() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-recovery-'));
  const copy = path.join(dir, 'upgrade.sqlite');
  const restored = path.join(dir, 'restored.sqlite');
  try {
    const source = new DatabaseSync(path.resolve(process.argv[2] || settings.storage), { readOnly: true });
    try { await backup(source, copy); } finally { source.close(); }
    const db = new DatabaseSync(copy);
    // Compare raw pre-upgrade rows with migrated rows, including legacy names.
    function rows(connection) {
      const result = {};
      for (const [legacy, current] of require('../lib/migrations/rename-tables').names) {
        const table = connection.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?)").get(legacy, current);
        if (!table) throw Error('Expected table missing: ' + current);
        result[current] = connection.prepare('SELECT * FROM "' + table.name + '" ORDER BY 1').all();
      }
      return result;
    }
    let original;
    try { original = rows(db); } finally { db.close(); }
    const upgraded = await snapshot(copy);
    fs.copyFileSync(copy, restored);
    const recovered = await snapshot(restored);
    const check = new DatabaseSync(restored, { readOnly: true });
    try {
      if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
          check.prepare('PRAGMA foreign_key_check').get() ||
          !isDeepStrictEqual(original, rows(check)) || !isDeepStrictEqual(upgraded, recovered))
        throw Error('Recovery comparison failed');
    } finally { check.close(); }
    console.log('SQLite copy, migration, restore, all rows and historical invoices verified.');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
