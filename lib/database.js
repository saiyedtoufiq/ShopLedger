'use strict';
const { Sequelize, DataTypes: T } = require('sequelize');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function connect(config) {
  const dialect = config.client;
  if (!['sqlite', 'mysql'].includes(dialect)) throw Error('DB_CLIENT must be sqlite or mysql');
  if (dialect === 'sqlite') fs.mkdirSync(path.dirname(config.storage), { recursive: true });
  const orm = new Sequelize({
    dialect, logging: false,
    ...(dialect === 'sqlite' ? { storage: config.storage } : config.mysql),
    define: { timestamps: false, freezeTableName: true, charset: 'utf8mb4', collate: 'utf8mb4_bin' }
  });

  function table(name, fields) {
    return orm.define(name, fields);
  }
  const id = () => ({ type: T.INTEGER, primaryKey: true });
  const required = type => ({ type, allowNull: false });
  const State = table('metadata', {
    id: id(), version: required(T.INTEGER), nextOrderId: required(T.INTEGER),
    nextSettlementId: required(T.INTEGER), extra: required(T.JSON)
  });
  const Staff = table('staff', {
    name: { type: T.STRING(48), primaryKey: true }, role: required(T.STRING(16)),
    salt: required(T.STRING(32)), digest: required(T.STRING(128))
  });
  // Keep historical fields that vary across invoice versions in each record's extra column.
  const collections = {};
  function collection(name, fields) {
    const model = table(name, { id: id(), position: required(T.INTEGER), ...fields, extra: required(T.JSON) });
    collections[name] = { model, columns: Object.keys(fields) };
    return model;
  }
  collection('products', { sku: T.STRING, name: T.TEXT, stock: T.INTEGER, reserved: T.INTEGER, price: T.DOUBLE });
  collection('customers', { name: T.TEXT, balance: T.DOUBLE, totalBilled: T.DOUBLE, totalSettled: T.DOUBLE });
  const Order = collection('orders', {
    date: T.STRING, customerId: T.INTEGER, status: T.STRING, paymentMode: T.STRING,
    total: T.DOUBLE, expiresAt: T.STRING, items: T.JSON, payment: T.JSON, paymentReference: { type: T.STRING(160), unique: true }
  });
  collection('settlements', { customerId: T.INTEGER, amount: T.DOUBLE, date: T.STRING, mode: T.STRING });
  const Refund = table('refunds', {
    orderId: { ...id(), references: { model: Order, key: 'id' }, onDelete: 'CASCADE' },
    reference: { type: T.STRING(160), unique: true }, paymentReference: { type: T.STRING(160), unique: true },
    details: required(T.JSON)
  });
  const Audit = table('audit_log', { position: id(), entry: required(T.JSON) });
  const Checkout = table('checkout_requests', { requestKey: { type: T.STRING(160), primaryKey: true }, result: required(T.JSON) });
  return { orm, State, Staff, collections, Audit, Checkout, Refund };
};
