// #5117 (Washington sales tax 9/9, part of #1402): the Sales tax panel, the owner's two reports. The quarter's tax collected and returned per
// location code (what the return is filled in from), and sales by destination state for the last twelve months and the calendar year (when a
// state's threshold is near). Each has a CSV download. Both endpoints are full-admin only; the panel only draws what they answer.
// Built for today's size: one quarter of rows per request, drawn whole.
(function () {
  const statusLine = document.getElementById('salesTaxStatusLine');
  const errLine = document.getElementById('salesTaxErrLine');
  const quarterSelect = document.getElementById('salesTaxQuarterSelect');
  const refreshBtn = document.getElementById('salesTaxRefreshBtn');
  const taxWrap = document.getElementById('salesTaxTableWrap');
  const taxCsv = document.getElementById('salesTaxCsvLink');
  const stateWrap = document.getElementById('salesByStateWrap');
  const stateYearWrap = document.getElementById('salesByStateYearWrap');
  const stateCsv = document.getElementById('salesByStateCsvLink');
  const stateYearCsv = document.getElementById('salesByStateYearCsvLink');
  const noteLine = document.getElementById('salesTaxNote');
  if (!statusLine || !taxWrap || !quarterSelect) return;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const dollars = (cents) => (Number.isInteger(cents) ? window.hhFormatCents(cents) : '');
  // A rate in basis points as a percentage with two places (1055 -> 10.55%, 890 -> 8.90%); not money, so not hhFormatCents.
  const PERCENT = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const percent = (bps) => PERCENT.format(bps / 10000);

  // The current quarter and the seven before it, newest first (UTC, the same cut the report makes).
  function quarterNames(now) {
    const out = [];
    let year = now.getUTCFullYear();
    let q = Math.floor(now.getUTCMonth() / 3) + 1;
    for (let i = 0; i < 8; i += 1) {
      out.push(year + 'Q' + q);
      q -= 1;
      if (q === 0) { q = 4; year -= 1; }
    }
    return out;
  }
  quarterSelect.innerHTML = quarterNames(new Date()).map((name) => '<option value="' + name + '">' + name + '</option>').join('');

  function table(headers, rows) {
    if (!rows.length) return '<p class="sub">Nothing in this window.</p>';
    return '<table><thead><tr>' + headers.map((h) => '<th>' + escapeHtml(h) + '</th>').join('') + '</tr></thead><tbody>'
      + rows.map((row) => '<tr>' + row.map((cell) => '<td>' + escapeHtml(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
  }

  function drawTax(body) {
    const rows = (body.rows || []).map((r) => [
      r.locationCode == null ? '' : r.locationCode, percent(r.rateBps), r.orders, dollars(r.taxableSalesCents), dollars(r.taxCollectedCents),
      r.refundedOrders, dollars(r.taxRefundedCents), dollars(r.netTaxCents),
    ]);
    const t = body.totals;
    if (rows.length && t) rows.push(['Total', '', t.orders, dollars(t.taxableSalesCents), dollars(t.taxCollectedCents), t.refundedOrders, dollars(t.taxRefundedCents), dollars(t.netTaxCents)]);
    taxWrap.innerHTML = table(['Location code', 'Rate', 'Orders', 'Taxable sales', 'Tax collected', 'Orders refunded', 'Tax refunded', 'Net tax to remit'], rows);
  }
  function stateRows(report) {
    const rows = (report.rows || []).map((r) => [
      r.destination + (r.typedValues && r.typedValues.length ? ' (typed: ' + r.typedValues.join(', ') + ')' : ''), r.orders, dollars(r.salesCents), r.refundedOrders, dollars(r.refundedCents),
    ]);
    const t = report.totals;
    if (rows.length && t) rows.push(['Total', t.orders, dollars(t.salesCents), t.refundedOrders, dollars(t.refundedCents)]);
    return rows;
  }
  const STATE_HEADERS = ['Destination', 'Orders', 'Sales', 'Orders refunded', 'Refunded'];

  async function getJson(url) {
    const response = await fetch(url);
    let body = null;
    try { body = await response.json(); } catch (_) { body = null; }
    if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    return body;
  }

  let token = 0;
  async function load() {
    const mine = ++token;
    const quarter = quarterSelect.value;
    errLine.hidden = true;
    statusLine.textContent = 'Loading…';
    taxCsv.href = '/api/auth/admin-sales-tax-report?quarter=' + encodeURIComponent(quarter) + '&format=csv';
    stateCsv.href = '/api/auth/admin-sales-by-state?format=csv';
    stateYearCsv.href = '/api/auth/admin-sales-by-state?format=csv&window=year';
    let tax;
    let states;
    try {
      [tax, states] = await Promise.all([
        getJson('/api/auth/admin-sales-tax-report?quarter=' + encodeURIComponent(quarter)),
        getJson('/api/auth/admin-sales-by-state'),
      ]);
    } catch (error) {
      if (mine !== token) return;
      errLine.hidden = false;
      errLine.textContent = error.message;
      statusLine.textContent = 'Failed to load.';
      taxWrap.innerHTML = '';
      stateWrap.innerHTML = '';
      stateYearWrap.innerHTML = '';
      return;
    }
    if (mine !== token) return;
    drawTax(tax);
    stateWrap.innerHTML = table(STATE_HEADERS, stateRows(states.rolling12Months || {}));
    stateYearWrap.innerHTML = table(STATE_HEADERS, stateRows(states.calendarYear || {}));
    const year = states.windows && states.windows.calendarYear ? states.windows.calendarYear.year : '';
    document.getElementById('salesByStateYearHeading').textContent = 'Calendar year ' + year;
    noteLine.textContent = (tax.note || '') + ' ' + (states.note || '');
    statusLine.textContent = 'Quarter ' + tax.quarter + ': ' + (tax.totals ? tax.totals.orders : 0) + ' taxed order(s).';
  }

  refreshBtn.addEventListener('click', load);
  quarterSelect.addEventListener('change', load);
  // Read when the panel is first opened (admin-dashboard-1.js), not when the page opens.
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels['sales-tax'] = load;
})();
