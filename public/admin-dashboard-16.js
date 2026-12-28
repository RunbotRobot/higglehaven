// #5905 (slice 2): the Orders panel, the owner's place to find an order and see where every dollar of it went. The list is
// GET /api/auth/admin-orders?q= (the newest orders, found by order code, product, seller or buyer username), a tap on a row opens
// GET /api/auth/admin-order?id= (one order's breakdown in dollars). Nothing here changes anything, so a look-only admin has it whole.
// Built for today's size: the server returns the newest 200 that match and says how many matched; past a few thousand orders the
// list must be paged by created_at (worker/lib/admin-orders.js), and the status line says so when rows were left out.
(function () {
  const statusLine = document.getElementById('ordersStatusLine');
  const errLine = document.getElementById('ordersErrLine');
  const tableWrap = document.getElementById('ordersTableWrap');
  const detailWrap = document.getElementById('ordersDetail');
  const searchInput = document.getElementById('ordersSearchInput');
  const searchBtn = document.getElementById('ordersSearchBtn');
  const refreshBtn = document.getElementById('ordersRefreshBtn');
  const sellerGoneInput = document.getElementById('ordersSellerGoneInput');
  if (!statusLine || !tableWrap || !detailWrap) return;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  const dollars = (cents) => (Number.isInteger(cents) ? window.hhFormatCents(cents) : '');
  function when(iso) {
    const date = iso ? new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso)) ? '' : 'Z')) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
  }

  const COLUMNS = [
    { key: 'createdAt', label: 'When', kind: 'date', get: (o) => o.createdAt, cell: (o) => escapeHtml(when(o.createdAt)) },
    { key: 'orderCode', label: 'Order', kind: 'text', get: (o) => o.orderCode || o.purchaseId, cell: (o) => escapeHtml(o.orderCode || o.purchaseId) },
    { key: 'product', label: 'Product', kind: 'text', get: (o) => o.product || '', cell: (o) => escapeHtml(o.product || '') },
    { key: 'seller', label: 'Seller', kind: 'text', get: (o) => o.seller || '', cell: (o) => escapeHtml(o.seller || '') },
    { key: 'buyer', label: 'Buyer', kind: 'text', get: (o) => o.buyer || '', cell: (o) => escapeHtml(o.buyer || '') },
    { key: 'priceCents', label: 'Price', kind: 'money', get: (o) => o.priceCents, cell: (o) => escapeHtml(dollars(o.priceCents)) },
    { key: 'chargedCents', label: 'Charged', kind: 'money', get: (o) => o.chargedCents, cell: (o) => escapeHtml(dollars(o.chargedCents)) },
    { key: 'state', label: 'State', kind: 'text', get: (o) => (o.states || []).join(', '), cell: (o) => escapeHtml((o.states || []).join(', ')) },
  ];
  let sort = { key: 'createdAt', dir: 'desc' };
  let orders = [];
  let meta = { totalCount: 0, limit: 0, q: '' };
  let openId = null;

  function draw() {
    const rows = orders.length;
    statusLine.textContent = rows
      ? rows + ' shown' + (meta.totalCount > rows ? ' of ' + meta.totalCount + (meta.q ? ' that match' : '') + ' (the newest ' + meta.limit + '; narrow the search to find an older one: this table needs paging)' : '')
        + (meta.q ? ' · matching "' + meta.q + '"' : '')
      : (meta.q ? 'No order matches "' + meta.q + '".' : 'No orders yet.');
    if (!rows) { tableWrap.innerHTML = ''; return; }
    const col = COLUMNS.find((c) => c.key === sort.key) || COLUMNS[0];
    const dir = sort.dir === 'asc' ? 1 : -1;
    const ordered = orders.map((o, i) => ({ o, i })).sort((a, b) => dir * window.adminCompareValues(col.kind, col.get(a.o), col.get(b.o)) || a.i - b.i).map((x) => x.o);
    const head = COLUMNS.map((c) => '<th scope="col"' + (c.key === sort.key ? ' aria-sort="' + (sort.dir === 'asc' ? 'ascending' : 'descending') + '"' : '') + '>'
      + '<button type="button" class="admin-sort" data-sort="' + c.key + '">' + escapeHtml(c.label) + (c.key === sort.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '') + '</button></th>').join('');
    tableWrap.innerHTML = '<table><thead><tr>' + head + '<th><span class="visually-hidden">Open</span></th></tr></thead><tbody>'
      + ordered.map((o) => '<tr data-order-id="' + escapeHtml(o.purchaseId) + '"' + (o.purchaseId === openId ? ' class="selected"' : '') + '>'
        + COLUMNS.map((c) => '<td>' + c.cell(o) + '</td>').join('')
        + '<td><button class="secondary orders-open" type="button">Breakdown</button></td></tr>').join('')
      + '</tbody></table>';
  }

  tableWrap.addEventListener('click', (event) => {
    const sortBtn = event.target.closest && event.target.closest('.admin-sort');
    if (sortBtn) {
      const key = sortBtn.dataset.sort;
      const kind = (COLUMNS.find((c) => c.key === key) || {}).kind;
      sort = sort.key === key
        ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: kind === 'text' ? 'asc' : 'desc' };
      draw();
      return;
    }
    const open = event.target.closest && event.target.closest('.orders-open');
    if (!open) return;
    const row = open.closest('tr');
    if (row && row.dataset.orderId) openOrder(row.dataset.orderId);
  });

  // One order's breakdown, every line labelled, in the order of the page's own sections. `worked out` marks a figure the refund's own
  // functions work out (not a column of the order), so a line that is not stored says so.
  function linesTable(lines) {
    return '<table class="orders-lines"><tbody>' + (lines || []).map((l) => '<tr><th scope="row">' + escapeHtml(l.label)
      + (l.source === 'worked_out' ? ' <span class="sub">(worked out)</span>' : '') + '</th><td>' + escapeHtml(dollars(l.cents)) + '</td></tr>').join('') + '</tbody></table>';
  }
  function renderOrder(o) {
    const parts = [];
    parts.push('<h3>' + escapeHtml(o.product || 'Order') + ' · ' + escapeHtml(o.orderCode || o.purchaseId) + '</h3>');
    parts.push('<p class="sub">' + escapeHtml([when(o.createdAt), o.seller ? 'seller ' + o.seller : '', o.buyer ? 'buyer ' + o.buyer : '', o.method ? 'paid by ' + o.method : '', o.quantity > 1 ? o.quantity + ' of them' : ''].filter(Boolean).join(' · ')) + '</p>');
    parts.push('<p class="sub">' + escapeHtml((o.states || []).join(' · ')) + '</p>');
    parts.push('<h4>What the buyer paid</h4>' + linesTable(o.paid && o.paid.lines)
      + '<p><strong>Charged: ' + escapeHtml(dollars(o.paid && o.paid.chargedCents)) + '</strong></p>');
    parts.push('<h4>Where the price went</h4>' + linesTable(o.shares && o.shares.lines)
      + '<p class="sub">' + (o.shares && o.shares.addUp ? 'These add up to the price.' : 'These do not add up to the price: look at this order.') + '</p>');
    if (o.refund) {
      parts.push('<h4>Refund' + (o.refund.refundedAt ? ' · ' + escapeHtml(when(o.refund.refundedAt)) : '') + '</h4>' + linesTable(o.refund.lines));
    }
    // #5905 slice 2b: the refund and ship actions of the old Purchases (admin fallback) panel, for an order whose seller deleted their account.
    if (o.actions) {
      parts.push('<h4>This order\'s seller deleted their account</h4><p class="sub">Their own refund and shipping screen is gone, so an admin does both here.</p>'
        + '<div class="toolbar"><button class="danger orders-act" type="button" data-action="refund" data-id="' + escapeHtml(o.purchaseId) + '"' + (o.actions.refund ? '' : ' disabled') + '>Refund</button>'
        + '<button class="secondary orders-act" type="button" data-action="mark-shipped" data-id="' + escapeHtml(o.purchaseId) + '"' + (o.actions.markShipped ? '' : ' disabled') + '>Mark shipped</button>'
        + '<span class="row-status" id="ordersActionStatus" role="status"></span></div>');
    }
    if (o.stripeRefundedCents) parts.push('<p class="sub">The payment provider records ' + escapeHtml(dollars(o.stripeRefundedCents)) + ' refunded in total.</p>');
    detailWrap.innerHTML = parts.join('');
    detailWrap.hidden = false;
  }

  detailWrap.addEventListener('click', async (event) => {
    const btn = event.target.closest && event.target.closest('.orders-act');
    if (!btn || btn.disabled) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    const statusEl = document.getElementById('ordersActionStatus');
    // #2081: a refund is a real, unconditional payment-provider refund, so it is confirmed first, in the app's own dialog.
    if (action === 'refund' && !(await window.adminConfirm({ title: 'Refund purchase', message: 'Refund purchase ' + id + '? This cannot be undone.', confirmLabel: 'Refund purchase' }))) return;
    statusEl.classList.remove('error');
    statusEl.textContent = 'Working…';
    try {
      const response = await fetch('/api/purchases/' + encodeURIComponent(id) + '/' + action, { method: 'POST', headers: { 'content-type': 'application/json' } });
      let body = null;
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      await openOrder(id);
      const again = document.getElementById('ordersActionStatus');
      if (again) again.textContent = action === 'refund' ? 'Refunded.' : 'Marked shipped.';
      load();
    } catch (error) {
      statusEl.classList.add('error');
      statusEl.textContent = error.message;
    }
  });

  let openToken = 0;
  async function openOrder(id) {
    const mine = ++openToken;
    openId = id;
    draw();
    detailWrap.hidden = false;
    detailWrap.textContent = 'Loading…';
    try {
      const response = await fetch('/api/auth/admin-order?id=' + encodeURIComponent(id));
      let body = null;
      try { body = await response.json(); } catch (_) { body = null; }
      if (mine !== openToken) return;
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      renderOrder(body);
      detailWrap.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (mine !== openToken) return;
      detailWrap.textContent = error.message;
    }
  }

  let token = 0;
  async function load() {
    const mine = ++token;
    const q = (searchInput.value || '').trim();
    const goneOnly = !!(sellerGoneInput && sellerGoneInput.checked);
    errLine.hidden = true;
    statusLine.textContent = 'Loading…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-orders' + (q || goneOnly ? '?' + [q ? 'q=' + encodeURIComponent(q) : '', goneOnly ? 'sellerGone=1' : ''].filter(Boolean).join('&') : ''));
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
    orders = body.orders || [];
    meta = { totalCount: body.totalCount || orders.length, limit: body.limit || orders.length, q };
    draw();
  }

  if (sellerGoneInput) sellerGoneInput.addEventListener('change', load);
  searchBtn.addEventListener('click', load);
  refreshBtn.addEventListener('click', load);
  searchInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') load(); });
  // Read when the panel is first opened (admin-dashboard-1.js), not when the page opens.
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels.orders = load;
})();
