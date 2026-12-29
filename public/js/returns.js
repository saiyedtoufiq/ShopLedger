'use strict';

function openReturns(id) {
  if (!canAccess('orderManagement')) return;
  const element = name => document.getElementById('return-' + name);
  const dialog = element('dialog');
  const form = element('form');
  const root = '/api/orders/' + id;
  const user = session;
  const current = () => session?.name === user.name && canAccess('orderManagement') && dialog.open && dialog.dataset.order === String(id);
  dialog.dataset.order = String(id);
  element('title').textContent = 'Returns · Order #' + id;
  form.reset();
  form.style.display = 'none';
  element('history').replaceChildren();
  showState('return-note', 'Loading invoice…');
  openDialog(dialog, 'screen-title');

  function refresh() {
    loadOrders();
    loadProducts();
    loadCustomersDropdown();
    loadDashboardSummary();
  }

  function history(entry) {
    const refund = entry.refund;
    const row = document.createElement('section');
    row.textContent = 'R' + entry.id + ' · ' + fmtMoney(refund.amount) + ' · ' + entry.mode + ' ' +
      refund.status + ' · ' + entry.staff + ' · ' + entry.reason + ' ' + (refund.reference || '');
    element('history').append(row);
    function button(label, action) {
      const control = document.createElement('button');
      control.className = 'btn btn-secondary';
      control.textContent = label + ' R' + entry.id;
      control.onclick = () => {
        const body = { action, returnId: entry.id, amountPaise: entry.amountPaise,
          paymentReference: refund.paymentReference, reference: refund.reference };
        if (action === 'record') {
          body.reference = window.prompt('Enter the successful external refund reference for admin review');
          if (!body.reference) return;
        }
        if (action === 'reject') {
          body.reason = window.prompt('Reason for rejecting this refund record');
          if (!body.reason) return;
        }
        if (!window.confirm(label + ' · ' + fmtMoney(refund.amount) + ' · ' + refund.paymentReference + '?')) return;
        control.disabled = true;
        post(root + '/refund', body, (status, data) => {
          refresh();
          if (!current()) return;
          if (status !== 200) {
            showState('return-note', data?.error || 'Check refund status before retrying.', 'error');
            control.disabled = false;
            return;
          }
          render(data);
        });
      };
      row.append(control);
    }
    if (entry.mode !== 'upi' || refund.status === 'refunded') return;
    if (refund.status === 'awaiting_approval') {
      if (session.role === 'admin' && session.name !== refund.submittedBy) {
        button('Approve', 'approve');
        button('Reject', 'reject');
      }
    } else {
      if (!refund.key) button('Record external refund', 'record');
      if (session.sandbox) button(refund.key ? 'Check test refund' : 'Submit test refund', 'sandbox');
    }
  }

  function render(order) {
    if (!current()) return;
    if (!order?.items) {
      showState('return-note', 'Unable to load invoice. Reopen Returns to try again.', 'error');
      return;
    }
    const prior = order.returns || [];
    element('history').replaceChildren();
    prior.forEach(history);
    const controls = [];
    const list = element('lines');
    list.replaceChildren();
    order.items.forEach((item, line) => {
      let left = item.qty;
      for (const r of prior) for (const l of r.lines) if (l.line === line) left -= l.qty;
      if (!left) return;
      const group = document.createElement('fieldset');
      const title = document.createElement('legend');
      title.textContent = item.name + ' · ' + left + ' of ' + item.qty + ' available';
      group.innerHTML = ['Resellable', 'Damaged'].map(label =>
        '<label>' + label + '<input type="number" min="0" max="' + left + '" step="1" value="0"></label>').join('');
      group.prepend(title);
      list.append(group);
      group.querySelectorAll('input').forEach((input, i) => controls.push({ input, line, resellable: i === 0 }));
    });
    form.style.display = controls.length ? 'grid' : 'none';
    showState('return-note', controls.length ? '' : 'All items returned.');
    form.reset();
    const submit = form.querySelector('button');
    submit.disabled = false;
    form.onsubmit = event => {
      event.preventDefault();
      const lines = controls.filter(c => c.input.valueAsNumber > 0).map(c =>
        ({ line: c.line, qty: c.input.valueAsNumber, resellable: c.resellable }));
      const body = { lines, reason: element('reason').value };
      submit.disabled = true;
      post(root + '/returns/preview', body, (status, result) => {
        if (!current()) return;
        submit.disabled = false;
        if (status !== 200) {
          showState('return-note', result?.error || 'Preview failed', 'error');
          return;
        }
        const action = { cash: 'Record cash paid', khata: 'Credit khata', upi: 'Queue UPI refund' }[result.mode];
        const summary = lines.map(l => order.items[l.line].name + ' × ' + l.qty +
          (l.resellable ? ' restock' : ' damaged')).join('\n');
        if (!window.confirm(summary + '\n' + action + ' · ' + fmtMoney(result.amountPaise / 100) + '?')) return;
        submit.disabled = true;
        body.returnId = result.id;
        body.amountPaise = result.amountPaise;
        post(root + '/returns', body, (code, saved) => {
          refresh();
          if (!current()) return;
          if (code !== 200) {
            showState('return-note', saved?.error || 'Reopen Returns and check history before retrying.', 'error');
            submit.disabled = code >= 500 || !code;
            return;
          }
          (order.returns ||= []).push(saved);
          render(order);
          showState('return-note', 'Saved R' + saved.id + ' · ' + action + ' · ' + fmtMoney(saved.amountPaise / 100), 'success');
          dialog.querySelector('button').focus();
        }, requestKey());
      });
    };
  }
  get(root, render);
}
