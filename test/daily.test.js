const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('daily totals, closing history and two-sided UPI statement matching', async t => {
  const fixture = fs.mkdtempSync(path.join(__dirname, 'daily-'));
  let store, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (store) await store.close();
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  for (const file of ['config.js', 'server.js', 'lib', 'routes']) {
    fs.cpSync(path.join(__dirname, '..', file), path.join(fixture, file), { recursive: true });
  }
  fs.mkdirSync(path.join(fixture, 'data'));
  const date = '2025-01-01';
  const before = '2024-12-31T18:29:59.999Z';
  const start = '2024-12-31T18:30:00.000Z';
  const end = '2025-01-01T18:29:59.999Z';
  const after = '2025-01-01T18:30:00.000Z';
  const sale = (id, paymentMode, total, completedAt, extra = {}) =>
    ({ id, paymentMode, total, completedAt, items: [], status: 'completed', ...extra });
  const returned = (amount, status, reference, updatedAt) =>
    ({ id: 1, at: start, refund: { amount, status, reference, updatedAt, requestedAt: start } });
  const orders = [
    sale(1, 'cash', 200, before, { returns: [returned(30, 'refunded', '', start)] }),
    sale(2, 'cash', 120.15, start, { createdAt: before }),
    sale(3, 'cash', 1000, after),
    sale(4, 'upi', 50, end, { paymentReference: 'pay_A', upi: [{ status: 'paid', rrn: '00111' }],
      returns: [returned(20, 'refunded', 'rfnd_1', end)] }),
    sale(5, 'khata', 600, start),
    sale(6, 'upi', 75, before, { status: 'cancelled', cancelledAt: start,
      refund: { requestedAt: start, status: 'processing', amount: 75 } }),
    { id: 7, paymentMode: 'upi', total: 65, createdAt: start, status: 'pending', items: [] },
    sale(8, 'cash', 12, start, { status: 'cancelled', cancelledAt: end }),
    sale(9, 'upi', 100, before, { returns: [returned(40, 'refunded', 'rfnd_2', after)] }),
    sale(10, 'upi', 25, start, { paymentReference: 'pay_missing' }),
    sale(11, 'khata', 60, before, { returns: [returned(15, 'refunded', '', start)] })
  ];
  const settlements = [
    { id: 1, mode: 'cash', amount: 45.35, date, recordedAt: after },
    { id: 2, mode: 'upi', amount: 80, date, reference: 'receipt_1' },
    { id: 3, mode: 'upi', amount: 80, date, reference: 'receipt_1' },
    { id: 4, mode: 'neft', amount: 100, date: '01/01/2025' }
  ];
  fs.writeFileSync(path.join(fixture, 'data/db.json'), JSON.stringify({ orders, settlements }));
  const settings = require(path.join(fixture, 'config')).database;
  settings.client = 'sqlite';
  settings.storage = path.join(fixture, 'data/test.sqlite');
  store = require(path.join(fixture, 'lib/store'));
  const password = require('node:crypto').randomUUID().slice(0, 12);
  await require(path.join(fixture, 'lib/staff')).setAccount('Till', 'manager', password);
  server = require(path.join(fixture, 'server')).listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const headers = { 'Content-Type': 'application/json' };
  const post = (route, body) => fetch(url + route, { method: 'POST', body: JSON.stringify(body), headers });
  const base = 'reports/daily';
  const get = query => fetch(url + base + '?' + query, { headers });
  assert.equal((await get('')).status, 401);
  headers.cookie = (await post('login', { name: 'Till', password })).headers.get('set-cookie').split(';')[0];
  assert.equal((await get('from=2025-02-29')).status, 400);
  assert.equal((await get('from=2025-01-01&to=2024-12-31')).status, 400);
  const report = async () => (await get('from=' + date)).json();
  const data = await report();
  assert.equal(data.timezone, 'Asia/Kolkata');
  assert.deepEqual(data.totals.cash, { sales: 13215, receipts: 4535, refunds: 4200, pendingPayments: 0, pendingRefunds: 0 });
  assert.equal(data.expectedPaise, 13550);
  assert.deepEqual(data.totals.upi, { sales: 7500, receipts: 16000, refunds: 2000, pendingPayments: 6500, pendingRefunds: 7500 });
  assert.equal(data.totals.khata.sales, 60000);
  assert.equal(data.totals.khata.refunds, 1500);
  assert.equal(data.totals.neft.receipts, 10000);
  const range = await (await get('from=2024-12-31&to=2025-01-02')).json();
  assert.equal(range.totals.cash.sales, 133215);
  assert.equal(range.totals.upi.refunds, 6000);

  const close = body => post(base + '/close', { date, expectedPaise: 13550, countedPaise: 13500, ...body });
  headers['Idempotency-Key'] = 'first';
  assert.equal((await close({ countedPaise: -1 })).status, 400);
  assert.equal((await close({ expectedPaise: 123 })).status, 409);
  const first = await (await close()).json();
  assert.equal(first.differencePaise, -50);
  assert.equal(first.actor, 'Till');
  assert.deepEqual(await (await close()).json(), first);
  assert.equal((await close({ countedPaise: 13600 })).status, 409);
  headers['Idempotency-Key'] = 'second';
  assert.equal((await close({ countedPaise: 13600 })).status, 200);
  assert.deepEqual((await report()).closings.map(c => c.differencePaise), [-50, 50]);

  const match = records => post(base + '/match', { from: date, to: date, records });
  const payment = (reference, amountPaise) => ({ date, kind: 'payment', reference, amountPaise });
  assert.equal((await match([payment('bad', 0)])).status, 400);
  const result = await (await match([payment('00111', 5000), payment('receipt_1', 8000),
    payment('provider_only', 900), { ...payment('rfnd_1', 1900), kind: 'refund' }])).json();
  assert.equal(result.exceptions, 5);
  const issues = source => result.rows.find(r => r.entry?.source === source).issues;
  assert.deepEqual(issues('#4'), []);
  assert.deepEqual(issues('#4/R1'), ['Amount mismatch']);
  assert.deepEqual(issues('#10'), ['Missing from provider']);
  assert.deepEqual(issues('Receipt #2'), ['Duplicate ledger reference']);
  assert.deepEqual(issues(undefined), ['Missing from ledger']);
  const duplicate = await (await match([payment('pay_A', 5000), payment('pay_A', 5000)])).json();
  assert.deepEqual(duplicate.rows.find(r => r.entry?.source === '#4').issues, ['Duplicate provider entries']);
  assert.deepEqual((await store.read()).orders, orders);
});

test('daily tab previews cash difference and imports a statement without losing leading zeros', async () => {
  const elements = {};
  const calls = [];
  function createElement() {
    return {
      value: '', children: [], querySelector() { return this.button ||= {}; },
      createTHead: createElement, createTBody: createElement, insertRow: createElement,
      insertCell: createElement, append() {}, replaceChildren(...children) { this.children = children; }
    };
  }
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  for (const [, id] of html.matchAll(/id="([^"]+)"/g)) elements[id] = createElement();
  const context = {
    canAccess: grant => grant === 'daily',
    document: { getElementById: id => elements[id], createElement },
    showState: (id, text) => { elements[id].textContent = text; },
    fmtMoney: v => v.toFixed(2), requestKey: () => 'count_1',
    get: (url, cb) => calls.push({ url, cb }),
    post: (url, body, cb, key) => calls.push({ url, body, cb, key })
  };
  const vm = require('node:vm');
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/daily.js'), 'utf8') +
    '\nloadDaily();', context);
  const date = '2025-01-01';
  calls.shift().cb({ from: date, to: date, totals: {}, expectedPaise: 12345, entries: [], closings: [] }, 200);
  const count = elements['daily-count'];
  count.value = '123';
  count.valueAsNumber = 123;
  count.oninput();
  assert.match(elements['daily-difference'].textContent, /-0.45/);
  const event = { preventDefault() {} };
  elements['daily-close'].onsubmit(event);
  const close = calls.shift();
  assert.equal(close.body.countedPaise, 12300);
  assert.equal(close.key, 'count_1');
  elements['daily-file'].files = [{ text: async () => 'date,kind,reference,amount\n2025-01-01,payment,"0001",10.01' }];
  await elements['daily-match'].onsubmit(event);
  const match = calls.shift();
  assert.equal(match.body.records[0].amountPaise, 1001);
  assert.equal(match.body.records[0].reference, '0001');
  match.cb(200, { exceptions: 1, rows: [{ issues: ['Missing from ledger'], matches: match.body.records }] });
  assert.match(elements['daily-summary'].textContent, /1 to review/);
  elements['daily-from'].onchange();
  assert.equal(elements['daily-results'].hidden, true);
});
