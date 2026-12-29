'use strict';

const permissionsForm = document.getElementById('permissions-form');
const grantsFieldset = document.getElementById('manager-grants');
const optionsList = document.getElementById('manager-options');
const saveGrants = document.getElementById('permissions-save');
const reloadGrants = document.getElementById('permissions-reload');
let savedGrants = null;
let grantsBusy = false;

function setGrantsBusy(busy) {
  grantsBusy = busy;
  reloadGrants.disabled = busy;
  grantsFieldset.disabled = saveGrants.disabled = busy || !savedGrants;
}

function loadRolePermissions() {
  if (!canAccess('admin') || grantsBusy) return;
  const user = session;
  setGrantsBusy(true);
  showState('permissions-state', 'Loading manager permissions…');
  get('/api/staff/permissions', (data, status) => {
    if (session !== user || status !== 200) {
      savedGrants = null;
      setGrantsBusy(false);
      showState('permissions-state', 'Could not load manager permissions.', 'error');
      return;
    }
    savedGrants = data.manager;
    optionsList.replaceChildren();
    for (const option of data.options) {
      const label = document.createElement('label');
      label.className = 'checkbox-label';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'grant';
      checkbox.value = option.key;
      checkbox.checked = savedGrants.includes(option.key);
      label.append(checkbox, option.label);
      optionsList.append(label);
    }
    setGrantsBusy(false);
    showState('permissions-state', '');
  });
}

reloadGrants.onclick = loadRolePermissions;
permissionsForm.onsubmit = event => {
  event.preventDefault();
  if (!canAccess('admin') || grantsBusy || !savedGrants) return;
  const manager = new FormData(permissionsForm).getAll('grant');
  const user = session;
  setGrantsBusy(true);
  showState('permissions-state', 'Saving manager permissions…');
  post('/api/staff/permissions', { manager, expected: savedGrants }, (status, data) => {
    if (session !== user) {
      savedGrants = null;
      setGrantsBusy(false);
      return;
    }
    if (status !== 200) {
      if (status === 409) savedGrants = null;
      setGrantsBusy(false);
      showState('permissions-state', data?.error || 'Could not save manager permissions.', 'error');
      (status === 409 ? reloadGrants : saveGrants).focus();
      return;
    }
    savedGrants = data.manager;
    setGrantsBusy(false);
    showState('permissions-state', 'Manager permissions saved.', 'success');
    if (document.activeElement === document.body) saveGrants.focus();
  });
};
