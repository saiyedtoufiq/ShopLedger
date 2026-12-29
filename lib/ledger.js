var dates = require('./dates');

function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

function findCustomer(db, id) {
  if (!id || !db.customers) return null;
  for (var i = 0; i < db.customers.length; i++) {
    if (db.customers[i].id == id) return db.customers[i];
  }
  return null;
}

exports.findCustomer = findCustomer;

function balance(c) {
  return round2(Number(c.openingBalance || 0) + Number(c.totalBilled || 0) - Number(c.totalSettled || 0));
}
exports.balance = balance;

function money(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null;
  const amount = Number(value);
  return amount <= 9999999999.99 ? amount : null;
}

exports.saveCustomer = function (db, current, body) {
  const fields = ['name', 'phone', 'type', 'gstin', 'creditLimit'];
  if (!current) fields.push('openingBalance');
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !fields.includes(k)))
    return { error: 'Only account details can be edited.' };
  const input = { phone: '', type: 'Retail', gstin: '', creditLimit: 5000, openingBalance: 0, ...current, ...body };
  const { name, phone, type, gstin } = input;
  const creditLimit = money(input.creditLimit);
  const openingBalance = money(input.openingBalance);
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || /[<>\x00-\x1f]/.test(name))
    return { error: 'Enter a valid customer name.' };
  if (typeof phone !== 'string' || (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) ||
      (phone && phone.replace(/\D/g, '').length < 7)) return { error: 'Enter a valid phone number.' };
  if (!['Retail', 'Wholesale'].includes(type) || typeof gstin !== 'string' || (gstin && !/^[A-Z0-9]{15}$/i.test(gstin)))
    return { error: 'Check the account type and 15-character GSTIN.' };
  if (creditLimit === null || (!current && openingBalance === null))
    return { error: 'Enter non-negative amounts with at most two decimal places.' };
  const customer = current || { id: db.customers.reduce((n, c) => Math.max(n, c.id + 1), 1),
    openingBalance, totalBilled: 0, totalSettled: 0, balance: openingBalance };
  Object.assign(customer, { name: name.trim(), phone: phone.trim(), type, gstin: gstin.toUpperCase(), creditLimit });
  if (!current) db.customers.push(customer);
  return { customer };
};

exports.listCustomers = function (db) {
  return (db.customers || []).map(function (c) {
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      type: c.type || 'Retail',
      gstin: c.gstin || '',
      archived: !!c.archived,
      creditLimit: c.creditLimit ?? 5000,
      openingBalance: c.openingBalance || 0,
      totalBilled: c.totalBilled || 0,
      totalSettled: c.totalSettled || 0,
      balance: balance(c)
    };
  });
};

// Called when an order is placed with paymentMode === 'khata'
exports.chargeOrderToKhata = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c || c.archived) return { ok: false, field: 'customerId', error: 'Customer account not found for Khata billing' };

  var currentBalance = balance(c);
  var projected = round2(currentBalance + Number(orderTotal));

  if (projected > (c.creditLimit ?? 5000)) {
    return {
      ok: false,
      field: 'customerId',
      error: 'Khata credit limit exceeded for ' + c.name + ' (Limit: ₹' + c.creditLimit + ', Projected: ₹' + projected.toFixed(2) + ')'
    };
  }

  c.totalBilled = round2(Number(c.totalBilled || 0) + Number(orderTotal));
  c.balance = balance(c);
  return { ok: true, customer: c };
};

exports.reverseOrderDebit = function (db, customerId, orderTotal) {
  var c = findCustomer(db, customerId);
  if (!c) return;
  c.totalBilled = Math.max(0, round2((c.totalBilled || 0) - Number(orderTotal)));
  c.balance = balance(c);
};

exports.recordSettlement = function (db, customerId, amount, mode = 'upi', note = '', options = {}) {
  const customer = findCustomer(db, customerId);
  const fail = (error, status = 400, field) => ({
    ok: false, error, ...(status === 400 ? {} : { status }), ...(field ? { field } : {})
  });
  if (!customer) return fail('Customer not found', 404, 'customer');
  const paid = money(amount);
  if (paid === null && /^\d+\.\d{3,}$/.test(String(amount)))
    return fail('Settlement amount must have at most two decimal places.');
  if (!paid) return fail('Settlement amount must be greater than zero');
  const { reference = '', key, staff } = options;
  const today = dates.normalizeDateKey(dates.today());
  const date = options.date === undefined ? today : typeof options.date === 'string' && dates.normalizeDateKey(options.date);
  if (!date || date > today) return fail('Use a valid settlement date through today.');
  if (!['upi', 'cash', 'neft', 'bank-transfer'].includes(mode)) return fail('Invalid payment mode.');
  if (typeof note !== 'string' || note.length > 500 || typeof reference !== 'string' || reference.length > 120)
    return fail('Check the note and payment reference.');
  if (key !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(key)) return fail('Invalid Idempotency-Key.');
  const ref = reference.trim();
  const entries = db.settlements || [];
  const previous = key && entries.find(s => s.requestKey === key);
  if (previous) {
    if (previous.customerId !== customer.id || previous.amount !== paid || previous.mode !== mode ||
        previous.note !== note.trim() || previous.reference !== ref || (options.date !== undefined && previous.date !== date))
      return fail('Payment key already used for different details.', 409);
    return { ok: true, replay: true, settlement: previous, customer };
  }
  if (ref && entries.some(s => s.customerId === customer.id && s.reference?.toLowerCase() === ref.toLowerCase()))
    return fail('Reference already recorded for this account.', 409, 'reference');
  if (paid > balance(customer)) return fail('Payment exceeds the outstanding balance.', 409, 'amount');

  customer.totalSettled = round2(Number(customer.totalSettled || 0) + paid);
  customer.balance = balance(customer);
  const settlement = {
    id: db.nextSettlementId++, customerId: customer.id, customerName: customer.name,
    date, amount: paid, mode, note: note.trim(), reference: ref,
    recordedAt: new Date().toISOString(), recordedBy: staff, requestKey: key
  };
  db.settlements ??= [];
  db.settlements.push(settlement);
  return { ok: true, settlement, customer };
};
