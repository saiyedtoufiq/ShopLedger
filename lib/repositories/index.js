'use strict';
const { isDeepStrictEqual: equal } = require('node:util');
const BaseRepository = require('./base');
const { RecordRepository, OrderRepository } = require('./records');

class StaffRepository extends BaseRepository {
  async accounts(transaction) {
    return (await this.list(transaction)).map(row => row.get({ plain: true }));
  }

  directory() {
    return this.model.findAll({ attributes: ['name', 'role'], order: [['name', 'ASC']], raw: true });
  }

  save(account, firstOnly) {
    return this.model.sequelize.transaction(async transaction => {
      if (firstOnly && await this.model.count({ transaction })) throw Error('Staff accounts already exist');
      if (firstOnly) await this.model.create(account, { transaction });
      else await this.model.upsert(account, { transaction });
    });
  }
}

class AuditRepository extends BaseRepository {
  async read(transaction) {
    return (await this.list(transaction, [['position', 'ASC']])).map(row => row.entry);
  }

  async save(before, entries, transaction) {
    // Legacy rows start at zero. Lower positions sort newer events first.
    const count = entries.length - before.length;
    if (count < 0 || !equal(entries.slice(count), before)) throw Error('Activity history is immutable');
    const first = before.length ? await this.model.min('position', { transaction }) : count;
    await this.insertMany(entries.slice(0, count).map((entry, i) => ({
      position: first - count + i, entry
    })), transaction);
  }
}

class CheckoutRepository extends BaseRepository {
  async read(transaction) {
    return Object.fromEntries((await this.list(transaction)).map(row => [row.requestKey, row.result]));
  }

  async save(before, requests, transaction) {
    for (const key of Object.keys(before)) {
      if (!equal(before[key], requests[key])) throw Error('Saved checkout results are immutable');
    }
    const added = Object.entries(requests).filter(([key]) => !Object.hasOwn(before, key));
    await this.insertMany(added.map(([requestKey, result]) => ({ requestKey, result })), transaction);
  }
}

class StateRepository extends BaseRepository {
  constructor(sql) {
    super(sql.State);
    this.version = 1;
    this.tables = {
      products: new RecordRepository(sql.collections.products),
      customers: new RecordRepository(sql.collections.customers),
      orders: new OrderRepository(sql),
      settlements: new RecordRepository(sql.collections.settlements),
      auditLog: new AuditRepository(sql.Audit),
      checkoutRequests: new CheckoutRepository(sql.Checkout)
    };
    this.staff = new StaffRepository(sql.Staff);
  }

  metadata({ nextOrderId, nextSettlementId, ...extra }) {
    for (const name of Object.keys(this.tables)) delete extra[name];
    return { id: 1, version: this.version, nextOrderId, nextSettlementId, extra };
  }

  async snapshot(transaction, lock = false, tables, now) {
    const state = await this.find(1, transaction, lock);
    if (!state || state.version !== this.version) throw Error('Unsupported or missing schema version');
    const db = { ...state.extra, nextOrderId: state.nextOrderId, nextSettlementId: state.nextSettlementId };
    // Lock the state before the first consistent read on MySQL.
    if (!tables || await this.tables.orders.hasExpired(now, transaction)) tables = Object.keys(this.tables);
    for (const name of tables) db[name] = await this.tables[name].read(transaction);
    return db;
  }

  async persist(before, db, transaction) {
    if (!before) await this.model.create(this.metadata(db), { transaction });
    else if (!equal(this.metadata(before), this.metadata(db))) await this.update(1, this.metadata(db), transaction);
    for (const [name, repo] of Object.entries(this.tables)) {
      if (!equal(before?.[name], db[name])) {
        await repo.save(before?.[name] ?? (Array.isArray(db[name]) ? [] : {}), db[name], transaction);
      }
    }
  }
}

module.exports = StateRepository;
