'use strict';

const khataField = id => document.getElementById(id);
const paymentField = name => khataField('settle-' + name);
const paymentButton = khataField('btn-record-settlement');
const paymentFields = ['customer', 'amount', 'date', 'mode', 'reference', 'note'];
const paymentToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
paymentField('date').value = paymentField('date').max = paymentToday();
let payment = null;

paymentButton.onclick = function () {
  if (paymentButton.disabled) return;
  const message = khataField('khata-msg');
  message.className = 'err';
  if (!payment) {
    const [id, amount, date, mode, reference, note] = paymentFields.map(name => paymentField(name).value);
    for (const name of ['customer', 'amount', 'date']) {
      paymentField(name).removeAttribute('aria-invalid');
      paymentField(name).removeAttribute('aria-describedby');
    }
    if (!id || !date || !paymentField('date').validity.valid || !/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      const field = paymentField(!id ? 'customer' : !date || !paymentField('date').validity.valid ? 'date' : 'amount');
      message.textContent = 'Select an account and a date through today, then enter a positive amount with up to two decimal places.';
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'khata-msg');
      field.focus();
      return;
    }
    payment = { id, key: requestKey(), body: { amount, date, mode, reference, note } };
  }
  message.textContent = '';
  for (const name of paymentFields) paymentField(name).disabled = true;
  paymentButton.disabled = true;
  post('/api/customers/' + payment.id + '/settle', payment.body, (status, result) => {
    paymentButton.disabled = false;
    if (!status || status >= 500 || (status === 201 && !result?.settlement)) {
      message.textContent = 'Payment unconfirmed. Retry the same payment to check its status.';
      paymentButton.textContent = 'Retry payment';
      return;
    }
    payment = null;
    paymentButton.textContent = 'Record payment';
    for (const name of paymentFields) paymentField(name).disabled = false;
    if (status !== 201) {
      message.textContent = result?.error || 'Could not record payment.';
      return;
    }
    message.className = 'ok';
    message.textContent = 'Payment #' + result.settlement.id + ' recorded for ' + result.customer.name +
      '. Updated balance ' + fmtMoney(result.customer.balance);
    for (const name of ['amount', 'note', 'reference']) paymentField(name).value = '';
    paymentField('date').value = paymentField('date').max = paymentToday();
    loadCustomersDropdown();
    loadDashboardSummary();
  }, payment.key);
};

function editCustomer(id) {
  const customer = customersList.find(c => c.id === id);
  const dialog = khataField('account-dialog');
  const form = khataField('account-form');
  const archive = khataField('archive-account');
  const error = khataField('account-error');
  const path = '/api/customers' + (id ? '/' + id : '');
  form.reset();
  error.textContent = '';
  khataField('account-title').textContent = id ? 'Edit account #' + id : 'New customer';
  archive.hidden = !id;
  for (const field of form.elements) {
    if (field.name && customer) field.value = customer[field.name] ?? '';
  }
  form.elements.openingBalance.disabled = !!id;
  function save(url, body) {
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    post(url, body, (status, result) => {
      delete form.dataset.busy;
      if (status !== 200 && status !== 201) {
        error.textContent = result?.error || 'Check the account before retrying.';
        return;
      }
      dialog.close();
      loadCustomersDropdown();
      loadDashboardSummary();
    });
  }
  form.onsubmit = event => {
    event.preventDefault();
    save(path + (id ? '/edit' : ''), Object.fromEntries(new FormData(form)));
  };
  archive.onclick = () => {
    if (confirm('Archive this account? Outstanding payments and statements remain available.')) save(path + '/archive', {});
  };
  openDialog(dialog, 'screen-title');
}

let statementVersion = 0;
function showStatement(id) {
  const dialog = khataField('statement-dialog');
  const form = khataField('statement-form');
  const content = khataField('statement-content');
  form.reset();
  khataField('statement-title').textContent = 'Statement · ' + customersList.find(c => c.id === id).name;
  function refresh() {
    const version = ++statementVersion;
    const url = '/api/customers/' + id + '/statement?' + new URLSearchParams(new FormData(form));
    content.textContent = 'Loading…';
    get(url, (s, status) => {
      if (version !== statementVersion || !dialog.open) return;
      if (!s || status !== 200) {
        content.textContent = s?.error || 'Unable to load this statement.';
        return;
      }
      const rows = s.entries.map(e => '<tr><td>' + orderText(e.date) + '</td><td>' + orderText(e.type) +
        '</td><td>' + orderText(e.reference) + '<div class="prod-cat">' + orderText([e.mode, e.note].filter(Boolean).join(' · ')) +
        '</div></td><td class="r">' + fmtMoney(e.amount) + '</td><td class="r">' + fmtMoney(e.balance) + '</td></tr>');
      content.innerHTML = '<p>' + orderText(s.from || 'Beginning') + ' – ' + orderText(s.to || 'Present') +
        ' · Opening ' + fmtMoney(s.openingBalance) + ' · Sales ' + fmtMoney(s.sales) + ' · Reversals ' +
        fmtMoney(s.reversals) + ' · Settlements ' + fmtMoney(s.settlements) + '</p>' +
        (s.unitemizedBalance ? '<p>Opening includes ' + fmtMoney(s.unitemizedBalance) + ' without matching historical entries.</p>' : '') +
        '<div class="table-wrap" tabindex="0" role="region" aria-label="Statement entries"><table class="data-table"><thead><tr><th>Date</th><th>Entry</th><th>Reference</th>' +
        '<th class="r">Change</th><th class="r">Balance</th></tr></thead><tbody>' +
        (rows.join('') || '<tr><td colspan="5">No entries in this period.</td></tr>') +
        '</tbody></table></div><p><strong>Closing balance ' + fmtMoney(s.closingBalance) + '</strong></p>' +
        '<a class="btn btn-secondary" target="_blank" rel="noopener" href="' + orderText(url) + '&amp;format=print">Print / Save PDF</a> ' +
        '<a class="btn btn-primary" href="' + orderText(url) + '&amp;format=csv">Download CSV</a>';
    });
  }
  form.onsubmit = event => { event.preventDefault(); refresh(); };
  openDialog(dialog, 'screen-title');
  refresh();
}
