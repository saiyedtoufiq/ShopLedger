'use strict';

const upiDialog = document.getElementById('upi-dialog');
let upiVersion = 0;

function resumeUpi() {
  const id = Number(sessionStorage.getItem('upi:' + session.name));
  if (Number.isSafeInteger(id) && id > 0) openUpi(id);
}

function openUpi(id, initialAmount, trigger = document.activeElement) {
  if (upiDialog.open) return;
  const action = ['place', 'sale-payment-status'].includes(trigger.id) ? null : trigger.getAttribute('onclick');
  const key = 'upi:' + session.name;
  sessionStorage.setItem(key, id);
  const version = ++upiVersion;
  const amount = document.getElementById('upi-amount');
  const image = document.getElementById('upi-image');
  const qr = document.getElementById('upi-qr');
  const expiry = document.getElementById('upi-expiry');
  const retry = document.getElementById('upi-retry');
  const alternative = document.getElementById('upi-alternative');
  const help = document.getElementById('upi-alternative-help');
  const close = document.getElementById('upi-close');
  let poll, countdown, openOrder = false;
  amount.textContent = initialAmount == null ? '—' : fmtMoney(initialAmount);
  qr.hidden = image.hidden = retry.hidden = alternative.hidden = help.hidden = true;
  document.getElementById('upi-title').textContent = 'Test UPI · Order #' + id;
  showState('upi-status', 'Checking payment…');

  alternative.textContent = 'Other payment options';
  alternative.onclick = () => {
    openOrder = true;
    upiDialog.close();
  };
  upiDialog.onclose = () => {
    clearTimeout(poll);
    clearInterval(countdown);
    if (!session || version !== upiVersion) return;
    sessionStorage.removeItem(key);
    if (openOrder) {
      document.getElementById('orders-search').value = '#' + id;
      document.getElementById('orders-status').value = 'all';
      document.getElementById('orders-from').value = '';
      document.getElementById('orders-to').value = '';
      showTab('orders');
      const message = document.getElementById('orders-action-msg');
      message.className = 'state';
      message.textContent = help.hidden ? document.getElementById('upi-status').textContent : help.textContent;
    } else if (action) {
      const rowAction = Array.from(document.querySelectorAll('#orders button[onclick]'))
        .find(button => button.getAttribute('onclick') === action);
      (rowAction || document.getElementById('screen-title')).focus();
    } else if (trigger.isConnected && trigger !== document.body && !trigger.disabled) {
      if (trigger.getClientRects().length) trigger.focus();
      else document.getElementById('next-sale').focus();
    } else if (document.getElementById('view-new').style.display !== 'none') {
      const place = document.getElementById('place');
      if (place.getClientRects().length) place.focus();
      else document.getElementById('next-sale').focus();
    } else {
      document.getElementById('screen-title').focus();
    }
  };
  upiDialog.showModal();

  function hideAction(button) {
    if (document.activeElement === button) close.focus();
    button.hidden = true;
  }

  function displayQr(attempt) {
    const end = Date.parse(attempt.expiresAt);
    if (image.getAttribute('src') !== attempt.image) image.src = attempt.image;
    function tick() {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      expiry.textContent = 'Time left ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      qr.hidden = image.hidden = !seconds;
      if (!seconds) {
        clearInterval(countdown);
        showState('upi-status', 'Checking whether the QR has expired…');
      }
    }
    tick();
    if (!image.hidden) countdown = setInterval(tick, 1000);
  }

  function refresh(previous) {
    if (previous) {
      hideAction(retry);
      showState('upi-status', 'Requesting a new QR…');
    }
    post('/api/orders/' + id + '/upi', previous ? { retry: previous } : {}, (code, order) => {
      if (!session || version !== upiVersion || !upiDialog.open) return;
      clearInterval(countdown);
      if (code !== 200) {
        qr.hidden = image.hidden = true;
        const error = order?.error || 'Connection lost.';
        if (code === 404 || (code === 409 && !previous)) {
          showState('upi-status', error, 'error');
          return;
        }
        showState('upi-status', error + ' Checking again…', 'error');
        poll = setTimeout(refresh, 6000);
        return;
      }
      amount.textContent = fmtMoney(order.total);
      const attempt = order.upi.at(-1);
      const needsReview = Boolean(order.upiReviews?.length);
      const state = needsReview ? 'review' : order.status === 'pending' ? attempt?.status : order.status;
      const unpaid = !needsReview && ['waiting', 'failed', 'expired'].includes(state);
      if (unpaid) {
        alternative.hidden = help.hidden = false;
        alternative.textContent = 'Other payment options';
        help.textContent = attempt?.status === 'waiting'
          ? 'Wait for the QR to close and verify the order is unpaid. Ask a manager to cancel the hold before taking cash or using khata.'
          : 'Check the original order in Order History. Have a manager cancel any unpaid hold before starting a cash or khata sale.';
      } else {
        alternative.hidden = false;
        alternative.textContent = 'View order';
        help.hidden = true;
      }

      if (state === 'waiting') {
        showState('upi-status', attempt.failedPaymentIds?.length
          ? 'A payment failed. The QR is still active.' : 'Waiting for payment confirmation.');
        displayQr(attempt);
        poll = setTimeout(refresh, 5000);
        return;
      }

      qr.hidden = image.hidden = true;
      const statuses = {
        completed: 'Payment confirmed' + (attempt?.rrn ? ' · RRN ' + attempt.rrn : ''),
        failed: 'Payment failed. The QR is closed.',
        expired: 'The payment window has expired.',
        cancelled: 'The order was cancelled.',
        review: 'Staff review required. Open Order History to check this payment.'
      };
      showState('upi-status', statuses[state] || 'Check the payment in Order History.',
        state === 'completed' ? 'success' : state === 'cancelled' ? '' : 'error');
      if (order.status === 'pending' && ['failed', 'expired'].includes(state)) {
        retry.hidden = false;
        retry.onclick = () => refresh(attempt.qrId);
      }
      if (typeof updateSavedUpi === 'function') updateSavedUpi(order, statuses[state]);
      loadProducts();
      loadDashboardSummary();
      if (document.getElementById('view-orders').style.display !== 'none') loadOrders();
    });
  }
  refresh();
}
