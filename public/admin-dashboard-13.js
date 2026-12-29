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
      + '<tr><th>Stripe available balance</th><td>' + escapeHtml(dollars(o.stripeAvailableCents != null ? o.stripeAvailableCents : o.availableCents)) + '</td></tr>'
      // #5926: Stripe counts a negative pending balance against what a Transfer or a payout can draw, so it is shown and taken off.
      + (o.owedPendingCents > 0 ? '<tr><th>Owed from a negative pending balance (Stripe takes it off what can be drawn)</th><td>' + escapeHtml(dollars(-o.owedPendingCents)) + '</td></tr>'
        + '<tr><th>Can be drawn</th><td>' + escapeHtml(dollars(o.availableCents)) + '</td></tr>' : '')
      + '<tr><th>Owed to builders (unredeemed higgles)</th><td>' + escapeHtml(dollars(o.owedToBuildersCents)) + '</td></tr>'
      + '<tr><th>Held for sellers (payout set-up not finished)</th><td>' + escapeHtml(dollars(o.heldForSellersCents || 0)) + '</td></tr>'
      + '<tr><th>Cushion for refunds and disputes</th><td>' + escapeHtml(dollars(o.cushionCents)) + '</td></tr>'
      // #5815: only while tabs are on under the price model; nothing is kept back otherwise, so no row.
      + (o.tabFloatCents > 0 ? '<tr><th>Kept for paying tab sellers at the sale</th><td>' + escapeHtml(dollars(o.tabFloatCents)) + '</td></tr>' : '')
      // #5910: only once a payout has cost a charge; nothing is kept back before that, so no row.
      + (o.providerFeesCents > 0 ? '<tr><th>Kept for the payment provider\'s charges on payouts sent this month and last (until it bills them)</th><td>' + escapeHtml(dollars(o.providerFeesCents)) + '</td></tr>' : '')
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
        + '. Stripe\'s balance that can be drawn is ' + dollars(fresh.availableCents)
        + (fresh.owedPendingCents > 0 ? ' (after ' + dollars(fresh.owedPendingCents) + ' of negative pending balance)' : '') + '; ' + dollars(fresh.owedToBuildersCents) + ' stays for builders\' higgles, '
        + dollars(fresh.heldForSellersCents || 0) + ' for sellers\' held shares and '
        + dollars(fresh.cushionCents) + ' as a cushion for refunds and disputes.'
        + (fresh.providerFeesCents > 0 ? ' ' + dollars(fresh.providerFeesCents) + ' stays for the payment provider\'s charges on payouts, until it bills them.' : '')
        + (fresh.tabFloatCents > 0 ? ' ' + dollars(fresh.tabFloatCents) + ' more stays for paying tab sellers at the sale.' : '')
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

  // #5272: money held for sellers who have not finished payout set-up (GET /api/auth/admin-held-sales), under the figures and read
  // with them. It is sellers' money, so a look-only account is not shown it (admin-dashboard-0.js answers with the plain note,
  // which is shown as the status and not as an error). Nothing here changes anything.
  const heldRules = document.getElementById('heldSalesRulesLine');
  const heldStatus = document.getElementById('heldSalesStatusLine');
  const heldErr = document.getElementById('heldSalesErrLine');
  const heldWrap = document.getElementById('heldSalesTableWrap');
  const when = (iso) => {
    const date = iso ? new Date(iso) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString() : '';
  };
  const PAYOUT_WORDS = { not_started: 'Not started', pending: 'Being checked', requirements_due: 'More information needed', action_needed: 'Stopped by Stripe', complete: 'Complete' };
  function heldStateText(s, held) {
    const parts = [];
    if (s.payoutStatus === 'complete') parts.push('Being sent to them');
    if (s.pastLongestHold) parts.push('Not selling: past the longest hold of ' + held.maxDays + (held.maxDays === 1 ? ' day' : ' days'));
    if (s.atCap) parts.push('Not selling: at a cap');
    // #5668: the late Transfer has been refused. The owner's page may name Stripe; the seller is never shown this.
    if (s.refusedSales > 0) {
      parts.push('Stripe has refused to send ' + (s.refusedSales === 1 ? '1 sale' : s.refusedSales + ' sales') + ' (most tries: ' + s.mostRefusals + ')'
        + (s.refusalsSlowed ? '; it is now tried once an hour, and their Stripe account is where to look' : '; it is tried again every ten minutes'));
    }
    return parts.length ? parts.join('. ') : 'Selling';
  }
  let heldToken = 0;
  async function loadHeld() {
    if (!heldStatus || !heldWrap) return;
    const mine = ++heldToken;
    heldErr.hidden = true;
    heldStatus.textContent = 'Loading…';
    let held;
    try {
      held = (await call('/api/auth/admin-held-sales')).heldSales;
    } catch (error) {
      if (mine !== heldToken) return;
      heldWrap.innerHTML = '';
      heldRules.textContent = '';
      if (error.message === window.__adminNotShown) { heldStatus.textContent = error.message; return; }
      heldErr.hidden = false;
      heldErr.textContent = error.message;
      heldStatus.textContent = 'Failed to load.';
      return;
    }
    if (mine !== heldToken) return;
    heldRules.textContent = 'Selling before payout set-up is ' + (held.enabled ? 'on' : 'off') + '. For one seller at most '
      + dollars(held.capCents) + ' and ' + held.capSales + ' sales are held (a first sale is taken whatever its size). The longest hold is '
      + (held.maxDays ? held.maxDays + (held.maxDays === 1 ? ' day' : ' days') + ': past it a seller stops selling until they set up payouts.' : 'not set: a hold has no end by itself.');
    const t = held.totals || {};
    heldStatus.textContent = t.sales
      ? dollars(t.cents) + ' held from ' + t.sales + (t.sales === 1 ? ' sale' : ' sales') + ' for ' + t.sellers + (t.sellers === 1 ? ' seller' : ' sellers')
        + (t.sellers > held.shown ? ' · ' + held.shown + ' sellers shown' : '')
      : 'Nothing is held for any seller.';
    const sellers = held.sellers || [];
    if (!sellers.length) { heldWrap.innerHTML = ''; return; }
    heldWrap.innerHTML = '<table><thead><tr><th>Seller</th><th>Payout set-up</th><th>Sales held</th><th>Held</th><th>Oldest sale</th>'
      + '<th>State</th><th>Orders (product, seller\'s part, held since, purchase id)</th><th>Action</th></tr></thead><tbody>'
      + sellers.map((s) => '<tr data-held-seller="' + escapeHtml(s.sellerId) + '"><td>' + escapeHtml(s.sellerName || 'Seller profile removed')
        + (s.username ? ' (' + escapeHtml(s.username) + ')' : '') + '</td><td>' + escapeHtml(PAYOUT_WORDS[s.payoutStatus] || s.payoutStatus || '')
        + '</td><td>' + escapeHtml(s.heldCount) + '</td><td>' + escapeHtml(dollars(s.heldCents)) + '</td><td>' + escapeHtml(when(s.oldestHeldAt))
        + ' (' + escapeHtml(s.oldestAgeDays) + (s.oldestAgeDays === 1 ? ' day' : ' days') + ')</td><td>' + escapeHtml(heldStateText(s, held)) + '</td><td>'
        + (s.orders || []).map((o) => escapeHtml((o.productName || 'A product') + ', ' + dollars(o.shareCents) + ', ' + when(o.heldAt) + ', ' + o.purchaseId)).join('<br>')
        + '</td><td>' + (s.canReturn ? '<button class="danger" type="button" data-held-return="' + escapeHtml(s.sellerId) + '">Return to buyers</button>' : '')
        + '</td></tr>').join('')
      + '</tbody></table>';
    heldWrap.querySelectorAll('button[data-held-return]').forEach((button) => {
      const seller = sellers.find((s) => s.sellerId === button.dataset.heldReturn);
      button.addEventListener('click', () => returnHeld(seller, button));
    });
  }

  // #5272: the owner's tap that returns buyers' money for one seller's held sales (GET then POST /api/auth/admin-held-sales-return).
  // Offered only on a row the server says can be returned. The count and the total are read fresh and named in the page's own dialog,
  // and sent back as what was confirmed; the server refuses if they have moved. A press does a bounded batch and says what is left.
  const heldResult = document.getElementById('heldSalesResult');
  let heldBusy = false;
  async function returnHeld(seller, button) {
    if (heldBusy) return;
    heldBusy = true;
    heldErr.hidden = true;
    if (heldResult) heldResult.hidden = true;
    const name = seller.sellerName || 'this seller';
    let message = '';
    try {
      const plan = (await call('/api/auth/admin-held-sales-return?sellerId=' + encodeURIComponent(seller.sellerId))).heldReturn;
      if (!(plan.refundCount > 0)) {
        message = 'No order of ' + name + ' can be returned by this action.' + (plan.notRefundableCount ? ' ' + plan.notRefundableCount + ' already refunded in part: look at those by hand.' : '');
      } else {
        const orders = plan.refundCount + (plan.refundCount === 1 ? ' order' : ' orders');
        const confirmed = await window.adminConfirm({
          title: 'Return held sales to the buyers',
          message: 'This refunds ' + orders + ' bought from ' + name + ': ' + dollars(plan.refundCents) + ' goes back to the buyers\' cards, of '
            + dollars(plan.orderTotalCents) + ' they paid (99% of each price and all of the sales tax, as with every refund). ' + name
            + ' did not set up payouts within ' + plan.maxDays + (plan.maxDays === 1 ? ' day' : ' days') + ', so nothing was ever sent to them and nothing will be.'
            + ' Each buyer is told why, ' + name + ' is told, and their priced products stay off sale until they set up payouts.'
            + (plan.notRefundableCount ? ' ' + plan.notRefundableCount + ' already refunded in part is left alone.' : '')
            + ' It is written to the admin log and cannot be undone.',
          confirmLabel: 'Return ' + dollars(plan.refundCents),
        });
        if (confirmed) {
          button.disabled = true;
          const done = await call('/api/auth/admin-held-sales-return', {
            method: 'POST', body: JSON.stringify({ sellerId: seller.sellerId, expectedCount: plan.refundCount, expectedRefundCents: plan.refundCents }),
          });
          const left = (done.heldReturn && done.heldReturn.refundCount) || 0;
          message = dollars(done.refundedCents) + ' went back to the buyers of ' + done.refunded + (done.refunded === 1 ? ' order' : ' orders') + ' from ' + name + '.'
            + (done.failed ? ' ' + done.failed + ' could not be refunded: ' + (done.firstError || 'no reason given') + '.' : '')
            + (left ? ' ' + left + ' left: press Return to buyers again.' : '');
        }
      }
    } catch (error) {
      heldErr.hidden = false;
      // 409: the figure moved, or the seller finished set-up meanwhile; nothing was returned on a figure nobody confirmed.
      heldErr.textContent = error.message;
    }
    heldBusy = false;
    const shownErr = heldErr.hidden ? '' : heldErr.textContent;
    await Promise.all([loadHeld(), load()]);
    if (shownErr) { heldErr.hidden = false; heldErr.textContent = shownErr; } // the reads clear the line, so the reason goes back after them
    if (message && heldResult) { heldResult.hidden = false; heldResult.textContent = message; }
  }

  // #5815: what Stripe really took on each payment beside what the price model reckoned (GET /api/auth/admin-stripe-fees). Orders and
  // money, so a look-only account is shown the plain note. Nothing here changes anything.
  const feesStatus = document.getElementById('stripeFeesStatusLine');
  const feesErr = document.getElementById('stripeFeesErrLine');
  const feesWrap = document.getElementById('stripeFeesTableWrap');
  const signedDollars = (cents) => (cents > 0 ? '+' : cents < 0 ? '-' : '') + dollars(Math.abs(cents));
  let feesToken = 0;
  async function loadFees() {
    if (!feesStatus || !feesWrap) return;
    const mine = ++feesToken;
    feesErr.hidden = true;
    feesStatus.textContent = 'Loading…';
    let fees;
    try {
      fees = (await call('/api/auth/admin-stripe-fees')).stripeFees;
    } catch (error) {
      if (mine !== feesToken) return;
      feesWrap.innerHTML = '';
      if (error.message === window.__adminNotShown) { feesStatus.textContent = error.message; return; }
      feesErr.hidden = false;
      feesErr.textContent = error.message;
      feesStatus.textContent = 'Failed to load.';
      return;
    }
    if (mine !== feesToken) return;
    const t = fees.totals || {};
    const unknown = t.paidOrdersWithoutFee
      ? ' · ' + t.paidOrdersWithoutFee + (t.paidOrdersWithoutFee === 1 ? ' paid order has' : ' paid orders have') + ' no fee stored yet'
      : '';
    feesStatus.textContent = t.orders
      ? 'Stripe took ' + dollars(t.stripeFeeCents) + ' on ' + t.orders + (t.orders === 1 ? ' payment' : ' payments') + '; the model reckoned ' + dollars(t.modelledFeeCents)
        + '. Difference ' + signedDollars(t.differenceCents) + ' (it comes out of higglehaven\'s own 1%)'
        + (t.orders >= t.readLimit ? ' · the latest ' + t.readLimit + ' payments' : '') + unknown + '.'
      : 'No payment has a stored Stripe fee yet' + unknown + '.' + (fees.enabled ? '' : ' The price model is off, so none is stored.');
    const orders = fees.orders || [];
    if (!orders.length) { feesWrap.innerHTML = ''; return; }
    feesWrap.innerHTML = '<table><thead><tr><th>Paid</th><th>How</th><th>Charged</th><th>Stripe took</th><th>Model reckoned</th><th>Difference</th></tr></thead><tbody>'
      + orders.map((o) => '<tr data-stripe-fee-order="' + escapeHtml(o.basketOrderId) + '"><td>' + escapeHtml(when(o.paidAt)) + '</td><td>' + escapeHtml(o.method === 'bank' ? 'Bank' : 'Card')
        + '</td><td>' + escapeHtml(dollars(o.paidCents)) + '</td><td>' + escapeHtml(dollars(o.stripeFeeCents)) + '</td><td>' + escapeHtml(dollars(o.modelledFeeCents))
        + '</td><td>' + escapeHtml(signedDollars(o.differenceCents)) + '</td></tr>').join('')
      + '</tbody></table>'
      + (t.orders > orders.length ? '<p class="sub">The latest ' + orders.length + ' of ' + t.orders + ' payments are shown; the totals above count all of them.</p>' : '');
  }

  // #5815: tab sales whose seller has been paid and whose shopper has not (GET /api/auth/admin-fronted-tabs). Orders and money, so a
  // look-only account is shown the plain note. Nothing here changes anything.
  const frontedStatus = document.getElementById('frontedTabsStatusLine');
  const frontedErr = document.getElementById('frontedTabsErrLine');
  const frontedWrap = document.getElementById('frontedTabsTableWrap');
  // The builder's 1% and a seller's room under the cap are kept exact (1,000,000 units to a cent), so they are shown to the hundredth of a cent.
  const UNITS_PER_DOLLAR = 100000000;
  const unitDollars = (units) => '$' + (Math.round((Number(units) || 0) / (UNITS_PER_DOLLAR / 10000)) / 10000).toFixed(4);
  let frontedToken = 0;
  async function loadFronted() {
    if (!frontedStatus || !frontedWrap) return;
    const mine = ++frontedToken;
    frontedErr.hidden = true;
    frontedStatus.textContent = 'Loading…';
    let fronted;
    try {
      fronted = (await call('/api/auth/admin-fronted-tabs')).frontedTabs;
    } catch (error) {
      if (mine !== frontedToken) return;
      frontedWrap.innerHTML = '';
      if (error.message === window.__adminNotShown) { frontedStatus.textContent = error.message; return; }
      frontedErr.hidden = false;
      frontedErr.textContent = error.message;
      frontedStatus.textContent = 'Failed to load.';
      return;
    }
    if (mine !== frontedToken) return;
    const t = fronted.totals || {};
    const old = t.notExpected || {};
    const days = fronted.notExpectedAfterDays;
    if (!t.orders) {
      frontedStatus.textContent = 'Nothing is out on a tab.' + (fronted.enabled ? '' : ' Tabs under the price model are off, so no seller is paid before a tab is collected.');
      frontedWrap.innerHTML = '';
      return;
    }
    frontedStatus.textContent = t.orders + (t.orders === 1 ? ' tab sale is' : ' tab sales are') + ' not collected yet, from ' + t.shoppers
      + (t.shoppers === 1 ? ' shopper' : ' shoppers') + '. Sellers have been sent ' + dollars(t.sentToSellersCents) + ' and builders credited '
      + unitDollars(t.creditedToBuildersUnits) + ' from higglehaven\'s balance; shoppers owe ' + dollars(t.owedByShoppersCents)
      + ' (bank prices ' + dollars(t.bankPriceCents) + ', sales tax ' + dollars(t.taxCents) + ').'
      + (t.waitingForTransferCents > 0 ? ' ' + dollars(t.waitingForTransferCents) + ' is still to be sent to sellers; it is tried again by itself.' : '');
    const sellers = fronted.sellers || [];
    const orders = fronted.orders || [];
    frontedWrap.innerHTML = '<table><tbody>'
      + '<tr><th>Older than ' + escapeHtml(String(days)) + ' days, so not expected (bookkeeping only; the shopper\'s tab stays)</th><td data-fronted-not-expected>'
      + escapeHtml(old.orders ? old.orders + (old.orders === 1 ? ' sale: ' : ' sales: ') + dollars(old.sentToSellersCents) + ' sent to sellers, '
        + unitDollars(old.creditedToBuildersUnits) + ' credited to builders' : 'None') + '</td></tr>'
      + '<tr><th>Kept back from payouts for this while tabs are on</th><td>' + escapeHtml(dollars(fronted.floatCents)) + '</td></tr>'
      + '</tbody></table>'
      + (sellers.length
        ? '<table><thead><tr><th>Seller</th><th>Out for them now</th><th>Limit</th></tr></thead><tbody>'
          + sellers.map((s) => '<tr data-fronted-seller="' + escapeHtml(s.sellerId) + '"><td>' + escapeHtml(s.sellerName || s.sellerId) + '</td><td>'
            + escapeHtml(unitDollars(s.frontedUnits)) + '</td><td>' + escapeHtml(dollars(fronted.sellerCapCents)) + '</td></tr>').join('')
          + '</tbody></table>'
        : '')
      + '<table><thead><tr><th>Sold</th><th>Product</th><th>Seller</th><th>Bank price</th><th>Sales tax</th><th>To the seller</th><th>Sent</th></tr></thead><tbody>'
      + orders.map((o) => '<tr data-fronted-order="' + escapeHtml(o.purchaseId) + '"><td>' + escapeHtml(when(o.createdAt)) + (o.notExpected ? ' (not expected)' : '')
        + '</td><td>' + escapeHtml(o.productName || '') + '</td><td>' + escapeHtml(o.sellerName || '') + '</td><td>' + escapeHtml(dollars(o.bankPriceCents))
        + '</td><td>' + escapeHtml(dollars(o.taxCents)) + '</td><td>' + escapeHtml(dollars(o.sellerCents)) + '</td><td>'
        + escapeHtml(o.transferred ? 'Yes' : o.sellerCents > 0 ? 'Not yet' + (o.transferAttempts ? ' (' + o.transferAttempts + (o.transferAttempts === 1 ? ' try' : ' tries') + ' refused)' : '') : 'Under a cent, carried')
        + '</td></tr>').join('')
      + '</tbody></table>'
      + (t.orders > orders.length ? '<p class="sub">The latest ' + orders.length + ' of ' + t.orders + ' sales are shown; the totals above count all of them.</p>' : '');
  }

  refreshBtn.addEventListener('click', load);
  refreshBtn.addEventListener('click', loadHeld);
  refreshBtn.addEventListener('click', loadFees);
  refreshBtn.addEventListener('click', loadFronted);
  // #5910: put existing sellers on the manual payout schedule. Counts first, one confirmation naming the count, then a few at a time.
  const schedBtn = document.getElementById('sellerScheduleBtn');
  const schedErr = document.getElementById('sellerScheduleErr');
  const schedResult = document.getElementById('sellerScheduleResult');
  async function setSchedules() {
    if (!schedBtn || schedBtn.disabled) return;
    schedBtn.disabled = true;
    schedErr.hidden = true;
    schedResult.hidden = true;
    try {
      const counted = await call('/api/auth/admin-seller-payout-schedule', { method: 'POST', body: JSON.stringify({ dryRun: true }) });
      if (!counted.total) { schedResult.hidden = false; schedResult.textContent = 'No seller has a Stripe account yet, so there is nothing to set.'; return; }
      const confirmed = await window.adminConfirm({
        title: 'Set manual payouts',
        message: 'Put ' + counted.total + ' seller account' + (counted.total === 1 ? '' : 's') + ' on Stripe\'s manual payout schedule. '
          + 'Their money then stays in their Stripe balance until the payout job pays it out. It is written to the admin log.',
        confirmLabel: 'Set manual payouts',
      });
      if (!confirmed) return;
      let offset = 0; let applied = 0; const failed = [];
      for (;;) {
        const step = await call('/api/auth/admin-seller-payout-schedule', { method: 'POST', body: JSON.stringify({ offset }) });
        applied += step.applied; failed.push(...step.failed);
        if (step.done) break;
        offset = step.next;
      }
      schedResult.hidden = false;
      schedResult.textContent = applied + ' of ' + counted.total + ' seller account' + (counted.total === 1 ? ' is' : 's are') + ' on the manual schedule.'
        + (failed.length ? ' Stripe refused ' + failed.length + ' (' + failed.join(', ') + '); press the button again to retry them.' : '');
    } catch (error) {
      schedErr.hidden = false;
      schedErr.textContent = error.message;
    } finally {
      schedBtn.disabled = false;
    }
  }
  if (schedBtn) schedBtn.addEventListener('click', setSchedules);

  payBtn.addEventListener('click', payOut);
  // Read when the panel is first opened (admin-dashboard-1.js), like the other panels.
  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels.payouts = () => { loadHeld(); loadFees(); loadFronted(); return load(); };
})();
