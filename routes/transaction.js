'use strict';
const store = require('../lib/store');

// Send only after the transaction succeeds.
function respond(res, result) {
  if (result.csv !== undefined) return res.attachment(result.filename).type('text/csv').send(result.csv);
  if (result.html !== undefined) return res.send(result.html);
  return res.status(result.status || 200).json(result.body);
}

exports.route = (tables, handler) => (req, res, next) => {
  store.transaction(db => handler(req, db), tables).then(result => respond(res, result)).catch(next);
};

exports.orderRoute = render => (req, res, next) => {
  store.order(req.params.id).then(order => {
    if (!order) return res.status(404).json({ error: 'Order not found' });
    respond(res, render(order));
  }).catch(next);
};
