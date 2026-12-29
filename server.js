var express = require('express');
var bodyParser = require('body-parser');
var path = require('path');

var config = require('./config');
var transaction = require('./routes/transaction');
var store = require('./lib/store');
var invoice = require('./lib/invoice');

var productRoutes = require('./routes/products');
var orderRoutes = require('./routes/orders');
var customerRoutes = require('./routes/customers');
var reportRoutes = require('./routes/reports');
var sessions = require('./routes/session');

var app = express();
app.disable('x-powered-by');
app.use(function (req, res, next) {
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.post('/api/upi/webhook', express.raw({ type: 'application/json' }), require('./routes/upi').webhook);
app.post('/api/reports/daily/match', bodyParser.json({ limit: '2mb' }));
app.use(bodyParser.json());
app.use(sessions.router);
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', productRoutes);
app.use('/api', orderRoutes);
app.use('/api', customerRoutes);
app.use('/api', reportRoutes);

// Added Nov 2021 (Neha): Printable HTML invoice view for the accountant
app.get('/orders/:id/invoice', sessions.requirePermission('orders'), transaction.orderRoute(order => ({ html: invoice.render(order) })));

// app.get('/api/orders/:id/pdf', function (req, res) { ... });  // never finished

app.use(function (err, req, res, next) {
  if (res.headersSent) return next(err);
  console.error('Request failed:', err.name, err.original?.code || '');
  res.status(err.status || 500).json({ error: 'Request failed. Check server logs and retry.' });
});

if (require.main === module) {
  store.ready().then(() => app.listen(config.port, function () {
    console.log('ShopLedger listening on http://localhost:' + config.port);
  })).catch(async err => {
    console.error('Database initialization failed:', err.name, err.original?.code || 'Check database settings and migration source');
    process.exitCode = 1;
    await store.close();
  });
}

module.exports = app;
