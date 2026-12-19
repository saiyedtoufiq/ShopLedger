'use strict';
const { isDeepStrictEqual: equal } = require('node:util');
const { Op } = require('sequelize');
const BaseRepository = require('./base');

// Catalog, customer, settlement and order rows share the legacy numeric ID and
// display order. Preserve version-specific fields and explicit nulls losslessly.
class RecordRepository extends BaseRepository {
  constructor({ model, columns }) {
    super(model);
    this.columns = columns;
  }

  decode(row) {
    const record = { ...row.extra, id: row.id };
    for (const key of this.columns) if (row.get(key) != null) record[key] = row.get(key);
    return record;
  }

  async read(transaction) {
    return (await this.list(transaction, [['position', 'ASC']])).map(row => this.decode(row));
  }

  encode({ id, ...extra }, position) {
    const row = { id, position, extra };
    for (const key of this.columns) {
      row[key] = extra[key] ?? null;
      if (extra[key] != null) delete extra[key];
    }
    return row;
  }

  async save(before, records, transaction) {
    const old = new Map(before.map((item, i) => [item.id, { item, i }]));
    const added = [];
    const seen = new Set();
    for (const [position, item] of records.entries()) {
      if (!Number.isSafeInteger(item.id) || seen.has(item.id)) {
        throw Error('Invalid or duplicate ID in ' + this.model.name);
      }
      seen.add(item.id);
      const previous = old.get(item.id);
      if (!previous) added.push(this.encode(item, position));
      else if (previous.i !== position || !equal(previous.item, item)) {
        await this.update(item.id, this.encode(item, position), transaction);
      }
      old.delete(item.id);
    }
    if (old.size) await this.remove([...old.keys()], transaction);
    await this.insertMany(added, transaction);
  }
}

class RefundRepository extends BaseRepository {
  async save(orderId, prior, refund, transaction) {
    if (equal(prior, refund)) return;
    if (!refund) return this.remove(orderId, transaction);
    const fields = { reference: refund.reference || null, paymentReference: refund.paymentReference || null, details: refund };
    if (prior) return this.update(orderId, fields, transaction);
    await this.model.create({ orderId, ...fields }, { transaction });
  }
}

class OrderRepository extends RecordRepository {
  constructor(sql) {
    super(sql.collections.orders);
    this.refunds = new RefundRepository(sql.Refund);
  }

  async hasExpired(now, transaction) {
    const row = await this.model.findOne({ attributes: ['id'], transaction,
      where: { status: 'pending', expiresAt: { [Op.lte]: new Date(now).toISOString() } } });
    return Boolean(row);
  }

  async byId(id, transaction) {
    if (!Number.isSafeInteger(Number(id))) return null;
    const row = await this.find(Number(id), transaction);
    if (!row) return null;
    const order = this.decode(row);
    const refund = await this.refunds.find(order.id, transaction);
    if (refund) order.refund = refund.details;
    return order;
  }

  encode(record, position) {
    const row = super.encode(record, position);
    if (record.refund) delete row.extra.refund;
    return row;
  }

  async read(transaction) {
    const records = await super.read(transaction);
    const orders = new Map(records.map(order => [order.id, order]));
    for (const row of await this.refunds.list(transaction)) orders.get(row.orderId).refund = row.details;
    return records;
  }

  async save(before, records, transaction) {
    await super.save(before, records, transaction);
    const prior = new Map(before.map(o => [o.id, o.refund]));
    for (const order of records) {
      await this.refunds.save(order.id, prior.get(order.id), order.refund, transaction);
    }
  }
}

module.exports = { RecordRepository, OrderRepository };
