'use strict';

const staffDialog = document.getElementById('staff-create-dialog');
const staffForm = document.getElementById('staff-create-form');
const createStaffButton = staffForm.querySelector('[type=submit]');
const addStaffButton = document.getElementById('staff-add');
const staffCreateError = document.getElementById('staff-create-error');
let staffCreationBusy = false;
let invalidStaffField;
let previousStaffDescription;

function clearStaffError() {
  staffCreateError.textContent = '';
  if (!invalidStaffField) return;
  invalidStaffField.removeAttribute('aria-invalid');
  if (previousStaffDescription) invalidStaffField.setAttribute('aria-describedby', previousStaffDescription);
  else invalidStaffField.removeAttribute('aria-describedby');
  invalidStaffField = null;
}

function reportStaffError(error, fieldName) {
  clearStaffError();
  staffCreateError.textContent = error;
  const field = staffForm.elements.namedItem(fieldName);
  if (!field) return;
  invalidStaffField = field;
  previousStaffDescription = field.getAttribute('aria-describedby');
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', [previousStaffDescription, staffCreateError.id].filter(Boolean).join(' '));
  field.focus();
}

addStaffButton.onclick = () => {
  if (!canAccess('admin') || staffCreationBusy) return;
  showState('staff-created', '');
  openDialog(staffDialog, 'screen-title');
};

staffDialog.addEventListener('close', () => {
  staffForm.reset();
  clearStaffError();
  showState('staff-create-status', '');
});

staffForm.oninput = event => {
  if (event.target === invalidStaffField ||
      (invalidStaffField?.name === 'confirmation' && event.target.name === 'password')) clearStaffError();
};

staffForm.onsubmit = event => {
  event.preventDefault();
  if (staffCreationBusy || !canAccess('admin')) return;
  clearStaffError();
  const { name, role, password, confirmation } = Object.fromEntries(new FormData(staffForm));
  if (password !== confirmation) return reportStaffError('The passwords do not match.', 'confirmation');

  const account = session;
  staffCreationBusy = true;
  createStaffButton.setAttribute('aria-disabled', 'true');
  const inputs = staffForm.querySelectorAll('input, select');
  if (staffForm.contains(document.activeElement)) createStaffButton.focus();
  for (const field of inputs) field.disabled = true;
  showState('staff-create-status', 'Creating account…');
  post('/api/staff', { name, role, password }, (status, result) => {
    staffCreationBusy = false;
    createStaffButton.removeAttribute('aria-disabled');
    for (const field of inputs) field.disabled = false;
    showState('staff-create-status', '');
    if (session !== account) return;
    if (status !== 201) {
      const error = result?.error || 'Could not create the account.';
      if (staffDialog.open) reportStaffError(error, result?.field || '');
      else showState('staff-created', error, 'error');
      return;
    }
    if (staffDialog.open) staffDialog.close();
    loadStaff();
    showState('staff-created', 'Created account for ' + result.name + '.', 'success');
  });
};
