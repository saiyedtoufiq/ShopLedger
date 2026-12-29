'use strict';
const dates = require('./dates');
const ledger = require('./ledger');
const paise = amount => Math.round(Number(amount || 0) * 100);

function day(value) {
  if (!value) return '';
  if (String(value).includes('T') && Number.isFinite(Date.parse(value))) {
    return new Date(value).toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
  }
  return dates.normalizeDateKey(value);
}

// Project immutable sale amounts and payment records without reposting them.
exports.build = function (db, customer, { from = '', to = '' } = {}) {
  const start = dates.normalizeDateKey(from);
  const end = dates.normalizeDateKey(to);
  if (typeof from !== 'string' || typeof to !== 'string' || (from && !start) ||
      (to && !end) || (start && end && start > end)) return { error: 'Check the statement dates.' };
  const events = [];
  for (const o of db.orders) {
    if (Number(o.customerId) !== customer.id || o.paymentMode !== 'khata' || o.status === 'expired') continue;
    // Only modern holds have an expiry. Legacy holds were billed on creation.
    if (o.expiresAt && !o.completedAt) continue;
    const date = (o.expiresAt && day(o.completedAt)) || day(o.date);
    if (!date) continue;
    const reference = 'Order #' + o.id;
    events.push({ date, time: o.expiresAt ? o.completedAt : o.createdAt, type: 'Sale', reference, amount: o.total });
    for (const r of o.returns || []) {
      events.push({ date: day(r.at), time: r.at, type: 'Reversal', reference: reference + '/R' + r.id,
        note: r.reason, amount: -r.amountPaise / 100 });
    }
    if (o.status === 'cancelled') {
      events.push({ date: day(o.cancelledAt) || date, time: o.cancelledAt,
        type: 'Reversal', reference, note: o.cancelReason, amount: -o.total });
    }
  }
  for (const s of db.settlements) {
    if (Number(s.customerId) !== customer.id || !day(s.date)) continue;
    events.push({ date: day(s.date), time: s.recordedAt, type: 'Settlement', amount: -s.amount,
      reference: 'Payment #' + s.id + (s.reference ? ' / ' + s.reference : ''), mode: s.mode, note: s.note });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));

  // Some imported totals precede the available transaction history.
  const accountBalance = ledger.balance(customer);
  const recorded = events.reduce((sum, e) => sum + paise(e.amount), 0);
  const carry = paise(accountBalance) - paise(customer.openingBalance) - recorded;
  let running = paise(customer.openingBalance) + carry;
  const entries = [];
  const totals = { Sale: 0, Reversal: 0, Settlement: 0 };
  let opening = running;
  for (const event of events) {
    if (end && event.date > end) break;
    running += paise(event.amount);
    if (start && event.date < start) {
      opening = running;
      continue;
    }
    totals[event.type] += Math.abs(paise(event.amount));
    entries.push({ ...event, balance: running / 100 });
  }
  return {
    customerId: customer.id, name: customer.name, archived: !!customer.archived,
    from: start, to: end, openingBalance: opening / 100, unitemizedBalance: carry / 100,
    entries, sales: totals.Sale / 100, reversals: totals.Reversal / 100,
    settlements: totals.Settlement / 100, closingBalance: running / 100, accountBalance
  };
};

function rows(s) {
  const rows = [
    ['Account', '#' + s.customerId, s.name, s.archived ? 'Archived' : 'Active'],
    ['Period', s.from || 'Beginning', s.to || 'Present'],
    ['Date', 'Entry', 'Reference', 'Mode', 'Note', 'Change (INR)', 'Balance (INR)'],
    ['', 'Opening balance', '', '', '', '', s.openingBalance]
  ];
  if (s.unitemizedBalance) rows.push(['', 'Included in opening', 'Unitemized balance', '', '', s.unitemizedBalance]);
  for (const e of s.entries) rows.push([e.date, e.type, e.reference, e.mode || '', e.note || '', e.amount, e.balance]);
  rows.push(['', 'Closing balance', '', '', '', '', s.closingBalance],
    ['Sales', s.sales, 'Reversals', s.reversals, 'Settlements', s.settlements]);
  return rows;
}

exports.csv = function (s) {
  function cell(value) {
    if (typeof value === 'number') return value.toFixed(2);
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  return '\uFEFF' + rows(s).map(row => Array.from({ length: 7 }, (_, i) => cell(row[i] ?? '')).join(',')).join('\r\n');
};

exports.print = function (s) {
  const escape = value => String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const money = value => escape(Number(value).toFixed(2));
  const summary = [
    ['Sales', s.sales], ['Reversals', s.reversals], ['Payments', s.settlements], ['Closing balance', s.closingBalance]
  ].map(([label, value]) => `<div><dt>${label}</dt><dd>₹${money(value)}</dd></div>`).join('');
  const entries = s.entries.map(e => `<tr><td>${escape(e.date)}</td><td>${escape(e.type)}</td>
    <td>${escape(e.reference)}</td><td>${escape(e.mode || '')}</td><td>${escape(e.note || '')}</td>
    <td class="r">${money(e.amount)}</td><td class="r">${money(e.balance)}</td></tr>`).join('');
  const carry = s.unitemizedBalance ? `<p class="meta">Unitemized balance included in opening balance ₹${money(s.unitemizedBalance)}
    without matching historical entries.</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Khata statement #${escape(s.customerId)}</title>
    <link rel="stylesheet" href="/css/print.css"></head><body class="statement"><main class="sheet">
    <header class="hdr"><div><h1>Khata statement</h1>
    <p class="meta">Account #${escape(s.customerId)} · ${s.archived ? 'Archived' : 'Active'}</p></div>
    <button class="btn-print" onclick="window.print()">Print / Save PDF</button></header>
    <section class="statement-account" aria-label="Account details">
      <h2>${escape(s.name)}</h2><p>${escape(s.from || 'Beginning')} to ${escape(s.to || 'Present')}</p>
    </section>
    <dl class="statement-summary">${summary}</dl>
    ${carry}
    <div class="document-table"><table class="statement-lines" aria-label="Statement entries">
      <thead><tr><th scope="col">Date</th><th scope="col">Entry</th><th scope="col">Reference</th>
        <th scope="col">Mode</th><th scope="col">Note</th><th scope="col" class="r">Change (INR)</th>
        <th scope="col" class="r">Balance (INR)</th></tr></thead>
      <tbody><tr class="balance-row"><th scope="row" colspan="6">Opening balance</th><td class="r">${money(s.openingBalance)}</td></tr>
      ${entries || '<tr><td colspan="7">No entries in this period.</td></tr>'}
      <tr class="balance-row"><th scope="row" colspan="6">Closing balance</th><td class="r">${money(s.closingBalance)}</td></tr></tbody>
    </table></div></main></body></html>`;
};
