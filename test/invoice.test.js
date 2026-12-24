const test = require('node:test');
const assert = require('node:assert/strict');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

// Synthetic checkout lines omit gstRate unless an explicit legacy rate is under test.
const cases = [
  {
    id: 1001,
    name: 'uses the 5% and 12% HSN slabs without a coupon',
    coupon: '',
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 2 },
      { id: 2, name: 'Ghee', hsn: '0405', price: 300, qty: 1 }
    ],
    invoice: { subtotal: 500, discount: 0, taxable: 500, tax: 46, cgst: 23, sgst: 23, total: 546 },
    invoiceLines: [{ gstPercent: 5, lineTax: 10 }, { gstPercent: 12, lineTax: 36 }],
    checkout: { subtotal: 500, discount: 0, tax: 46, total: 546 }
  },
  {
    id: 1002,
    name: 'applies SAVE10 before GST',
    coupon: 'SAVE10',
    items: [
      { id: 3, name: 'Tea', hsn: '0902', price: 300, qty: 2 },
      { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 4 }
    ],
    invoice: { subtotal: 1000, discount: 100, taxable: 900, tax: 115.2, cgst: 57.6, sgst: 57.6, total: 1015.2 },
    invoiceLines: [{ gstPercent: 18, lineTax: 97.2 }, { gstPercent: 5, lineTax: 18 }],
    checkout: { subtotal: 1000, discount: 100, tax: 115.2, total: 1015.2 }
  },
  {
    id: 1004,
    name: 'honors the ₹150 SAVE10 cap on a ₹2,240 subtotal',
    coupon: 'SAVE10',
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 10 },
      { id: 2, name: 'Ghee', hsn: '0405', price: 620, qty: 2 }
    ],
    invoice: { subtotal: 2240, discount: 150, taxable: 2090, tax: 185.49, cgst: 92.75, sgst: 92.74, total: 2275.49 },
    invoiceLines: [{ gstPercent: 5, lineTax: 46.65 }, { gstPercent: 12, lineTax: 138.84 }],
    checkout: { subtotal: 2240, discount: 150, tax: 185.49, total: 2275.49 }
  },
  {
    id: 1008,
    name: 'matches checkout for all 18% lines without a coupon',
    coupon: '',
    items: [
      { id: 3, name: 'Tea', hsn: '0902', gstRate: 18, price: 125, qty: 2 },
      { id: 4, name: 'Syrup', hsn: '2106', price: 75, qty: 2 }
    ],
    invoice: { subtotal: 400, discount: 0, taxable: 400, tax: 72, cgst: 36, sgst: 36, total: 472 },
    invoiceLines: [{ gstPercent: 18, lineTax: 45 }, { gstPercent: 18, lineTax: 27 }],
    checkout: { subtotal: 400, discount: 0, tax: 72, total: 472 }
  }
];

for (const { id, name, items, coupon, invoice: expectedInvoice, invoiceLines, checkout: expectedCheckout } of cases) {
  test(`CURRENT BEHAVIOUR: #${id} ${name}`, () => {
    const { rows, ...invoiceTotals } = invoice.computeInvoiceFigures({ id, items, coupon });
    const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);

    assert.deepEqual(invoiceTotals, expectedInvoice);
    assert.deepEqual(rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })), invoiceLines);
    assert.deepEqual({ subtotal, discount, tax, total }, expectedCheckout);
  });
}

test('invoice matches checkout GST and totals after a capped pre-tax coupon', () => {
  const items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 560, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1120, qty: 1 }
  ];
  const coupon = 'SAVE10';
  const checkout = pricing.computeTotals(items, coupon);
  const { subtotal, discount, tax, cgst, sgst, total, rows } = invoice.computeInvoiceFigures({ items, coupon });

  assert.equal(checkout.discount, 150);
  assert.deepEqual(
    { subtotal, discount, tax, cgst, sgst, total },
    {
      subtotal: checkout.subtotal,
      discount: checkout.discount,
      tax: checkout.tax,
      cgst: checkout.cgst,
      sgst: checkout.sgst,
      total: checkout.total
    }
  );
  assert.deepEqual(
    rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax })),
    [{ gstPercent: 5, lineTax: 52.25 }, { gstPercent: 12, lineTax: 125.4 }]
  );
});

test('rounds line gross and GST and allocates the exact coupon and GST split', () => {
  const items = ['100630', '0405', '0902'].map((hsn, index) => ({
    id: index + 1, hsn, name: 'Sample product', price: 0.095, qty: 1
  }));
  const { lines, ...totals } = pricing.computeTotals(items, 'WELCOME');

  assert.deepEqual(totals, { subtotal: 0.30, discount: 0.02, taxable: 0.28, tax: 0.03, cgst: 0.02, sgst: 0.01, total: 0.31 });
  assert.deepEqual(lines.map(line => [line.gstPercent, line.gross, line.discount, line.taxable, line.tax, line.cgst, line.sgst, line.net]), [
    [5, 0.10, 0.01, 0.09, 0, 0, 0, 0.09],
    [12, 0.10, 0.01, 0.09, 0.01, 0.01, 0, 0.10],
    [18, 0.10, 0, 0.10, 0.02, 0.01, 0.01, 0.12]
  ]);
});

test('reports signed differences from the legacy ledger without modifying the order', () => {
  const order = {
    id: 42, subtotal: 100, discount: 0, tax: 4, total: 104,
    items: [{ id: 1, name: 'Sample rice', hsn: '1006', price: 100, qty: 1 }]
  };
  const taxOnly = { ...order, id: 43, tax: 6, total: 105 };
  const db = { orders: [order, taxOnly] };
  const before = structuredClone(db);
  const recon = reports.getGstReconciliation(db);

  assert.equal(recon.mismatchCount, 2);
  assert.equal(recon.totalDelta, 1);
  assert.deepEqual(recon.rows.map(row => [row.orderId, row.delta, row.taxDelta, row.matched]), [
    [42, 1, 1, false], [43, 0, -1, false]
  ]);
  assert.match(invoice.render(order), /Order #42.*GST \+₹1\.00, Total \+₹1\.00/);
  assert.match(invoice.render(taxOnly), /Order #43.*GST -₹1\.00/);
  assert.deepEqual(db, before);
});

test('invoice treats saved markup as text in the title, customer and item rows', () => {
  const text = '</title><img src=x>';
  const html = invoice.render({ id: text, customer: text, items: [{ ...cases[0].items[0], name: text }] });
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;\/title&gt;&lt;img src=x&gt;/);
});
