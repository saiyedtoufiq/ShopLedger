'use strict';

function parseStatement(csv) {
  const lines = csv.trim().split(/\r?\n/);
  const cells = line => line.split(',').map(s => s.trim().replace(/^"(.*)"$/, '$1'));
  if (cells(lines.shift()).join(',').toLowerCase() !== 'date,kind,reference,amount')
    throw Error('Use the header in the example CSV.');
  return lines.map((line, i) => {
    const [date, type, reference, amount, extra] = cells(line);
    if (extra !== undefined || !reference || !/^\d+(\.\d{1,2})?$/.test(amount))
      throw Error('Check CSV row ' + (i + 2) + '. Use decimal INR amounts without separators.');
    return { date, kind: type.toLowerCase(), reference, amountPaise: Math.round(Number(amount) * 100) };
  });
}

const loadDaily = (() => {
  const el = id => document.getElementById('daily-' + id);
  const money = n => fmtMoney(n / 100);
  const url = '/api/reports/daily';
  const from = el('from'), to = el('to'), count = el('count');
  let version = 0;
  function table(id, headings, rows, numeric = []) {
    const grid = document.createElement('table');
    grid.className = 'data-table';
    const head = grid.createTHead().insertRow();
    for (const [index, text] of headings.entries()) {
      const th = document.createElement('th');
      th.textContent = text;
      th.scope = 'col';
      if (numeric.includes(index)) th.className = 'r';
      head.append(th);
    }
    const body = grid.createTBody();
    for (const values of rows) {
      const row = body.insertRow();
      if (id === 'matches' && values[0] !== 'Matched') row.className = 'exception';
      for (const [index, value] of values.entries()) {
        const cell = row.insertCell();
        cell.textContent = value;
        if (numeric.includes(index)) cell.className = 'r';
      }
    }
    el(id).replaceChildren(grid);
  }

  function render(data, ticket) {
    from.value = data.from;
    to.value = data.to;
    el('message').textContent = '';
    el('results').hidden = false;
    const fields = ['sales', 'receipts', 'refunds', 'pendingPayments', 'pendingRefunds'];
    const totals = Object.entries(data.totals);
    const summary = totals.map(([mode, t]) => [mode.toUpperCase(), ...fields.map(k => money(t[k]))]);
    summary.push(['Total', ...fields.map(k => money(totals.reduce((n, [, t]) => n + t[k], 0)))]);
    table('totals', ['Mode', 'Completed sales', 'Khata receipts', 'Refunds', 'Pending payments', 'Open refunds'], summary, [1, 2, 3, 4, 5]);
    table('entries', ['Date', 'Source', 'Mode', 'Activity', 'Amount', 'Reference', 'Status'],
      data.entries.map(e => [e.date, e.source, e.mode, e.type, money(e.amountPaise),
        [e.reference, e.alternate].filter(Boolean).join(' / '), e.status]), [4]);
    el('expected').textContent = 'Expected cash · ' + money(data.expectedPaise);
    el('close').hidden = data.from !== data.to;
    el('feedback').textContent = el('close').hidden ? 'Select one day to record a count.' :
      data.closings.length ? 'Previous counts are retained.' : 'No count recorded yet.';
    table('history', ['Day', 'Recorded (IST)', 'Staff', 'Expected', 'Counted', 'Difference'],
      data.closings.reverse().map(c => [c.date, orderTime(c.at), c.actor, money(c.expectedPaise),
        money(c.countedPaise), money(c.differencePaise)]), [3, 4, 5]);
    count.value = '';
    let key;
    count.oninput = () => {
      key = requestKey();
      el('difference').textContent = count.value ? 'Difference ' +
        money(Math.round(count.valueAsNumber * 100) - data.expectedPaise) : '';
    };
    count.oninput();
    const save = el('close').querySelector('button');
    save.disabled = false;
    el('close').onsubmit = event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = count.disabled = true;
      const body = { date: data.from, countedPaise: Math.round(count.valueAsNumber * 100), expectedPaise: data.expectedPaise };
      post(url + '/close', body, (status, result) => {
        if (version !== ticket) return;
        save.disabled = count.disabled = false;
        if (status === 200) load();
        else el('feedback').textContent = result?.error || 'Refresh and check previous counts.';
      }, key);
    };
    count.disabled = false;
    el('summary').textContent = '';
    el('matches').replaceChildren();
    const compare = el('match').querySelector('button');
    compare.disabled = false;
    el('file').onchange = () => {
      el('matches').replaceChildren();
      el('summary').textContent = '';
    };
    el('match').onsubmit = async event => {
      event.preventDefault();
      compare.disabled = true;
      el('matches').replaceChildren();
      el('summary').textContent = 'Comparing…';
      try {
        const file = el('file').files[0];
        const records = parseStatement(await file.text());
        if (version !== ticket) return;
        post(url + '/match', { from: data.from, to: data.to, records }, (status, result) => {
          if (version !== ticket) return;
          compare.disabled = false;
          if (file !== el('file').files[0]) return;
          if (status !== 200) {
            el('summary').textContent = result?.error || 'Statement comparison failed.';
            return;
          }
          el('summary').textContent = result.rows.length + ' rows · ' + result.exceptions + ' to review';
          const describe = r => [r.date, r.reference, r.alternate, money(r.amountPaise)].filter(Boolean).join(' · ');
          table('matches', ['Result', 'Source', 'Type', 'Ledger', 'Provider'], result.rows.map(r =>
            [r.issues.join(' / ') || 'Matched', r.entry?.source || '—', (r.entry || r.matches[0]).kind,
              r.entry ? describe(r.entry) : '—', r.matches.map(describe).join(' / ') || '—']));
        });
      } catch (err) {
        compare.disabled = false;
        el('summary').textContent = err.message;
      }
    };
  }

  function load() {
    if (!canAccess('daily')) return;
    const ticket = ++version;
    el('results').hidden = true;
    showState('daily-message', 'Loading…');
    const query = from.value ? '?from=' + from.value + '&to=' + to.value : '';
    get(url + query, (data, status) => {
      if (ticket !== version || !canAccess('daily')) return;
      if (status !== 200 || !data) showState('daily-message', data?.error || 'Unable to load daily report.', 'error');
      else render(data, ticket);
    });
  }
  from.onchange = to.onchange = () => {
    version++;
    el('results').hidden = true;
    el('message').textContent = 'Refresh to apply the dates.';
    el('file').value = '';
  };
  el('today').onclick = () => { from.value = to.value = el('file').value = ''; load(); };
  el('range').onsubmit = event => { event.preventDefault(); load(); };
  document.getElementById('tab-daily').onclick = () => { showTab('daily'); return false; };
  return load;
})();
