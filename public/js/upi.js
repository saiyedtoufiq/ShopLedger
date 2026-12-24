'use strict';
const upiDialog = document.getElementById('upi-dialog');
let upiVersion = 0;

function resumeUpi() {
  const id = Number(sessionStorage.getItem('upi:' + session.name));
  if (Number.isSafeInteger(id) && id > 0) openUpi(id);
}

function openUpi(id) {
  const trigger = document.activeElement;
  const key = 'upi:' + session.name;
  sessionStorage.setItem(key, id);
  const version = ++upiVersion;
  const image = document.getElementById('upi-image');
  const status = document.getElementById('upi-status');
  const expiry = document.getElementById('upi-expiry');
  const retry = document.getElementById('upi-retry');
  let timer, hide;
  image.hidden = retry.hidden = true;
  expiry.textContent = '';
  document.getElementById('upi-title').textContent = 'Test UPI #' + id;
  status.textContent = 'Checking payment…';
  // During polling the Close button may be the only available action.
  upiDialog.onkeydown = event => {
    if (event.key !== 'Tab') return;
    const actions = upiDialog.querySelectorAll('button:not([hidden]):enabled');
    const first = actions[0], last = actions[actions.length - 1];
    if (first && document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  upiDialog.showModal();
  upiDialog.onclose = function () {
    clearTimeout(timer);
    clearTimeout(hide);
    if (!session || version !== upiVersion) return;
    sessionStorage.removeItem(key);
    if (trigger?.isConnected && trigger !== document.body) trigger.focus();
    else if (document.getElementById('view-orders').style.display !== 'none') {
      document.getElementById('tab-orders').focus();
    } else document.getElementById('place').focus();
  };

  function refresh(previous) {
    retry.hidden = true;
    post('/api/orders/' + id + '/upi', previous ? { retry: previous } : {}, function (code, order) {
      if (!session || version !== upiVersion || !upiDialog.open) return;
      image.hidden = true;
      clearTimeout(hide);
      if (code !== 200) {
        expiry.textContent = '';
        if (code === 404 || (code === 409 && !previous)) {
          status.textContent = order.error;
          return;
        }
        status.textContent = (order?.error || 'Connection lost') + ' · Checking again…';
        timer = setTimeout(() => refresh(), 6000);
        return;
      }
      const a = order.upi.at(-1);
      const state = order.upiReviews ? 'Staff review required' :
        order.status === 'pending' ? a.status : order.status;
      const paid = state === 'completed';
      document.getElementById('upi-title').textContent = 'Test UPI #' + id + ' · ' + fmtMoney(order.total);
      status.textContent = paid ? 'Payment confirmed · RRN ' + a.rrn : state;
      expiry.textContent = '';
      if (state === 'waiting') {
        if (a.failedPaymentIds) status.textContent = 'Payment failed · QR still active';
        const remaining = Date.parse(a.expiresAt) - Date.now();
        expiry.textContent = 'QR expires ' + orderTime(a.expiresAt);
        if (remaining > 0) {
          if (image.src !== a.image) image.src = a.image;
          image.hidden = false;
          hide = setTimeout(() => { image.hidden = true; }, remaining);
        } else status.textContent = 'Checking expiry with Razorpay…';
        timer = setTimeout(() => refresh(), 5000);
      } else {
        if (order.status === 'pending' && ['expired', 'failed'].includes(state)) {
          retry.hidden = false;
          retry.onclick = () => refresh(a.qrId);
        }
        loadProducts();
        loadDashboardSummary();
        if (document.getElementById('view-orders').style.display !== 'none') loadOrders();
      }
    });
  }
  refresh();
}
