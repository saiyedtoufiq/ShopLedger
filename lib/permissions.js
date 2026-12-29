'use strict';

const core = ['sales', 'orders'];
const managerOptions = [
  { key: 'orderManagement', label: 'Cancel orders, process returns, and submit refunds' },
  { key: 'khata', label: 'Customer Khata, settlements, and statements' },
  { key: 'inventory', label: 'Inventory management and GST reconciliation' },
  { key: 'daily', label: 'Daily closing and UPI reconciliation' },
  { key: 'activity', label: 'Staff activity' },
  { key: 'dashboard', label: 'Shop summary' }
];
const managerKeys = managerOptions.map(option => option.key);

function managerGrants(saved) {
  if (saved === undefined) return managerKeys.slice();
  return Array.isArray(saved) ? managerKeys.filter(key => saved.includes(key)) : [];
}

function normalizeManagerGrants(input) {
  if (!Array.isArray(input) || input.length > managerKeys.length ||
      input.some(key => !managerKeys.includes(key)) || new Set(input).size !== input.length) return null;
  return managerGrants(input);
}

function forRole(role, saved) {
  if (role === 'admin') return [...core, ...managerKeys, 'admin'];
  if (role === 'manager') return [...core, ...managerGrants(saved)];
  return role === 'cashier' ? core.slice() : [];
}

module.exports = { forRole, managerOptions, managerGrants, normalizeManagerGrants };
