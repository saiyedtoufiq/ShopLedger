'use strict';
const dates = require('./dates');
const store = require('./store');
const india = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
const today = () => dates.normalizeDateKey(dates.today());
const modes = ['cash', 'upi', 'khata', 'neft', 'bank-transfer', 'other'];
const paise = n => Math.round(Number(n) * 100);

function day(value) {
  if (typeof value !== 'string') return '';
  if (!value.includes('T')) return dates.normalizeDateKey(value);
  return Number.isFinite(Date.parse(value)) ? india.format(new Date(value)) : '';
}

function validDate(value) {
  return typeof value === 'string' && value.length === 10 && dates.normalizeDateKey(value) === value;
}

function build(db, from, to) {
  const totals = Object.fromEntries(modes.map(mode => [mode, {
    sales: 0, receipts: 0, refunds: 0, pendingPayments: 0, pendingRefunds: 0
  }]));
  const entries = [];
  function add(date, type, mode, amount, source, reference, status, alternate) {
    if (date < from || date > to) return;
    if (!modes.includes(mode)) mode = 'other';
    const amountPaise = paise(amount);
    if (!Number.isSafeInteger(amountPaise)) throw Error('Invalid ledger amount');
    totals[mode][type] += amountPaise;
    entries.push({ date, type, mode, amountPaise, source, reference: String(reference || ''),
      alternate: String(alternate || ''), status: status || '' });
  }

  for (const order of db.orders) {
    const source = '#' + order.id;
    const mode = order.paymentMode || 'cash';
    const created = day(order.createdAt) || day(order.date);
    const cancelled = order.status === 'cancelled';
    const completed = !order.status || order.status === 'completed' || (cancelled && order.completedAt);
    const paid = order.upi?.find(a => a.status === 'paid');
    if (completed) {
      add(day(order.completedAt) || created, 'sales', mode, order.total, source,
        order.paymentReference || order.payment?.id || order.payment?.reference, '', paid?.rrn);
    } else if (order.status === 'pending') {
      add(created, 'pendingPayments', mode, order.total, source, '', order.paymentStatus || 'reserved');
    }
    if (completed && cancelled && mode !== 'upi') {
      add(day(order.cancelledAt) || created, 'refunds', mode, order.total, source, '', 'cancelled');
    }
    function refund(r, label, fallback) {
      const done = r.status === 'refunded';
      const date = (done && (day(r.recordedAt) || day(r.updatedAt))) || day(r.requestedAt) || fallback;
      add(date, done ? 'refunds' : 'pendingRefunds', mode, r.amount, label, r.reference, r.status);
    }
    if (order.refund) refund(order.refund, source, day(order.cancelledAt) || created);
    for (const r of order.returns || []) refund(r.refund, source + '/R' + r.id, day(r.at));
  }
  for (const s of db.settlements) {
    add(day(s.date) || day(s.recordedAt), 'receipts', s.mode, s.amount, 'Receipt #' + s.id, s.reference);
  }
  const cash = totals.cash;
  const expectedPaise = cash.sales + cash.receipts - cash.refunds;
  const closings = (db.cashClosings || []).filter(c => c.date >= from && c.date <= to);
  return { from, to, timezone: 'Asia/Kolkata', totals, expectedPaise, closings,
    entries: entries.sort((a, b) => a.date.localeCompare(b.date)) };
}

const bad = (error, status = 400) => ({ status, body: { error } });
exports.report = function (db, { from = today(), to = from }) {
  if (!validDate(from) || !validDate(to) || from > to) return bad('Choose a valid date range.');
  return { body: build(db, from, to) };
};

exports.close = function (db, body, actor, key) {
  const { date, countedPaise, expectedPaise } = body;
  if (!validDate(date) || date > today() || !Number.isSafeInteger(countedPaise) || countedPaise < 0 ||
      typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return bad('Check date, counted cash and request key.');
  const previous = db.cashClosings?.find(c => c.key === key);
  if (previous) return previous.date === date && previous.actor === actor && previous.countedPaise === countedPaise &&
    previous.expectedPaise === expectedPaise ? { body: previous } : bad('Closing key already used.', 409);
  const report = build(db, date, date);
  if (report.expectedPaise !== expectedPaise) return bad('Cash activity changed. Refresh and recount.', 409);
  const closing = { date, actor, key, countedPaise, expectedPaise, differencePaise: countedPaise - expectedPaise,
    at: new Date().toISOString() };
  (db.cashClosings ||= []).push(closing);
  store.appendAudit(db, 'CASH_COUNT', date + ' / ' + actor + ' / difference ' + closing.differencePaise + ' paise', actor, date);
  return { body: closing };
};

const normalize = ref => String(ref || '').trim();
function index(rows) {
  const map = new Map();
  for (const row of rows) {
    for (const ref of new Set([normalize(row.reference), normalize(row.alternate)])) {
      if (!ref) continue;
      const key = row.kind + '/' + ref;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }
  }
  return map;
}

exports.match = function (db, body) {
  const { from, to, records } = body;
  if (!validDate(from) || !validDate(to) || from > to || !Array.isArray(records) ||
      !records.every(r => r && ['payment', 'refund'].includes(r.kind) && validDate(r.date) &&
        r.date >= from && r.date <= to && typeof r.reference === 'string' &&
        r.reference.trim() && r.reference.length <= 120 && Number.isSafeInteger(r.amountPaise) && r.amountPaise > 0))
    return bad('Check statement dates, payment or refund type, reference and positive INR amount.');
  const local = build(db, from, to).entries.filter(e => e.mode === 'upi' && e.amountPaise &&
    ['sales', 'receipts', 'refunds'].includes(e.type)).map(e => ({ ...e, kind: e.type === 'refunds' ? 'refund' : 'payment' }));
  const byRef = index(local);
  const provider = records.map(({ date, kind, reference, amountPaise }) => ({ date, kind, reference, amountPaise }));
  const statement = index(provider);
  const rows = [];
  for (const entry of local) {
    const keys = [...new Set([entry.reference, entry.alternate].map(normalize).filter(Boolean))]
      .map(ref => entry.kind + '/' + ref);
    const matches = keys.flatMap(key => statement.get(key) || []);
    const issues = [];
    if (!keys.length) issues.push('Missing reference');
    if (keys.some(key => byRef.get(key).length > 1)) issues.push('Duplicate ledger reference');
    if (!matches.length) issues.push('Missing from provider');
    if (matches.length > 1) issues.push('Duplicate provider entries');
    if (matches.some(m => m.amountPaise !== entry.amountPaise)) issues.push('Amount mismatch');
    if (matches.some(m => m.date !== entry.date)) issues.push('Date mismatch');
    rows.push({ entry, matches, issues });
  }
  for (const record of provider) {
    const key = record.kind + '/' + normalize(record.reference);
    if (byRef.has(key)) continue;
    const issues = ['Missing from ledger'];
    if (statement.get(key).length > 1) issues.push('Duplicate provider entries');
    rows.push({ matches: [record], issues });
  }
  return { body: { rows, exceptions: rows.filter(r => r.issues.length).length } };
};
