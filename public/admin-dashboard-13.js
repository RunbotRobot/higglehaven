// #5098 slice 3: the Payouts panel, the owner's own tap to move the platform's earnings to the company bank. It shows what
// GET /api/payouts says (Stripe's available balance, what builders are owed, the cushion, the safe amount, the bank's last four)
// and a Pay out button that confirms in the page's own dialog, naming the amount and the bank, then sends the figure it showed as
// `expectedCents`. The server refuses if the figure has moved (409), so a sum the owner did not look at never leaves. A look-only
// admin sees the panel and has the button disabled (admin-dashboard-10.js disables every danger button; the server refuses it too).
// Nothing here runs on a schedule.
(function () {
  const statusLine = document.getElementById('payoutsStatusLine');
  const errLine = document.getElementById('payoutsErrLine');
  const scheduleNote = document.getElementById('payoutsScheduleNote');
  const figures = document.getElementById('payoutsFigures');
  const refreshBtn = document.getElementById('payoutsRefreshBtn');
  const payBtn = document.getElementById('payoutsPayBtn');
  const resultLine = document.getElementById('payoutsResult');
  if (!statusLine || !figures || !payBtn) return;

  const dollars = (cents) => (Number.isInteger(cents) ? window.hhFormatCents(cents) : 'unknown');
  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  async function call(path, options) {
    const response = await fetch(path, { ...options, headers: { 'content-type': 'application/json' } });
    let body = null;
    try { body = await response.json(); } catch (_) { /* no body */ }
    if (!response.ok) {
      const error = new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      error.status = response.status;
      throw error;
    }
    return body;
  }

  let overview = null;
  let token = 0;
  let busy = false;

  function showError(message) { errLine.hidden = !message; errLine.textContent = message || ''; }

  // Pay out is offered only for a figure Stripe confirmed and that is above zero; a failed balance read means nothing pays out.
  function render() {
    const o = overview;
    if (!o) { figures.innerHTML = ''; payBtn.disabled = true; scheduleNote.hidden = true; return; }
    statusLine.textContent = o.known ? 'Safe to pay out: ' + dollars(o.safeCents) : 'Stripe\'s balance could not be read, so nothing can be paid out right now.';
    figures.innerHTML = '<table><tbody>'
      + '<tr><th>Stripe available balance</th><td>' + escapeHtml(dollars(o.availableCents)) + '</td></tr>'
      + '<tr><th>Owed to builders (unredeemed higgles)</th><td>' + escapeHtml(dollars(o.owedToBuildersCents)) + '</td></tr>'
      + '<tr><th>Held for sellers (payout set-up not finished)</th><td>' + escapeHtml(dollars(o.heldForSellersCents || 0)) + '</td></tr>'
      + '<tr><th>Cushion for refunds and disputes</th><td>' + escapeHtml(dollars(o.cushionCents)) + '</td></tr>'
      + '<tr><th>Safe to pay out</th><td><strong>' + escapeHtml(dollars(o.safeCents)) + '</strong></td></tr>'
      + '<tr><th>Sales tax collected, not yet due to the state (inside the balance; you pay the state from the bank)</th><td>' + escapeHtml(dollars(o.salesTaxNotYetDueCents || 0)) + '</td></tr>'
      + '<tr><th>Company bank</th><td>' + (o.bankLast4 ? 'account ending ' + escapeHtml(o.bankLast4) : 'unknown') + '</td></tr>'
      + '</tbody></table>';
    // An automatic schedule in Stripe would pay the balance out by itself and race a payout from here, so the panel says so.
    if (o.scheduleInterval && !o.scheduleIsManual) {
      scheduleNote.hidden = false;
      scheduleNote.textContent = 'Stripe is set to pay out ' + o.scheduleInterval + ' on its own, not Manual. A payout here can race it, and the balance may be swept before builders\' redemptions or refunds are covered. Set the schedule to Manual in Stripe.';
    } else if (!o.scheduleInterval) {
      scheduleNote.hidden = false;
      scheduleNote.textContent = 'Stripe\'s payout schedule could not be read. It should be Manual.';
    } else {
      scheduleNote.hidden = true;
    }
    payBtn.disabled = busy || !o.known || !(o.safeCents > 0);
  }

  async function load() {
    const mine = ++token;
    showError('');
    statusLine.textContent = 'Loading…';
    try {
      const body = await call('/api/payouts');
      if (mine !== token) return null;
      overview = body.payout;
    } catch (error) {
      if (mine !== token) return null;
      overview = null;
      showError(error.message);
      statusLine.textContent = 'Failed to load.';
    }
    render();
    return overview;
  }

  async function payOut() {
    if (busy) return;
    busy = true; // from the first line, so a fast double click opens one dialog, not two (second read of #5106)
    resultLine.hidden = true;
    showError('');
    // Read the figure again so the amount confirmed is the one Stripe has now, not one from when the panel opened.
    const fresh = await load();
    if (!fresh || !fresh.known || !(fresh.safeCents > 0)) { busy = false; render(); return; }
    const confirmed = await window.adminConfirm({
      title: 'Pay out to the company bank',
      message: 'Pay out ' + dollars(fresh.safeCents) + ' to the bank account ending ' + (fresh.bankLast4 || 'unknown')
        + '. Stripe\'s balance is ' + dollars(fresh.availableCents) + '; ' + dollars(fresh.owedToBuildersCents) + ' stays for builders\' higgles, '
        + dollars(fresh.heldForSellersCents || 0) + ' for sellers\' held shares and '
        + dollars(fresh.cushionCents) + ' as a cushion for refunds and disputes.'
        + (fresh.scheduleIsManual ? '' : ' Stripe is not set to Manual payouts, so this can race its own schedule.'),
      confirmLabel: 'Pay out ' + dollars(fresh.safeCents),
    });
    if (!confirmed) { busy = false; render(); return; }
    payBtn.disabled = true;
    let refusal = '';
    try {
      const paid = await call('/api/payouts', { method: 'POST', body: JSON.stringify({ expectedCents: fresh.safeCents }) });
      resultLine.hidden = false;
      resultLine.textContent = dollars(paid.paidOutCents) + ' is on its way to the bank (' + (paid.status || 'pending')
        + (paid.arrivalDate ? ', arriving ' + new Date(paid.arrivalDate * 1000).toLocaleDateString() : '') + '). It is written to the admin log.';
    } catch (error) {
      // 409: the figure moved while the dialog was open; nothing was paid. Any other refusal shows Stripe's or the server's reason.
      refusal = error.status === 409 ? error.message + ' Nothing was paid out; check the new figure and press Pay out again.' : error.message;
    }
    busy = false;
    await load();
    if (refusal) showError(refusal); // load() clears the line, so the reason is shown after the new figure is in
  }

  refreshBtn.addEventListener('click', load);
  payBtn.addEventListener('click', payOut);
  // Read when the panel is first opened (admin-dashboard-1.js), like the other panels.
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels.payouts = load;
})();
