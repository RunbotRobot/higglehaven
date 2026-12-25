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

  // `marks` (optional): one entry per row, true for a row to draw marked (#5745: a state at half of its sales tax threshold or more).
  function table(headers, rows, marks) {
    if (!rows.length) return '<p class="sub">Nothing in this window.</p>';
    return '<table><thead><tr>' + headers.map((h) => '<th>' + escapeHtml(h) + '</th>').join('') + '</tr></thead><tbody>'
      + rows.map((row, i) => '<tr' + (marks && marks[i] ? ' class="near-threshold"' : '') + '>' + row.map((cell) => '<td>' + escapeHtml(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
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
  // #5745: a state's threshold and how far its own measuring period has got, from the same figures the daily email reads.
  function thresholdCells(found) {
    if (!found) return ['', ''];
    const test = (found.thresholdDollars ? dollars(found.thresholdDollars * 100) : '') + (found.transactions ? (found.thresholdDollars ? (found.transactionsMode === 'and' ? ' and ' : ' or ') : '') + found.transactions + ' sales' : '');
    return [test + ' (' + found.windowLabel + ': ' + dollars(found.salesCents) + ', ' + found.orders + ' order' + (found.orders === 1 ? '' : 's') + ')' + (found.verified ? '' : ', not verified'), Math.round(found.bps / 100) + '%'];
  }
  let stateMarks = [];
  function stateRows(report, thresholds) {
    const byCode = new Map((thresholds || []).map((p) => [p.code, p]));
    stateMarks = [];
    const rows = (report.rows || []).map((r) => {
      const found = byCode.get(r.destination);
      stateMarks.push(Boolean(found && found.level >= 50));
      return [
        r.destination + (r.typedValues && r.typedValues.length ? ' (typed: ' + r.typedValues.join(', ') + ')' : ''), r.orders, dollars(r.salesCents), r.refundedOrders, dollars(r.refundedCents), ...thresholdCells(found),
      ];
    });
    const t = report.totals;
    if (rows.length && t) { rows.push(['Total', t.orders, dollars(t.salesCents), t.refundedOrders, dollars(t.refundedCents), '', '']); stateMarks.push(false); }
    return rows;
  }
  const STATE_HEADERS = ['Destination', 'Orders', 'Sales', 'Orders refunded', 'Refunded', 'Threshold for a marketplace', 'Share of it'];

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
    // The report and the sales by state are financial, so they are for a full admin; a look-only account is told so in the dashboard's
    // own words, without a request the server would refuse (it had read "Failed to load. Admin access required", a fault's words for
    // something that is not a fault). "Ask the state now" below is open to both.
    if ((await window.__adminRole) === 'viewer') {
      if (mine !== token) return;
      statusLine.textContent = window.__adminNotShown;
      taxWrap.innerHTML = '';
      stateWrap.innerHTML = '';
      stateYearWrap.innerHTML = '';
      return;
    }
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
    const rollingRows = stateRows(states.rolling12Months || {}, states.stateThresholds);
    stateWrap.innerHTML = table(STATE_HEADERS, rollingRows, stateMarks);
    const yearRows = stateRows(states.calendarYear || {}, states.stateThresholds);
    stateYearWrap.innerHTML = table(STATE_HEADERS, yearRows, stateMarks);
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
  // #5617: "Ask the state now". Whether the state's rate lookup answers this site, in one sentence. Read-only; a look-only admin may ask.
  const stateCheckBtn = document.getElementById('salesTaxStateCheckBtn');
  const stateCheckLine = document.getElementById('salesTaxStateCheckLine');
  const STATE_CHECK_WHY = { timeout: 'it did not reply within two seconds', unreadable: 'its reply could not be read', unplaced: 'it no longer knows the address asked for', error: 'the request could not be made' };
  function stateCheckSentence(body) {
    const where = body.address ? body.address.line1 + ', ' + body.address.city : 'the address asked for';
    if (body.answered) {
      return 'The state answered in ' + body.ms + ' ms' + (body.tries > 1 ? ' (on the second try)' : '') + ': for ' + where + ', location code ' + body.locationCode + ', rate ' + percent(body.rateBps) + '.'
        + (body.salesTaxOn ? '' : ' Sales tax is off, so nothing is being charged.');
    }
    const why = STATE_CHECK_WHY[body.why] || (/^http_\d+$/.test(body.why || '') ? 'it answered with an error (' + body.why.slice(5) + ')' : 'no answer came back');
    return 'The state did not answer from here: ' + why + ', tried ' + (body.tries === 1 ? 'once' : 'twice') + '. '
      + (body.salesTaxOn ? 'A sale to a Washington address is refused until it answers, unless that address was answered earlier this quarter.' : 'With sales tax on, a sale to a Washington address would be refused until it answers.');
  }
  window.hhSalesTaxStateCheckSentence = stateCheckSentence; // for the page's own test
  if (stateCheckBtn && stateCheckLine) {
    stateCheckBtn.addEventListener('click', async () => {
      stateCheckBtn.disabled = true;
      stateCheckLine.textContent = 'Asking the state…';
      try {
        const res = await fetch('/api/auth/admin-sales-tax-state-check', { credentials: 'same-origin' });
        const body = await res.json().catch(() => null);
        if (res.status === 429) stateCheckLine.textContent = (body && body.error) || 'That is enough asks for now. Try again in a few minutes.';
        else if (!res.ok || !body) stateCheckLine.textContent = 'Could not ask (' + res.status + ').';
        else stateCheckLine.textContent = stateCheckSentence(body);
      } catch (error) {
        stateCheckLine.textContent = 'Could not ask: the request did not reach this site.';
      } finally {
        stateCheckBtn.disabled = false;
      }
    });
  }
})();
