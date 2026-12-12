// #5287: the Products panel, the owner's table of every product listing: who sells it, how many copies are placed
// and on how many lándlets, how many orders name it. Slice 2 adds Remove (tick rows, confirm in the page's own dialog naming each
// product and what goes with it); slice 3 adds Give to a seller (ask for a username, then confirm naming the product and the seller). Built for today's size (about thirty listings): every row is loaded and filtered in the page; at a few
// thousand, the server must page (the server says when rows were left out).
(function () {
  const statusLine = document.getElementById('productsStatusLine');
  const errLine = document.getElementById('productsErrLine');
  const tableWrap = document.getElementById('productsTableWrap');
  const refreshBtn = document.getElementById('productsRefreshBtn');
  const filterInput = document.getElementById('productsFilterInput');
  const removeBtn = document.getElementById('productsRemoveBtn');
  const resultLine = document.getElementById('productsResultLine');
  const selected = new Set();
  if (!statusLine || !tableWrap) return;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  function dollars(cents) {
    return Number.isInteger(cents) ? window.hhFormatCents(cents) : '';
  }
  function when(iso) {
    const date = iso ? new Date(iso) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : '';
  }
  // The words for a seller who is not a username: the honest reason, never a bare id alone.
  function sellerText(p) {
    if (p.sellerState === 'account') return p.sellerLabel;
    if (p.sellerState === 'none') return 'No seller';
    if (p.sellerState === 'no_row') return 'Seller removed (' + p.sellerLabel + ')';
    return 'Seller has no account (' + p.sellerLabel + ')';
  }

  // #5322: the columns, each with the kind the shared compare (admin-tables.js) sorts it by. A tap on a heading sorts by it, a
  // second tap reverses; text starts A to Z, numbers and dates start largest and newest first, like the Users table.
  const stateText = (p) => [p.delistedAt ? 'Delisted' : 'Listed', p.hiddenForFlag ? 'hidden for a flag' : '', p.isTestModel ? 'testing model' : ''].filter(Boolean).join(', ');
  const COLUMNS = [
    { key: 'name', label: 'Product', kind: 'text', get: (p) => p.name },
    { key: 'seller', label: 'Seller', kind: 'text', get: sellerText },
    { key: 'priceCents', label: 'Price', kind: 'money', get: (p) => p.priceCents },
    { key: 'createdAt', label: 'Added', kind: 'date', get: (p) => p.createdAt },
    { key: 'copiesPlaced', label: 'Placed copies', kind: 'number', get: (p) => p.copiesPlaced },
    { key: 'landletsPlacedOn', label: 'Lándlets', kind: 'number', get: (p) => p.landletsPlacedOn },
    { key: 'orders', label: 'Orders', kind: 'number', get: (p) => p.orders },
    { key: 'state', label: 'State', kind: 'text', get: stateText },
  ];
  let sort = { key: 'createdAt', dir: 'desc' };

  let products = [];
  let meta = { totalCount: 0 };
  function draw() {
    const needle = (filterInput.value || '').trim().toLowerCase();
    const shown = products.filter((p) => !needle || (p.name + ' ' + sellerText(p) + ' ' + p.templateId).toLowerCase().includes(needle));
    statusLine.textContent = products.length
      ? shown.length + ' shown · ' + products.length + ' loaded' + (meta.totalCount > products.length ? ' of ' + meta.totalCount + ' (the rest are not shown: this table needs paging)' : '')
      : 'No products.';
    if (!shown.length) { tableWrap.innerHTML = ''; return; }
    const col = COLUMNS.find((c) => c.key === sort.key) || COLUMNS[0];
    const dir = sort.dir === 'asc' ? 1 : -1;
    // A stable order: equal values keep the order the server sent (newest first).
    const ordered = shown.map((p, i) => ({ p, i })).sort((a, b) => dir * window.adminCompareValues(col.kind, col.get(a.p), col.get(b.p)) || a.i - b.i).map((x) => x.p);
    const head = COLUMNS.map((c) => '<th scope="col"' + (c.key === sort.key ? ' aria-sort="' + (sort.dir === 'asc' ? 'ascending' : 'descending') + '"' : '') + '>'
      + '<button type="button" class="admin-sort" data-sort="' + c.key + '">' + escapeHtml(c.label) + (c.key === sort.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '') + '</button></th>').join('');
    tableWrap.innerHTML = '<table><thead><tr><th><span class="visually-hidden">Choose</span></th>' + head + '<th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>'
      + ordered.map((p) => '<tr data-template-id="' + escapeHtml(p.templateId) + '"><td>' + (p.delistedAt ? '' : '<input type="checkbox" class="products-pick" aria-label="Choose ' + escapeHtml(p.name) + '"' + (selected.has(p.templateId) ? ' checked' : '') + ' />') + '</td><td>' + escapeHtml(p.name) + '</td><td>' + escapeHtml(sellerText(p))
        + '</td><td>' + escapeHtml(dollars(p.priceCents)) + '</td><td>' + escapeHtml(when(p.createdAt)) + '</td><td>' + p.copiesPlaced
        + '</td><td>' + p.landletsPlacedOn + '</td><td>' + p.orders + '</td><td>' + escapeHtml(stateText(p))
        + '</td><td>' + (p.delistedAt ? '' : '<button class="secondary products-give" type="button">Give to a seller</button>') + '</td></tr>').join('')
      + '</tbody></table>';
    syncRemoveButton();
  }

  function syncRemoveButton() {
    removeBtn.disabled = selected.size === 0;
    removeBtn.textContent = selected.size ? 'Remove selected (' + selected.size + ')' : 'Remove selected';
  }
  tableWrap.addEventListener('change', (event) => {
    const box = event.target.closest && event.target.closest('.products-pick');
    if (!box) return;
    const id = box.closest('tr').dataset.templateId;
    if (box.checked) selected.add(id); else selected.delete(id);
    syncRemoveButton();
  });

  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  // What the confirmation says for each product, from the rows already on screen: its name, and what goes with it.
  function describe(p) {
    const copies = p.copiesPlaced ? ' (' + (p.copiesPlaced === 1 ? '1 placed copy' : p.copiesPlaced + ' placed copies') + ' on ' + plural(p.landletsPlacedOn, 'lándlet') + ' come off)' : '';
    return '"' + p.name + '"' + copies;
  }
  async function removeSelected() {
    const chosen = products.filter((p) => selected.has(p.templateId));
    if (!chosen.length) return;
    const placed = chosen.reduce((n, p) => n + p.copiesPlaced, 0);
    const message = 'Remove ' + chosen.map(describe).join('; ') + '. '
      + (placed ? 'Each lándlet owner is told once, and the removed products stay listed under Removed products for them. ' : '')
      + 'A product an order, a purchase or a saved layout still names is delisted instead of deleted, so those keep working. This cannot be undone from here.';
    const ok = await window.adminConfirm({ title: chosen.length === 1 ? 'Remove this product?' : 'Remove ' + chosen.length + ' products?', message, confirmLabel: 'Remove' });
    if (!ok) return;
    removeBtn.disabled = true;
    resultLine.textContent = 'Removing…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-products-remove', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ templateIds: chosen.map((p) => p.templateId) }) });
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    } catch (error) {
      resultLine.textContent = 'Not removed: ' + error.message;
      syncRemoveButton();
      return;
    }
    const deleted = body.removed.filter((r) => r.outcome === 'deleted').length;
    const delisted = body.removed.filter((r) => r.outcome === 'delisted').length;
    resultLine.textContent = 'Removed ' + deleted + ' and delisted ' + delisted + (body.buildersNotified ? '; ' + plural(body.buildersNotified, 'lándlet owner') + ' told' : '') + '.';
    selected.clear();
    await load();
  }
  removeBtn.addEventListener('click', removeSelected);

  // Ask for a username in the page's own dialog (a browser prompt can be suppressed on a phone and read as a cancel).
  function askUsername(productName, isTestModel) {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'confirm-dialog admin-confirm-dialog';
      dialog.setAttribute('role', 'dialog');
      const form = document.createElement('form');
      form.method = 'dialog';
      const heading = document.createElement('h3');
      heading.textContent = 'Give "' + productName + '" to a seller';
      const label = document.createElement('label');
      label.textContent = 'Seller username ';
      const input = document.createElement('input');
      input.className = 'products-give-username';
      input.autocomplete = 'off';
      label.append(input);
      // A product carrying the testing mark cannot be bought, whoever sells it: offer to clear it in the same step (ticked).
      let markBox = null;
      let markLabel = null;
      if (isTestModel) {
        markLabel = document.createElement('label');
        markBox = document.createElement('input');
        markBox.type = 'checkbox';
        markBox.checked = true;
        markBox.className = 'products-give-clear-mark';
        markLabel.append(markBox, document.createTextNode(' Also clear its testing mark (a product with the mark cannot be bought)'));
      }
      const toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = 'Cancel';
      const next = document.createElement('button');
      next.type = 'submit';
      next.textContent = 'Next';
      toolbar.append(cancel, next);
      form.append(heading, label);
      if (markLabel) form.append(markLabel);
      form.append(toolbar);
      dialog.append(form);
      document.body.append(dialog);
      let answer = null;
      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', () => { answer = { username: input.value.trim(), clearTestMark: !!(markBox && markBox.checked) }; });
      dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
      dialog.showModal();
      input.focus();
    });
  }
  async function giveTo(p) {
    const answer = await askUsername(p.name, p.isTestModel);
    if (!answer || !answer.username) return;
    const username = answer.username;
    const clearTestMark = answer.clearTestMark;
    const ok = await window.adminConfirm({
      title: 'Give this product to ' + username + '?',
      message: 'Give "' + p.name + '" to the seller ' + username + '. They will be able to price, sell and edit it. Copies already placed on lándlets do not change, and past orders keep the seller they were made with.'
        + (clearTestMark ? ' Its testing mark is cleared too, so it can be bought once it is priced and the seller has finished payout set-up.' : ''),
      confirmLabel: 'Give',
    });
    if (!ok) return;
    resultLine.textContent = 'Giving…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-products-give', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ templateId: p.templateId, sellerUsername: username, clearTestMark }) });
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    } catch (error) {
      resultLine.textContent = 'Not given: ' + error.message;
      return;
    }
    resultLine.textContent = body.outcome === 'unchanged'
      ? '"' + body.name + '" already belongs to ' + body.sellerUsername + '.'
      : 'Gave "' + body.name + '" to ' + body.sellerUsername + (body.clearedTestMark ? ' and cleared its testing mark.' : '.');
    await load();
  }
  tableWrap.addEventListener('click', (event) => {
    const sortButton = event.target.closest && event.target.closest('.admin-sort');
    if (!sortButton) return;
    const key = sortButton.dataset.sort;
    const col = COLUMNS.find((c) => c.key === key);
    sort = sort.key === key
      ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: col.kind === 'text' ? 'asc' : 'desc' };
    draw();
  });
  tableWrap.addEventListener('click', (event) => {
    const button = event.target.closest && event.target.closest('.products-give');
    if (!button) return;
    const id = button.closest('tr').dataset.templateId;
    const p = products.find((row) => row.templateId === id);
    if (p) giveTo(p);
  });

  let token = 0;
  async function load() {
    const mine = ++token;
    errLine.hidden = true;
    statusLine.textContent = 'Loading…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-products');
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    } catch (error) {
      if (mine !== token) return;
      errLine.hidden = false;
      errLine.textContent = error.message;
      statusLine.textContent = 'Failed to load.';
      tableWrap.innerHTML = '';
      return;
    }
    if (mine !== token) return;
    products = body.products || [];
    meta = { totalCount: body.totalCount || products.length };
    draw();
  }

  refreshBtn.addEventListener('click', load);
  filterInput.addEventListener('input', draw);
  // Read when the panel is first opened (admin-dashboard-1.js), not when the page opens.
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels.products = load;
})();
