// #4651 (Disputes 3/3, part of #4648): the Disputes panel, the owner's list of Stripe disputes on orders. Open ones
// first and the soonest due date first; the server (GET /api/auth/admin-purchase-disputes) decides what is shown, and a
// look-only admin is answered by admin-dashboard-0.js with the plain refusal, so nothing here asks for it.
// Built for today's size: the newest 200 (the server says when there are more).
(function () {
  const statusLine = document.getElementById('disputesStatusLine');
  const errLine = document.getElementById('disputesErrLine');
  const tableWrap = document.getElementById('disputesTableWrap');
  const refreshBtn = document.getElementById('disputesRefreshBtn');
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
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
  }
  function evidenceText(d) {
    if (d.paidByBank) return 'Not needed';
    if (d.evidenceSent) return 'Sent';
    if (d.evidenceError) return /^sending /.test(d.evidenceError) ? 'Being sent' : 'Not sent: ' + d.evidenceError;
    if (d.outcome === 'won') return 'Not needed';
    return d.shipped || d.isDigitalGood ? 'Not sent yet' : 'Not sent; the order is not shipped';
  }

  let token = 0;
  async function load() {
    const mine = ++token;
    errLine.hidden = true;
    statusLine.textContent = 'Loading…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-purchase-disputes');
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
    const disputes = body.disputes || [];
    // #5141: a bank payment returned by the buyer's bank is final at once, so it is not one of the open ones.
    const open = disputes.filter((d) => d.outcome === 'open' && !d.paidByBank).length;
    // #5921 leaf 6: what card disputes have cost or owe higglehaven so far, read from the records.
    const ex = body.exposure || {};
    const exposureText = ex.exposureCents > 0
      ? ' · exposed ' + dollars(ex.exposureCents) + ' (' + dollars(ex.notTakenBackCents) + ' not taken back from sellers, ' + dollars(ex.waitingPutBackCents)
        + ' owed back to sellers who won, ' + dollars(ex.feesWonCents + ex.feesLostCents) + ' in Stripe fees)'
      : '';
    statusLine.textContent = disputes.length
      ? open + ' open · ' + disputes.length + ' shown' + (body.totalCount > disputes.length ? ' of ' + body.totalCount : '') + exposureText
      : 'No disputes.';
    if (!disputes.length) { tableWrap.innerHTML = ''; return; }
    tableWrap.innerHTML = '<table><thead><tr><th>Evidence due</th><th>Product</th><th>Seller</th><th>Reason</th><th>Amount</th>'
      + '<th>Outcome</th><th>Evidence</th><th>Taken from seller</th><th>Purchase id</th></tr></thead><tbody>'
      + disputes.map((d) => '<tr data-dispute-id="' + escapeHtml(d.disputeId) + '"><td>' + escapeHtml(when(d.evidenceDueBy)) + '</td><td>'
        + escapeHtml(d.productName || '') + '</td><td>' + escapeHtml(d.sellerName || '') + '</td><td>' + escapeHtml(d.reason || '')
        + '</td><td>' + escapeHtml(dollars(d.amountCents)) + '</td><td>' + escapeHtml(d.paidByBank && d.outcome === 'open' ? 'returned by the bank' : d.outcome) + '</td><td>'
        + escapeHtml(evidenceText(d)) + '</td><td>' + escapeHtml(recoveryText(d.recovery)) + '</td><td>' + escapeHtml(d.purchaseId) + '</td></tr>').join('')
      + '</tbody></table>';
  }
  // #5921 leaf 6: what this dispute took from the seller at Stripe, and what went back on a win.
  function recoveryText(r) {
    if (!r) return '';
    const taken = r.takenBackCents > 0 ? dollars(r.takenBackCents) + ' taken' : (r.state === 'nothing_to_recover' ? 'nothing to take' : 'not taken back');
    const back = r.putBackState === 'sent' ? ', ' + dollars(r.putBackCents) + ' sent back' : r.putBackState === 'waiting' ? ', sending back is waiting' : '';
    return taken + (r.state === 'partly' ? ' (part)' : '') + back;
  }

  // #5141: bank payments returned by the buyer's bank (GET /api/auth/admin-bank-returns), under the disputes in the same
  // panel and read with them. What was not taken back from a seller comes first: that is higglehaven's loss.
  const returnsStatus = document.getElementById('bankReturnsStatusLine');
  const returnsErr = document.getElementById('bankReturnsErrLine');
  const returnsWrap = document.getElementById('bankReturnsTableWrap');
  const unrecordedWrap = document.getElementById('bankReturnsUnrecordedWrap');
  const balanceLine = document.getElementById('bankReturnsBalanceLine'); // #5454
  const RECOVERY_WORDS = {
    recovered: 'Taken back at Stripe',
    partly: 'Partly taken back',
    not_recovered: 'Not taken back',
    nothing_to_recover: 'Nothing to take back',
  };
  let returnsToken = 0;
  async function loadReturns() {
    if (!returnsStatus || !returnsWrap) return;
    const mine = ++returnsToken;
    returnsErr.hidden = true;
    returnsStatus.textContent = 'Loading…';
    let body;
    try {
      const response = await fetch('/api/auth/admin-bank-returns');
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    } catch (error) {
      if (mine !== returnsToken) return;
      returnsErr.hidden = false;
      returnsErr.textContent = error.message;
      returnsStatus.textContent = 'Failed to load.';
      returnsWrap.innerHTML = '';
      unrecordedWrap.innerHTML = '';
      return;
    }
    if (mine !== returnsToken) return;
    const rows = body.returns || [];
    const waiting = body.unrecorded || [];
    const totals = body.totals || {};
    returnsStatus.textContent = totals.count
      ? totals.count + ' returned · ' + dollars(totals.returnedCents) + ' taken by banks · ' + dollars(totals.recoveredCents)
        + ' taken back from sellers · ' + dollars(totals.notRecoveredCents) + ' not taken back · ' + dollars(totals.disputeFeeCents)
        + ' in Stripe fees' + (totals.count > rows.length ? ' · ' + rows.length + ' shown' : '')
      : 'No bank payment has been returned.';
    unrecordedWrap.innerHTML = waiting.length
      ? '<p class="err">' + waiting.length + (waiting.length === 1 ? ' order has' : ' orders have')
        + ' a returned bank payment that has not been handled yet: the order still stands and the seller still has the money.'
        + ' Stripe keeps sending the notice for days; if one is still here after a day, look at it in Stripe.</p>'
        + '<table><thead><tr><th>Dispute opened</th><th>Product</th><th>Seller</th><th>Amount</th><th>Purchase id</th></tr></thead><tbody>'
        + waiting.map((w) => '<tr data-unrecorded-purchase="' + escapeHtml(w.purchaseId) + '"><td>' + escapeHtml(when(w.disputeOpenedAt))
          + '</td><td>' + escapeHtml(w.productName || '') + '</td><td>' + escapeHtml(w.sellerName || '') + '</td><td>'
          + escapeHtml(dollars(w.amountCents)) + '</td><td>' + escapeHtml(w.purchaseId) + '</td></tr>').join('')
        + '</tbody></table>'
      : '';
    // #5454: "taken back" is Stripe taking the transfer back, which it does even when the seller has been paid out: it leaves their
    // Stripe balance below zero, which only their later sales make up (their bank is not debited). So the sum standing on those
    // balances is shown next to "not taken back", and says what it is.
    if (balanceLine) {
      const balances = body.sellerBalances || {};
      const standing = balances.standingCents || 0;
      const unread = balances.unread || 0;
      balanceLine.hidden = !(standing > 0 || unread > 0);
      balanceLine.textContent = (standing > 0
        ? dollars(standing) + ' is standing on sellers\' negative Stripe balances after returns taken back from them (' + (balances.sellers || []).map((s) => (s.sellerName || 'A seller') + ' ' + dollars(s.owedCents)).join(', ')
          + '). Their later sales make it up; if they never sell again higglehaven bears it.'
        : '')
        + (unread > 0 ? (standing > 0 ? ' ' : '') + unread + (unread === 1 ? ' seller\'s balance' : ' sellers\' balances') + ' could not be read just now.' : '');
    }
    if (!rows.length) { returnsWrap.innerHTML = ''; return; }
    returnsWrap.innerHTML = '<table><thead><tr><th>Returned</th><th>Product</th><th>Seller</th><th>Taken by the bank</th>'
      + '<th>Seller\'s share</th><th>Taken back</th><th>Not taken back</th><th>Stripe fee</th><th>Outcome</th><th>Reason</th>'
      + '<th>Buyer</th><th>Paying by bank</th><th>Purchase id</th></tr></thead><tbody>'
      + rows.map((r) => '<tr data-return-purchase="' + escapeHtml(r.purchaseId) + '"><td>' + escapeHtml(when(r.returnedAt)) + '</td><td>'
        + escapeHtml(r.productName || '') + '</td><td>' + escapeHtml(r.sellerName || '') + '</td><td>' + escapeHtml(dollars(r.returnedCents))
        + '</td><td>' + escapeHtml(dollars(r.sellerShareCents)) + '</td><td>' + escapeHtml(dollars(r.recoveredCents)) + '</td><td>'
        + escapeHtml(dollars(r.notRecoveredCents)) + '</td><td>' + escapeHtml(dollars(r.disputeFeeCents)) + '</td><td>'
        + escapeHtml((RECOVERY_WORDS[r.recoveryState] || r.recoveryState)
          + (r.fundsCameBack ? '. Stripe says the money came back: nothing was restored, look at this order by hand' : ''))
        + '</td><td>' + escapeHtml(r.reason || '') + '</td><td>' + escapeHtml(r.buyerUsername || 'Account deleted') + '</td><td>'
        + (r.bankOff
          ? 'Off <button class="secondary" type="button" data-allow-bank="' + escapeHtml(r.purchaseId) + '">Turn back on</button>'
          : escapeHtml(r.settledAt ? 'On again since ' + when(r.settledAt) : ''))
        + '</td><td>' + escapeHtml(r.purchaseId) + '</td></tr>').join('')
      + '</tbody></table>';
    returnsWrap.querySelectorAll('button[data-allow-bank]').forEach((button) => {
      const row = rows.find((r) => r.purchaseId === button.dataset.allowBank);
      button.addEventListener('click', () => allowBankAgain(row, button));
    });
  }

  // The owner's tap that turns paying by bank back on for one buyer (POST /api/auth/admin-bank-returns-allow-bank). Confirmed
  // in the page's own dialog, which names the person and says what it does and does not do; a refusal is shown, never silent.
  async function allowBankAgain(row, button) {
    const confirmed = await window.adminConfirm({
      title: 'Turn paying by bank back on for ' + row.buyerUsername + '?',
      message: 'Their bank returned a payment of ' + dollars(row.returnedCents) + ' for "' + (row.productName || 'a product')
        + '". After this they are offered paying by bank again, and they are told so. It does not collect the returned payment, and the order stays cancelled.',
      confirmLabel: 'Turn back on',
    });
    if (!confirmed) return;
    button.disabled = true;
    returnsErr.hidden = true;
    try {
      const response = await fetch('/api/auth/admin-bank-returns-allow-bank', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ purchaseId: row.purchaseId }),
      });
      let body = null;
      try { body = await response.json(); } catch (_) { body = null; }
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    } catch (error) {
      returnsErr.hidden = false;
      returnsErr.textContent = error.message;
      button.disabled = false;
      return;
    }
    loadReturns();
  }

  refreshBtn.addEventListener('click', load);
  refreshBtn.addEventListener('click', loadReturns);
  // Read when the panel is first opened (admin-dashboard-1.js), not when the page opens; a look-only admin's dashboard
  // drops this entry and shows the plain note instead (admin-dashboard-10.js).
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels.disputes = () => { loadReturns(); return load(); };
})();
