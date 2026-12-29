'use strict';

document.getElementById('add-product').onclick = () => openCatalog();
document.getElementById('include-archived').onchange = loadProducts;

function openCatalog(id, stock) {
  const product = inventoryProducts.find(p => p.id === id);
  const dialog = document.getElementById('catalog-dialog');
  const form = document.getElementById('catalog-form');
  const error = document.getElementById('catalog-error');
  const history = document.getElementById('movement-history');
  const balance = document.getElementById('catalog-balance');
  const base = '/api/products' + (id ? '/' + id : '');
  const title = document.getElementById('catalog-title');
  title.textContent = product ? product.sku + ' · ' + product.name : 'New product';
  form.replaceChildren();
  balance.textContent = history.textContent = error.textContent = '';
  openDialog(dialog, 'screen-title');

  function save(path, data) {
    if (form.dataset.busy) return;
    form.dataset.busy = 'yes';
    post(path, data, (status, response) => {
      delete form.dataset.busy;
      if (status !== 200 && status !== 201) {
        error.textContent = status ? response.error : 'Check movement history and catalog before retrying.';
        return;
      }
      dialog.close();
      loadProducts();
      loadDashboardSummary();
    });
  }

  if (stock) {
    history.textContent = 'Loading movements…';
    get(base + '/movements', (data, status) => {
      if (!dialog.open || dialog.dataset.product !== String(id)) return;
      if (status !== 200 || !data) {
        history.textContent = 'Could not load movements.';
        return;
      }
      balance.textContent = 'Physical ' + data.stock + ' · Reserved ' + data.reserved +
        ' · Sellable ' + data.sellable + ' · Reorder at ' + product.reorderLevel;
      history.innerHTML = '<h3>Stock movements</h3>';
      if (!data.movements.length) history.append('No movements recorded yet.');
      for (const m of data.movements.reverse()) {
        const row = document.createElement('p');
        row.textContent = [m.date, m.type, 'Physical Δ ' + m.delta + ' → ' + m.stock,
          'Reserved Δ ' + m.held + ' → ' + m.reserved, m.damaged && 'Damaged units ' + m.damaged,
          m.reason, m.reference,
          m.orderId && 'Order #' + m.orderId, m.staff].filter(Boolean).join(' · ');
        history.append(row);
      }
    });
  }
  dialog.dataset.product = stock ? String(id) : '';
  if (session.role === 'cashier') return;

  function field(key, caption, type = 'text', initial = '') {
    const label = document.createElement('label');
    label.textContent = caption;
    const input = document.createElement('input');
    input.name = key;
    input.type = type;
    input.required = true;
    input.value = product?.[key] ?? initial;
    if (type === 'number') input.min = '0';
    label.append(input);
    form.append(label);
    return input;
  }

  if (stock) {
    form.innerHTML = '<label>Movement<select name="type"><option value="receipt">Supplier receipt</option>' +
      '<option value="damage">Damaged goods</option><option value="count">Physical count</option>' +
      '<option value="return">Customer return (stock only)</option></select></label>';
    const qty = field('qty', 'Units', 'number');
    field('date', 'Date', 'date', new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }));
    field('reason', 'Reason');
    field('reference', 'Reference');
    const order = field('orderId', 'Original order number', 'number');
    const select = form.elements.type;
    select.onchange = () => {
      order.disabled = order.parentNode.hidden = select.value !== 'return';
      qty.parentNode.firstChild.data = select.value === 'count' ? 'New physical total' : 'Units';
    };
    select.onchange();
  } else {
    field('sku', 'SKU');
    field('name', 'Product name');
    field('category', 'Category');
    field('hsn', 'HSN').pattern = '[0-9]{4}([0-9]{2}){0,2}';
    field('price', 'Unit price (₹)', 'number').step = '0.01';
    field('reorderLevel', 'Reorder level', 'number', 10);
    if (!id) field('openingQuantity', 'Opening quantity', 'number', 0);
    if (id) {
      const archive = document.createElement('button');
      archive.type = 'button';
      archive.className = 'btn btn-ghost';
      archive.textContent = 'Archive product';
      archive.onclick = () => {
        if (confirm('Remove this product from new checkouts?')) save(base + '/archive', {});
      };
      form.append(archive);
    }
  }
  const submit = document.createElement('button');
  submit.className = 'btn btn-primary';
  submit.textContent = stock ? 'Record movement' : 'Save product';
  form.append(submit);
  form.onsubmit = event => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    for (const key in body) if (form.elements[key].type === 'number') body[key] = Number(body[key]);
    save(base + (stock ? '/movements' : id ? '/edit' : ''), body);
  };
}
