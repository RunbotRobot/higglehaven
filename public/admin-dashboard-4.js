// #2178: Trust & Safety panel -- counterfeit/policy flags (#2017) and
// self-dealing flags (#2019) review queues, the only two requireAdmin-gated
// capabilities #1817 never got a page for (both landed after that tracking
// issue's own inventory was written). Lazy-initialized on first tab open,
// same pattern as the models/landlets panels below, since this tab may be
// opened rarely.
(function () {
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  async function apiFetch(path, options) {
    const response = await fetch(path, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options && options.headers) },
    });
    let body = null;
    try { body = await response.json(); } catch (_) { /* no body */ }
    if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    return body;
  }

  // --- Counterfeit / policy flags (#2017) ---
  const pfErr = document.getElementById('productFlagsErr');
  const pfStatus = document.getElementById('productFlagsStatusLine');
  const pfTableWrap = document.getElementById('productFlagsTableWrap');
  let pfLoadToken = 0;

  async function loadProductFlags() {
    const myToken = ++pfLoadToken;
    pfErr.hidden = true;
    pfStatus.textContent = 'Loading…';
    let body;
    try {
      body = await apiFetch('/api/product-flags');
    } catch (error) {
      if (myToken !== pfLoadToken) return;
      pfErr.hidden = false;
      pfErr.textContent = error.message;
      pfStatus.textContent = 'Failed to load.';
      return;
    }
    if (myToken !== pfLoadToken) return;
    const listings = body.listings || [];
    pfStatus.textContent = listings.length + ' shown · ' + body.totalCount + ' total';
    renderProductFlags(listings);
  }

  async function resolveProductFlag(templateId, templateName, action, statusEl) {
    // #4718: the confirmation names the listing the way the admin knows it, not by its id.
    if (action === 'approve' && !(await window.adminConfirm({ title: 'Approve flag', message: 'Approve flag(s) against ' + (templateName || templateId) + '? This permanently removes the listing from sale and adds a strike to the seller.', confirmLabel: 'Approve and remove listing' }))) return;
    statusEl.textContent = 'Working…';
    statusEl.classList.remove('error');
    try {
      const body = await apiFetch('/api/catalog/' + encodeURIComponent(templateId) + '/flags/resolve', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      statusEl.textContent = body.resolvedStatus + ' (' + body.flagsResolved + ' flag(s)).';
      await loadProductFlags();
      loadRefundBuyers();
    } catch (error) {
      statusEl.classList.add('error');
      statusEl.textContent = error.message;
    }
  }

  function renderProductFlags(listings) {
    if (!listings.length) {
      pfTableWrap.innerHTML = '<p class="empty">No pending flags.</p>';
      return;
    }
    const rows = listings.map((l) => `
      <tr data-template-id="${escapeHtml(l.templateId)}">
        <td>${escapeHtml(l.templateName)}${(l.reasons || []).map((reason) => `<div class="flag-reason">${escapeHtml(reason)}</div>`).join('')}${l.description ? `<div class="flag-description">${escapeHtml(l.description)}</div>` : ''}${(l.specs || []).map((row) => `<div class="flag-description"><strong>${escapeHtml(row.label)}:</strong> ${escapeHtml(row.value)}</div>`).join('')}</td>
        <td>${escapeHtml(l.templateId)}</td>
        <td>${escapeHtml(l.sellerId)}</td>
        <td>${l.pendingCount}</td>
        <td>${escapeHtml(window.hhDateTime(l.lastFlaggedAt) || '—')}</td>
        <td>
          <button class="danger action-approve">Approve (remove)</button>
          <button class="secondary action-reject">Reject</button>
          <div class="row-status"></div>
        </td>
      </tr>
    `).join('');
    pfTableWrap.innerHTML = `
      <table>
        <thead>
          <tr><th>Template</th><th>Template id</th><th>Seller id</th><th>Pending</th><th>Last flagged</th><th>Actions</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
    pfTableWrap.querySelectorAll('tr[data-template-id]').forEach((row) => {
      const templateId = row.dataset.templateId;
      const templateName = (listings.find((l) => l.templateId === templateId) || {}).templateName || '';
      const statusEl = row.querySelector('.row-status');
      row.querySelector('.action-approve').addEventListener('click', () => resolveProductFlag(templateId, templateName, 'approve', statusEl));
      row.querySelector('.action-reject').addEventListener('click', () => resolveProductFlag(templateId, templateName, 'reject', statusEl));
    });
  }

  // --- Refund buyers on an approved counterfeit flag (#4376) ---
  const rbErr = document.getElementById('refundBuyersErr');
  const rbTableWrap = document.getElementById('refundBuyersTableWrap');
  const rbDialog = document.getElementById('refundBuyersDialog');
  const rbBody = document.getElementById('refundBuyersBody');
  const rbDialogErr = document.getElementById('refundBuyersDialogErr');
  const rbConfirm = document.getElementById('refundBuyersConfirm');
  const rbCancel = document.getElementById('refundBuyersCancel');
  let rbPlan = null;
  let rbBusy = false;
  // #4823: the same dialog serves two lists, counterfeit-flag listings and suspended sellers' open orders; the context says
  // which endpoint it talks to, which key the answer carries, and how the intro and the subject are worded.
  const RB_CONTEXTS = {
    flag: {
      url: (id) => '/api/product-flags/' + encodeURIComponent(id) + '/refund-buyers',
      key: 'refundBuyers',
      idOf: (plan) => plan.templateId,
      subject: (plan) => escapeHtml(plan.productName),
      intro: (plan) => 'This repays the buyers of <strong>' + escapeHtml(plan.productName) + '</strong>, a listing removed after a confirmed counterfeit report.',
    },
    suspended: {
      url: (id) => '/api/suspensions/' + encodeURIComponent(id) + '/refund-open-orders',
      key: 'refundOpenOrders',
      idOf: (plan) => plan.userId,
      subject: (plan) => 'the open orders of ' + escapeHtml(plan.sellerName),
      intro: (plan) => 'This repays the buyers whose paid, unshipped orders from <strong>' + escapeHtml(plan.sellerName) + '</strong> cannot ship while the seller is suspended.',
    },
  };
  let rbCtx = RB_CONTEXTS.flag;
  const dollars = window.hhFormatCents; // #4681
  const orders = (n) => n + (n === 1 ? ' order' : ' orders');

  async function loadRefundBuyers() {
    rbErr.hidden = true;
    let body;
    try {
      body = await apiFetch('/api/product-flags?status=approved');
    } catch (error) {
      rbErr.hidden = false;
      rbErr.textContent = error.message;
      rbTableWrap.innerHTML = '';
      return;
    }
    const listings = body.listings || [];
    if (!listings.length) {
      rbTableWrap.innerHTML = '<p class="empty">No approved flag has orders left to refund.</p>';
      return;
    }
    rbTableWrap.innerHTML = '<table><thead><tr><th>Listing</th><th>Seller id</th><th>Approved</th><th>Orders to repay</th><th>Action</th></tr></thead><tbody>'
      + listings.map((l) => `<tr data-template-id="${escapeHtml(l.templateId)}"><td>${escapeHtml(l.templateName)}<br><small>${escapeHtml(l.templateId)}</small></td><td>${escapeHtml(l.sellerId)}</td><td>${escapeHtml(window.hhDateTime(l.resolvedAt) || '—')}</td><td>${l.openOrders}</td><td><button class="danger action-refund-buyers">Refund buyers…</button></td></tr>`).join('')
      + '</tbody></table>';
    rbTableWrap.querySelectorAll('tr[data-template-id]').forEach((row) => {
      row.querySelector('.action-refund-buyers').addEventListener('click', () => openRefundBuyers(row.dataset.templateId));
    });
  }

  // #4823: suspended sellers with orders to repay.
  const srErr = document.getElementById('suspendedRefundsErr');
  const srTableWrap = document.getElementById('suspendedRefundsTableWrap');
  async function loadSuspendedRefunds() {
    srErr.hidden = true;
    let body;
    try {
      body = await apiFetch('/api/suspensions/refund-open-orders');
    } catch (error) {
      srErr.hidden = false;
      srErr.textContent = error.message;
      srTableWrap.innerHTML = '';
      return;
    }
    const sellers = body.sellers || [];
    if (!sellers.length) {
      srTableWrap.innerHTML = '<p class="empty">No suspended seller has orders left to refund.</p>';
      return;
    }
    srTableWrap.innerHTML = '<table><thead><tr><th>Seller</th><th>Suspended</th><th>Orders to repay</th><th>Action</th></tr></thead><tbody>'
      + sellers.map((x) => `<tr data-user-id="${escapeHtml(x.userId)}"><td>${escapeHtml(x.sellerName)}</td><td>${escapeHtml(window.hhDateTime(x.suspendedAt) || '—')}</td><td>${x.openOrders}</td><td><button class="danger action-refund-open-orders">Refund open orders…</button></td></tr>`).join('')
      + '</tbody></table>';
    srTableWrap.querySelectorAll('tr[data-user-id]').forEach((row) => {
      row.querySelector('.action-refund-open-orders').addEventListener('click', () => openRefundBuyers(row.dataset.userId, RB_CONTEXTS.suspended));
    });
  }

  function describePlan(plan) {
    const partRefunded = plan.notRefundableCount
      ? `<p><strong>${orders(plan.notRefundableCount)} (${dollars(plan.notRefundableCents)}) cannot be refunded here</strong>: the order was already refunded in part. It stays as it is; its count and total go in the admin log.</p>`
      : '';
    // #4422: buyers whose seller was already paid out are a second line of their own, covered from higglehaven's balance.
    const platform = plan.platformCount
      ? `<hr><p><strong>higglehaven would cover ${dollars(plan.platformRefundCents)} for ${plan.platformCount} ${plan.platformCount === 1 ? 'buyer' : 'buyers'}</strong> whose seller was already paid out (99% of ${dollars(plan.platformOrderTotalCents)} paid${plan.platformShippingCents ? `, plus ${dollars(plan.platformShippingCents)} shipping in full` : ''}). It comes from higglehaven's own balance; the sellers keep what they were paid. This is confirmed separately from the refunds above.</p>
        <p><button type="button" class="danger" id="refundBuyersPlatformBtn">Cover ${dollars(plan.platformRefundCents)} from higglehaven's balance…</button></p>`
      : '';
    return `<p>${rbCtx.intro(plan)}</p>
      <ul>
        <li><strong>${plan.refundCount}</strong> ${plan.refundCount === 1 ? 'buyer' : 'buyers'} will be refunded</li>
        <li><strong>${dollars(plan.refundCents)}</strong> goes back to them (99% of ${dollars(plan.orderTotalCents)} paid)</li>
      </ul>${platform}${partRefunded}`;
  }

  function showPlan() {
    rbBody.innerHTML = describePlan(rbPlan);
    rbConfirm.hidden = false;
    rbConfirm.disabled = rbPlan.refundCount === 0;
    rbConfirm.textContent = 'Refund ' + dollars(rbPlan.refundCents);
    rbCancel.textContent = 'Cancel';
    const platformBtn = document.getElementById('refundBuyersPlatformBtn');
    if (platformBtn) platformBtn.addEventListener('click', askPlatform);
  }

  // The second line's own confirmation: what higglehaven pays, to how many, and that it cannot be taken back.
  function askPlatform() {
    rbDialogErr.hidden = true;
    rbBody.innerHTML = `<p><strong>higglehaven pays ${dollars(rbPlan.platformRefundCents)} from its own balance to ${rbPlan.platformCount} ${rbPlan.platformCount === 1 ? 'buyer' : 'buyers'}</strong> for ${rbCtx.subject(rbPlan)}.</p>
      <p>Their sellers were already paid and keep it, so this money is higglehaven's loss. Each buyer is told why. A refund cannot be taken back.</p>
      <p><button type="button" class="secondary" id="refundBuyersPlatformBack">Back</button> <button type="button" class="danger" id="refundBuyersPlatformGo">Pay ${dollars(rbPlan.platformRefundCents)}</button></p>`;
    rbConfirm.hidden = true;
    document.getElementById('refundBuyersPlatformBack').addEventListener('click', showPlan);
    document.getElementById('refundBuyersPlatformGo').addEventListener('click', () => runRefund('platform'));
  }

  async function openRefundBuyers(id, ctx = RB_CONTEXTS.flag) {
    rbDialogErr.hidden = true; rbDialogErr.textContent = '';
    rbErr.hidden = true;
    rbCtx = ctx;
    let body;
    try {
      body = await apiFetch(ctx.url(id));
    } catch (error) {
      rbErr.hidden = false;
      rbErr.textContent = error.message;
      return;
    }
    rbPlan = body[ctx.key];
    showPlan();
    rbDialog.showModal();
    rbCancel.focus();
  }

  rbCancel.addEventListener('click', () => { if (!rbBusy) rbDialog.close(); });
  rbDialog.addEventListener('cancel', (e) => { if (rbBusy) e.preventDefault(); });
  document.getElementById('refundBuyersForm').addEventListener('submit', (e) => { e.preventDefault(); runRefund('seller'); });

  // One press does a few orders and the server says what is left, so this loops. `line` is "seller" (refunds that
  // reverse the seller's transfer) or "platform" (#4422: higglehaven covers buyers whose seller was already paid).
  async function runRefund(line) {
    if (rbBusy || !rbPlan) return;
    const platform = line === 'platform';
    const countOf = (p) => (platform ? p.platformCount : p.refundCount);
    const centsOf = (p) => (platform ? p.platformRefundCents : p.refundCents);
    rbBusy = true;
    rbConfirm.disabled = true;
    rbDialogErr.hidden = true;
    let refunded = 0; let refundedCents = 0; let failed = 0; let firstError = null;
    // The count and total sent are the ones the admin confirmed (first press) or the ones the last answer said remained.
    let expect = rbPlan;
    try {
      for (let guard = 0; guard < 200 && countOf(expect) > 0; guard += 1) {
        rbBody.innerHTML = `<p>Refunding… ${refunded} done, ${countOf(expect)} to go.</p>`;
        const result = await apiFetch(rbCtx.url(rbCtx.idOf(rbPlan)), {
          method: 'POST',
          body: JSON.stringify({ line, expectedCount: countOf(expect), expectedRefundCents: centsOf(expect) }),
        });
        refunded += result.refunded; refundedCents += result.refundedCents; failed += result.failed;
        firstError = firstError || result.firstError;
        expect = result[rbCtx.key];
        if (result.refunded === 0) break; // no progress this press: stop and say why instead of looping
      }
    } catch (error) {
      rbDialogErr.hidden = false;
      rbDialogErr.textContent = error.message;
    }
    rbBusy = false;
    const left = expect ? countOf(expect) : 0;
    rbBody.innerHTML = `<p><strong>${orders(refunded)} refunded, ${dollars(refundedCents)} ${platform ? "paid from higglehaven's balance" : 'on its way back to buyers'}.</strong> Each was told why.</p>`
      + (left ? `<p>${orders(left)} still to refund${failed ? ` (${failed} failed${firstError ? ': ' + escapeHtml(firstError) : ''})` : ''}. Open Refund buyers again to carry on.</p>` : '')
      + (expect && expect.notRefundableCount ? `<p>${orders(expect.notRefundableCount)} (${dollars(expect.notRefundableCents)}) could not be refunded here.</p>` : '');
    rbConfirm.hidden = false;
    rbConfirm.disabled = true;
    rbCancel.textContent = 'Close';
    await loadRefundBuyers();
    await loadSuspendedRefunds();
  }

  // --- Self-dealing flags (#2019) ---
  const sdErr = document.getElementById('selfDealingFlagsErr');
  const sdStatus = document.getElementById('selfDealingFlagsStatusLine');
  const sdTableWrap = document.getElementById('selfDealingFlagsTableWrap');
  let sdLoadToken = 0;

  async function loadSelfDealingFlags() {
    const myToken = ++sdLoadToken;
    sdErr.hidden = true;
    sdStatus.textContent = 'Loading…';
    let body;
    try {
      body = await apiFetch('/api/self-dealing-flags');
    } catch (error) {
      if (myToken !== sdLoadToken) return;
      sdErr.hidden = false;
      sdErr.textContent = error.message;
      sdStatus.textContent = 'Failed to load.';
      return;
    }
    if (myToken !== sdLoadToken) return;
    const flags = body.flags || [];
    sdStatus.textContent = flags.length + ' shown · ' + body.totalCount + ' total';
    renderSelfDealingFlags(flags);
  }

  async function reviewSelfDealingFlag(flagId, notesInput, statusEl) {
    const notes = notesInput.value.trim();
    statusEl.textContent = 'Working…';
    statusEl.classList.remove('error');
    try {
      await apiFetch('/api/self-dealing-flags/' + encodeURIComponent(flagId) + '/review', {
        method: 'POST',
        body: JSON.stringify(notes ? { notes } : {}),
      });
      statusEl.textContent = 'Reviewed.';
      await loadSelfDealingFlags();
    } catch (error) {
      statusEl.classList.add('error');
      statusEl.textContent = error.message;
    }
  }

  function renderSelfDealingFlags(flags) {
    if (!flags.length) {
      sdTableWrap.innerHTML = '<p class="empty">No pending flags.</p>';
      return;
    }
    const rows = flags.map((f) => `
      <tr data-flag-id="${escapeHtml(f.flagId)}">
        <td>${escapeHtml(window.hhDateTime(f.createdAt) || '—')}</td>
        <td>${escapeHtml(f.purchaseId)}</td>
        <td>${escapeHtml(f.templateId)}</td>
        <td>${escapeHtml(f.buyerBuilderId)}</td>
        <td>${escapeHtml(f.builderId)}</td>
        <td>${window.hhFormatCents(f.totalCents)}</td>
        <td>${escapeHtml((f.matchedSignals || []).join(', '))}</td>
        <td>
          <input class="review-notes" placeholder="Optional note" aria-label="Review note" />
          <button class="secondary action-review">Review</button>
          <div class="row-status"></div>
        </td>
      </tr>
    `).join('');
    sdTableWrap.innerHTML = `
      <table>
        <thead>
          <tr><th>Flagged</th><th>Purchase</th><th>Template</th><th>Buyer builder</th><th>Host builder</th><th>Total</th><th>Matched on</th><th>Actions</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
    sdTableWrap.querySelectorAll('tr[data-flag-id]').forEach((row) => {
      const flagId = row.dataset.flagId;
      const notesInput = row.querySelector('.review-notes');
      const statusEl = row.querySelector('.row-status');
      row.querySelector('.action-review').addEventListener('click', () => reviewSelfDealingFlag(flagId, notesInput, statusEl));
    });
  }

  document.getElementById('productFlagsRefreshBtn').addEventListener('click', () => { loadProductFlags(); loadRefundBuyers(); loadSuspendedRefunds(); });
  document.getElementById('selfDealingFlagsRefreshBtn').addEventListener('click', loadSelfDealingFlags);

  window.__adminDashboardPanels.flags = function initFlagsPanel() {
    loadProductFlags();
    loadRefundBuyers();
    loadSuspendedRefunds();
    loadSelfDealingFlags();
  };
})();
