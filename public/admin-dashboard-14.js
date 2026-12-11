// #5287 (slice 1): the Products panel, the owner's table of every product listing: who sells it, how many copies are placed
// and on how many lándlets, how many orders name it. Read-only here; Remove and Give to a seller are added to each row by the
// following slices. Built for today's size (about thirty listings): every row is loaded and filtered in the page; at a few
// thousand, the server must page (the server says when rows were left out).
(function () {
  const statusLine = document.getElementById('productsStatusLine');
  const errLine = document.getElementById('productsErrLine');
  const tableWrap = document.getElementById('productsTableWrap');
  const refreshBtn = document.getElementById('productsRefreshBtn');
  const filterInput = document.getElementById('productsFilterInput');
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

  let products = [];
  let meta = { totalCount: 0 };
  function draw() {
    const needle = (filterInput.value || '').trim().toLowerCase();
    const shown = products.filter((p) => !needle || (p.name + ' ' + sellerText(p) + ' ' + p.templateId).toLowerCase().includes(needle));
    statusLine.textContent = products.length
      ? shown.length + ' shown · ' + products.length + ' loaded' + (meta.totalCount > products.length ? ' of ' + meta.totalCount + ' (the rest are not shown: this table needs paging)' : '')
      : 'No products.';
    if (!shown.length) { tableWrap.innerHTML = ''; return; }
    tableWrap.innerHTML = '<table><thead><tr><th>Product</th><th>Seller</th><th>Price</th><th>Added</th><th>Placed copies</th>'
      + '<th>Lándlets</th><th>Orders</th><th>State</th></tr></thead><tbody>'
      + shown.map((p) => '<tr data-template-id="' + escapeHtml(p.templateId) + '"><td>' + escapeHtml(p.name) + '</td><td>' + escapeHtml(sellerText(p))
        + '</td><td>' + escapeHtml(dollars(p.priceCents)) + '</td><td>' + escapeHtml(when(p.createdAt)) + '</td><td>' + p.copiesPlaced
        + '</td><td>' + p.landletsPlacedOn + '</td><td>' + p.orders + '</td><td>'
        + escapeHtml([p.delistedAt ? 'Delisted' : 'Listed', p.hiddenForFlag ? 'hidden for a flag' : '', p.isTestModel ? 'testing model' : ''].filter(Boolean).join(', '))
        + '</td></tr>').join('')
      + '</tbody></table>';
  }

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
