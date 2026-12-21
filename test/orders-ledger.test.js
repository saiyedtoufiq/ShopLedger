const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../lib/orders');
const dates = require('../lib/dates');
const ledger = require('../lib/ledger');

const orderDb = {
  orders: [
    { id: 1, date: '28/12/2021' },
    { id: 2, date: '30/01/2022' },
    { id: 3, date: '15/03/2022' }
  ]
};

function customerDb() {
  return {
    customers: [{
      id: 1,
      name: 'Meera',
      openingBalance: 0,
      totalBilled: 2432.01,
      totalSettled: 1200,
      balance: 1232.01
    }],
    nextSettlementId: 501,
    settlements: []
  };
}

test('CURRENT BEHAVIOUR: default order sorting follows calendar order', () => {
  assert.deepEqual(orders.list(orderDb).map(order => order.date), [
    '15/03/2022', '30/01/2022', '28/12/2021'
  ]);
});

test('CURRENT BEHAVIOUR: ISO date filter bounds are inclusive calendar dates', () => {
  assert.deepEqual(orders.list(orderDb, { from: '2022-01-30' }).map(order => order.id), [3, 2]);
  assert.deepEqual(orders.list(orderDb, { to: '2022-03-15' }).map(order => order.id), [3, 2, 1]);
  assert.deepEqual(
    orders.list(orderDb, { from: '2022-01-30', to: '2022-03-15' }).map(order => order.id),
    [3, 2]
  );
});

test('CURRENT BEHAVIOUR: normalizeDateKey returns year-first keys', () => {
  assert.equal(dates.normalizeDateKey(' 2022-03-05 '), '2022-03-05');
  assert.equal(dates.normalizeDateKey(' 05/03/2022 '), '2022-03-05');
  assert.equal(dates.normalizeDateKey(''), '');
});

test('CURRENT BEHAVIOUR: a numeric settlement of 500 reduces the balance to 732.01', () => {
  const db = customerDb();
  const result = ledger.recordSettlement(db, 1, 500);

  assert.equal(result.ok, true);
  assert.equal(result.customer.totalSettled, 1700);
  assert.equal(result.customer.balance, 732.01);
  assert.equal(result.settlement.amount, 500);
  assert.equal(result.settlement.id, 501);
  assert.deepEqual(db.settlements, [result.settlement]);
  assert.equal(db.nextSettlementId, 502);
});

test('CURRENT BEHAVIOUR: a string settlement of 500 is added numerically', () => {
  const db = customerDb();
  const result = ledger.recordSettlement(db, 1, '500');

  assert.equal(result.ok, true);
  assert.equal(result.customer.totalSettled, 1700);
  assert.equal(result.customer.balance, 732.01);
  assert.equal(result.settlement.amount, 500);
  assert.deepEqual(db.settlements, [result.settlement]);
});

test('CURRENT BEHAVIOUR: zero and negative settlements are rejected without mutation', () => {
  for (const amount of [0, -500]) {
    const db = customerDb();
    assert.deepEqual(ledger.recordSettlement(db, 1, amount), {
      ok: false,
      error: 'Settlement amount must be greater than zero'
    });
    assert.deepEqual(db, customerDb());
  }
});

test('CURRENT BEHAVIOUR: a non-numeric settlement is rejected without mutation', () => {
  const db = customerDb();
  assert.deepEqual(ledger.recordSettlement(db, 1, 'not a number'), {
    ok: false,
    error: 'Settlement amount must be greater than zero'
  });
  assert.deepEqual(db, customerDb());
});

test('order history sorts newest first and includes both date-range boundaries', () => {
  assert.deepEqual(orders.list(orderDb).map(order => order.id), [3, 2, 1]);
  assert.deepEqual(
    orders.list(orderDb, { from: '2021-12-28', to: '2022-01-30' }).map(order => order.id),
    [2, 1]
  );
  assert.equal(dates.getFiscalYear('31/03/2022'), 'FY21-22');
  assert.equal(dates.getFiscalYear('2022-04-01'), 'FY22-23');
});

test('settlements normalize numeric input and reject invalid amounts without mutation', () => {
  const db = customerDb();
  const valid = ledger.recordSettlement(db, 1, '500');
  assert.equal(valid.ok, true);
  assert.equal(valid.customer.balance, 732.01);
  assert.equal(valid.customer.totalSettled, 1700);
  assert.equal(valid.settlement.amount, 500);

  const before = structuredClone(db);
  for (const amount of ['500 rupees', 'Infinity', Infinity, NaN, ' ', true, [500], 0, -1]) {
    assert.equal(ledger.recordSettlement(db, 1, amount).ok, false);
    assert.deepEqual(db, before);
  }
});

const statement = require('../lib/statement');

test('statement uses Indian completion and reversal days and excludes unbilled reservations', () => {
  const customer = { id: 1, openingBalance: 100, totalBilled: 25, totalSettled: 5 };
  const base = { customerId: 1, paymentMode: 'khata', total: 25, date: '30/12/2024' };
  const db = {
    orders: [
      { ...base, id: 1, status: 'pending' },
      { ...base, id: 2, status: 'cancelled', expiresAt: '2025-01-01T10:00:00Z' },
      { ...base, id: 3, status: 'cancelled', expiresAt: '2025-01-01T10:00:00Z',
        completedAt: '2024-12-31T18:30:00Z', cancelledAt: '2025-01-31T18:30:00Z' },
      { ...base, id: 4, status: 'expired', expiresAt: '2025-01-01T10:00:00Z' },
      { ...base, id: 5, customerId: 2 }, { ...base, id: 6, paymentMode: 'cash' }
    ],
    settlements: [{ customerId: 1, id: 10, date: '31/01/2025', amount: 5 }]
  };
  const january = statement.build(db, customer, { from: '2025-01-01', to: '2025-01-31' });
  assert.equal(january.openingBalance, 125);
  assert.equal(january.unitemizedBalance, 0);
  assert.deepEqual(january.entries.map(e => [e.date, e.type, e.balance]),
    [['2025-01-01', 'Sale', 150], ['2025-01-31', 'Settlement', 145]]);
  const february = statement.build(db, customer, { from: '2025-02-01' });
  assert.equal(february.openingBalance, january.closingBalance);
  assert.equal(february.reversals, 25);
  assert.equal(february.closingBalance, 120);
  assert.equal(february.closingBalance, ledger.listCustomers({ customers: [customer] })[0].balance);
});

test('unitemized legacy amounts are disclosed without inventing a payment date', () => {
  const customer = { id: 1, name: 'Sample', openingBalance: 75, totalSettled: 10 };
  const s = statement.build({ orders: [], settlements: [] }, customer);
  assert.equal(s.unitemizedBalance, -10);
  assert.equal(s.openingBalance, 65);
  assert.equal(s.closingBalance, 65);
  assert.deepEqual(s.entries, []);
  assert.match(statement.print(s), /Unitemized balance/);
  assert.match(statement.csv(s), /Unitemized balance/);
});
