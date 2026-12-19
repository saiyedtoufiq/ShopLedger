var fs = require('fs');
var path = require('path');

var DB_FILE = path.join(__dirname, '..', 'data', 'db.json');

function ensureStructure(db) {
  if (!db.products) db.products = [];
  if (!db.orders) db.orders = [];
  if (!db.customers) db.customers = [];
  if (!db.settlements) db.settlements = [];
  if (!db.auditLog) db.auditLog = [];
  if (!db.checkoutRequests) db.checkoutRequests = Object.create(null);
  if (!db.nextOrderId) db.nextOrderId = 1001;
  if (!db.nextSettlementId) db.nextSettlementId = 501;
  return db;
}

exports.read = function () {
  var raw = fs.readFileSync(DB_FILE, 'utf8');
  var parsed = JSON.parse(raw);
  var db = ensureStructure(parsed);
  // Sweep before any request observes availability, including after restart.
  var expired = require('./orders').expireDue(db, Date.now());
  if (expired.length) {
    expired.forEach(function (order) {
      exports.appendAudit(db, 'ORDER_EXPIRED', 'Order #' + order.id);
    });
    exports.write(db);
  }
  return db;
};

exports.write = function (db) {
  ensureStructure(db);
  var tempFile = path.join(path.dirname(DB_FILE), 'db-' + process.pid + '.tmp.json');
  fs.writeFileSync(tempFile, JSON.stringify(db, null, 2));
  fs.renameSync(tempFile, DB_FILE);
};

exports.appendAudit = function (db, action, details) {
  if (!db.auditLog) db.auditLog = [];
  db.auditLog.unshift({
    ts: new Date().toISOString(),
    action: action,
    details: details || ''
  });
  if (db.auditLog.length > 100) {
    db.auditLog = db.auditLog.slice(0, 100);
  }
};
