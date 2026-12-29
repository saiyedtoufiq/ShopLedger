'use strict';

const activityForm = document.getElementById('activity-filters');
const activityPrev = document.getElementById('activity-prev');
const activityNext = document.getElementById('activity-next');
let activityRequest = 0;
let activityQuery;

function loadActivity(page = 1, refresh = true) {
  if (!session || session.role === 'cashier') return;
  const version = ++activityRequest;
  const rows = document.getElementById('activity-rows');
  const message = document.getElementById('activity-message');
  rows.replaceChildren();
  activityPrev.disabled = activityNext.disabled = true;
  showState('activity-message', 'Loading activity…');
  if (refresh) activityQuery = new URLSearchParams(new FormData(activityForm));
  activityQuery.set('page', page);
  get('/api/activity?' + activityQuery, (result, status) => {
    if (version !== activityRequest || !session || session.role === 'cashier') return;
    if (status !== 200 || !result) {
      showState('activity-message', result?.error || 'Unable to load activity.', 'error');
      return;
    }
    for (const entry of result.entries) {
      const row = rows.insertRow();
      const time = entry.ts && orderTime(entry.ts);
      for (const value of [time, entry.actor, entry.action, entry.record, entry.details, entry.reason]) {
        row.insertCell().textContent = value || '—';
      }
    }
    message.textContent = result.total ? result.total + (result.total === 1 ? ' event' : ' events') + ' · Page ' + page : 'No matching activity.';
    activityPrev.disabled = page === 1;
    activityNext.disabled = page * 50 >= result.total;
    activityPrev.onclick = () => loadActivity(page - 1, false);
    activityNext.onclick = () => loadActivity(page + 1, false);
  });
}

document.getElementById('tab-activity').onclick = event => {
  event.preventDefault();
  showTab('activity');
};
activityForm.onsubmit = event => {
  event.preventDefault();
  loadActivity();
};
document.getElementById('activity-clear').onclick = () => {
  activityForm.reset();
  loadActivity();
};
