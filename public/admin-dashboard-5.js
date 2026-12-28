// #2299: account suspension panel -- a thin form over handleSuspendAccount/
// handleUnsuspendAccount/handleSuspensionStatus (worker/index.js), same
// fetch/error shape as the fixtures panel's grant forms above. No lazy-
// init fetch needed on open (unlike models/flags) since there's nothing to
// list until an admin actually looks something up.
(function () {
  async function fetchJson(url, options) {
    const response = await fetch(url, options);
    let body;
    try { body = await response.json(); } catch (_) { body = null; }
    if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    return body;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function renderSuspensionStatus(container, suspension) {
    if (!suspension) {
      container.innerHTML = '<p class="empty">No active suspension.</p>';
      return;
    }
    container.innerHTML =
      '<div class="stat-grid">' +
      '<div class="stat"><div class="n">' + escapeHtml(suspension.suspendedAt || '—') + '</div><div class="l">Suspended at</div></div>' +
      '<div class="stat"><div class="n">' + escapeHtml(suspension.gracePeriodEndsAt || '—') + '</div><div class="l">Grace period ends</div></div>' +
      '</div>' +
      '<p><strong>Reason:</strong> ' + escapeHtml(suspension.reason || '—') + '</p>' +
      (suspension.evidenceNote ? '<p><strong>Evidence note:</strong> ' + escapeHtml(suspension.evidenceNote) + '</p>' : '');
  }

  window.__adminDashboardPanels.accounts = function initAccountsPanel() {
    const suspendForm = document.getElementById('suspendForm');
    const suspendErr = document.getElementById('suspendErr');
    const suspendOk = document.getElementById('suspendOk');
    const unsuspendForm = document.getElementById('unsuspendForm');
    const unsuspendErr = document.getElementById('unsuspendErr');
    const unsuspendOk = document.getElementById('unsuspendOk');
    const statusEmailInput = document.getElementById('suspensionStatusEmailInput');
    const statusBtn = document.getElementById('suspensionStatusBtn');
    const statusErr = document.getElementById('suspensionStatusErr');
    const statusResult = document.getElementById('suspensionStatusResult');
    const userSearchErr = document.getElementById('userSearchErr');
    const userDetailWrap = document.getElementById('userDetailWrap');
    // #3040: admin-initiated NCMEC report record (POST/GET /api/ncmec-reports).
    const ncmecForm = document.getElementById('ncmecReportForm');
    const ncmecErr = document.getElementById('ncmecReportErr');
    const ncmecOk = document.getElementById('ncmecReportOk');
    const ncmecSuspensionFields = document.getElementById('ncmecSuspensionFields');
    const ncmecRemovalFields = document.getElementById('ncmecRemovalFields');
    const ncmecListErr = document.getElementById('ncmecReportsListErr');
    const ncmecRefreshBtn = document.getElementById('ncmecReportsRefreshBtn');
    const ncmecWrap = document.getElementById('ncmecReportsWrap');

    function clearMsg(errEl, okEl) {
      errEl.hidden = true; errEl.textContent = '';
      if (okEl) { okEl.hidden = true; okEl.textContent = ''; }
    }
    function showErr(errEl, message) { errEl.hidden = false; errEl.textContent = message; }
    function showOk(okEl, message) { okEl.hidden = false; okEl.textContent = message; }

    // #2757: picking a result (or landing on exactly one match) fills and
    // reveals the existing suspend form's email field, rather than making
    // an admin retype it -- the whole point of searching first is to
    // avoid a hand-typed, unconfirmed email reaching suspend-account.
    function useAccountForSuspend(email) {
      suspendForm.elements.email.value = email;
      suspendForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
      suspendForm.elements.reason.focus();
    }

    // #3040: shows the fields that apply to the chosen decision type.
    function syncNcmecFields() {
      const isRemoval = ncmecForm.elements.decisionType.value === 'content_removal';
      ncmecSuspensionFields.hidden = isRemoval;
      ncmecRemovalFields.hidden = !isRemoval;
    }

    // The Find-user suspension history is the only place an admin can see a
    // suspensionId, so its Report button fills the form from there.
    function useSuspensionForNcmecReport(suspensionId) {
      ncmecForm.elements.decisionType.value = 'account_suspension';
      syncNcmecFields();
      ncmecForm.elements.suspensionId.value = suspensionId;
      ncmecForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
      ncmecForm.elements.note.focus();
    }

    // "table:id, table:id" -> [{ sourceTable, sourceId }]; identifiers only.
    function parseContentRefs(text) {
      return text.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
        const colon = part.indexOf(':');
        if (colon < 1 || colon === part.length - 1) throw new Error('Related content must look like table:id, table:id');
        return { sourceTable: part.slice(0, colon).trim(), sourceId: part.slice(colon + 1).trim() };
      });
    }

    function renderNcmecReports(reports) {
      if (!reports.length) {
        ncmecWrap.innerHTML = '<p class="empty">No reports recorded.</p>';
        return;
      }
      ncmecWrap.innerHTML = `
        <table>
          <thead><tr><th>Recorded</th><th>Decision</th><th>Reported account</th><th>Content</th><th>Note</th><th>NCMEC</th></tr></thead>
          <tbody>${reports.map((r) => `
            <tr>
              <td>${escapeHtml(window.hhDateTime(r.createdAt) || '—')}</td>
              <td>${escapeHtml(r.decisionType)}<br><small>${escapeHtml(r.decisionId)}</small></td>
              <td>${escapeHtml(r.reportedUserId)}</td>
              <td>${r.contentRefs.length ? r.contentRefs.map((c) => escapeHtml(c.sourceTable + ':' + c.sourceId)).join('<br>') : '—'}</td>
              <td>${escapeHtml(r.note || '')}</td>
              <td>${ncmecSendCell(r)}</td>
            </tr>
          `).join('')}</tbody>
        </table>
      `;
      ncmecWrap.querySelectorAll('.send-ncmec-btn').forEach((btn) => {
        btn.addEventListener('click', () => sendNcmecReport(btn.dataset.reportId));
      });
    }

    // #5425: the one confirmed send of a recorded report to NCMEC. Identifiers and counts only; no content is drawn here.
    function ncmecSendCell(r) {
      const s = r.submission || {};
      if (s.finished) return 'Sent to NCMEC';
      const failed = s.lastFailure
        ? `<br><small>${/may have been sent/i.test(s.lastFailure.error || '') ? '' : 'NOT sent: '}${escapeHtml(s.lastFailure.error || 'it failed')}</small>` : '';
      return `<button class="secondary send-ncmec-btn" type="button" data-report-id="${escapeHtml(r.reportId)}">Send to NCMEC</button>${failed}`;
    }

    async function sendNcmecReport(reportId) {
      clearMsg(ncmecListErr);
      try {
        const { submission } = await fetchJson(`/api/ncmec-reports/${encodeURIComponent(reportId)}/submission`);
        if (!submission.switchedOn) throw new Error('Sending reports to NCMEC is not switched on.');
        if (!submission.configured) throw new Error('NCMEC details are not set up yet.');
        const confirmed = await window.adminConfirm({
          title: 'Send this report to NCMEC?',
          message: `${submission.maybeSent ? 'An earlier attempt may already have reached NCMEC; check with NCMEC before sending again. ' : ''}This sends the report for account ${submission.reportedUserId} to the ${submission.service}: ${submission.files} preserved file(s)`
            + `${submission.notRetained ? ` and ${submission.notRetained} item(s) with no file kept` : ''}, sent straight from storage. `
            + (submission.files === 0 ? ' No file is kept for this report, so only the incident details go, and nothing can be added afterwards.' : '')
            + ' Nobody opens the files. It cannot be cancelled once NCMEC has it.',
          confirmLabel: 'Send report',
        });
        if (!confirmed) return;
        await fetchJson(`/api/ncmec-reports/${encodeURIComponent(reportId)}/submit`, {
          method: 'POST', body: JSON.stringify({ confirm: true }),
        });
      } catch (error) {
        showErr(ncmecListErr, error.message);
      }
      await loadNcmecReports();
    }

    async function loadNcmecReports() {
      clearMsg(ncmecListErr);
      try {
        const body = await fetchJson('/api/ncmec-reports');
        renderNcmecReports(body.reports);
      } catch (error) {
        showErr(ncmecListErr, error.message);
      }
    }

    function renderUserDetail(detail) {
      const user = detail.user;
      const suspensions = detail.suspensions || [];
      const suspensionRows = suspensions.length
        ? suspensions.map((s) => `
          <tr>
            <td>${escapeHtml(window.hhDateTime(s.suspendedAt) || '—')}</td>
            <td>${escapeHtml(s.reason)}</td>
            <td>${escapeHtml(window.hhDateTime(s.gracePeriodEndsAt) || '—')}</td>
            <td>${s.escalatedAt ? 'Escalated ' + escapeHtml(s.escalatedAt) : (s.liftedAt ? 'Lifted ' + escapeHtml(s.liftedAt) : 'Active')}</td>
            <td><button class="secondary use-for-ncmec-btn" type="button" data-suspension-id="${escapeHtml(s.suspensionId)}">Report</button></td>
          </tr>
        `).join('')
        : '<tr><td colspan="5"><p class="empty">No suspension history.</p></td></tr>';
      // #4135: the person's lándlets, each a door to the Landlet overrides panel (where Make greenbelt and the
      // rest already are); nothing is changed from here.
      const landlets = detail.landlets || [];
      const landletRows = landlets.length
        ? landlets.map((l) => `
          <tr>
            <td>${escapeHtml(l.name)}</td>
            <td class="mono">${escapeHtml(l.landletId)}</td>
            <td>${escapeHtml(Math.round(l.centerXM))}, ${escapeHtml(Math.round(l.centerYM))} (${escapeHtml(Math.round(l.areaM2))} m²)</td>
            <td>${l.publishedVersion ? 'Version ' + escapeHtml(l.publishedVersion) : 'None'}</td>
            <td>${escapeHtml(window.hhDateTime(l.updatedAt) || '—')}</td>
            <td><button class="secondary open-landlet-btn" type="button" data-landlet-id="${escapeHtml(l.landletId)}">Open</button></td>
          </tr>
        `).join('')
        : '<tr><td colspan="6"><p class="empty">This person has no lándlets.</p></td></tr>';
      userDetailWrap.innerHTML = `
        <div class="stat-grid">
          <div class="stat"><div class="n">${escapeHtml(user.username)}</div><div class="l">Username</div></div>
          <div class="stat"><div class="n">${escapeHtml(user.email)}</div><div class="l">Email</div></div>
          <div class="stat"><div class="n">${escapeHtml(user.trustTier)}</div><div class="l">Trust tier</div></div>
          <div class="stat"><div class="n">${escapeHtml(window.hhDateTime(user.createdAt) || '—')}</div><div class="l">Account created</div></div>
          <div class="stat"><div class="n">${user.builderId ? escapeHtml(user.builderLabel) : '—'}</div><div class="l">Builder profile</div></div>
          <div class="stat"><div class="n">${user.sellerId ? escapeHtml(user.sellerLabel) : '—'}</div><div class="l">Seller profile</div></div>
          <div class="stat"><div class="n">${user.cardRefusal ? escapeHtml(user.cardRefusal.code + (user.cardRefusal.declineCode ? ' / ' + user.cardRefusal.declineCode : '') + ' x' + user.cardRefusal.count + ', last ' + user.cardRefusal.at) : '—'}</div><div class="l">Card refusals (Stripe)</div></div>
        </div>
        <button class="secondary use-for-suspend-btn" type="button">Suspend this account</button>
        <button class="secondary rename-account-btn" type="button">Rename</button>
        <button class="secondary delete-account-btn" type="button">Delete account</button>
        <button class="secondary operator-alerts-btn" type="button">${user.operatorAlertsExcluded ? 'Include in arrival emails' : 'Leave out of arrival emails'}</button>
        ${user.adminViewer || !user.adminViewerRefusal ? `<button class="secondary viewer-access-btn" type="button">${user.adminViewer ? 'Remove look-only access' : 'Give look-only access'}</button>` : ''}
        <h3 id="userLandletsHeading">Lándlets (${landlets.length})</h3>
        <table class="user-landlets" aria-labelledby="userLandletsHeading">
          <thead><tr><th>Name</th><th>Id</th><th>Where (x, y)</th><th>Published</th><th>Last changed</th><th></th></tr></thead>
          <tbody>${landletRows}</tbody>
        </table>
        <h3>Suspension history</h3>
        <table>
          <thead><tr><th>Suspended at</th><th>Reason</th><th>Grace period ends</th><th>Status</th><th></th></tr></thead>
          <tbody>${suspensionRows}</tbody>
        </table>
      `;
      userDetailWrap.querySelector('.use-for-suspend-btn').addEventListener('click', () => useAccountForSuspend(user.email));
      userDetailWrap.querySelector('.delete-account-btn').addEventListener('click', () => openDeleteAccount(user.userId));
      // #4407: Rename (public/admin-dashboard-11.js holds the dialog).
      userDetailWrap.querySelector('.rename-account-btn').addEventListener('click', () => window.__adminOpenRenameDialog(user));
      // #5320: leave this account out of (or back into) the emails sent when a real person arrives.
      userDetailWrap.querySelector('.operator-alerts-btn').addEventListener('click', async (event) => {
        event.currentTarget.disabled = true;
        try {
          const response = await fetch('/api/auth/admin-set-operator-alerts', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId: user.userId, excluded: !user.operatorAlertsExcluded }),
          });
          if (!response.ok) throw new Error(((await response.json().catch(() => null)) || {}).error || 'That did not go through.');
          window.__adminLoadUserDetail(user.userId);
        } catch (error) {
          event.currentTarget.disabled = false;
          const errLine = document.getElementById('userSearchErr'); // the page's own error line above the Users table, never a browser dialog
          errLine.textContent = error.message;
          errLine.hidden = false;
        }
      });
      // #4175: the owner's switch for the look-only admin role (public/admin-dashboard-10.js holds the dialog).
      const viewerBtn = userDetailWrap.querySelector('.viewer-access-btn');
      if (viewerBtn) viewerBtn.addEventListener('click', () => window.__adminOpenViewerDialog(user));
      userDetailWrap.querySelectorAll('.open-landlet-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelector('nav button[data-panel="landlets"]').click();
          document.getElementById('landletLookupInput').value = btn.dataset.landletId;
          document.getElementById('landletLookupBtn').click();
        });
      });
      userDetailWrap.querySelectorAll('.use-for-ncmec-btn').forEach((btn) => {
        btn.addEventListener('click', () => useSuspensionForNcmecReport(btn.dataset.suspensionId));
      });
    }

    // #4077: Delete account. The preview says what goes with the account and any refusal; the destructive
    // button enables only once the admin has typed the username; a refusal from the server shows here.
    const delDialog = document.getElementById('deleteAccountDialog');
    const delBody = document.getElementById('deleteAccountBody');
    const delTyped = document.getElementById('deleteAccountTyped');
    const delConfirm = document.getElementById('deleteAccountConfirm');
    const delErr = document.getElementById('deleteAccountErr');
    const delFleetRow = document.getElementById('deleteAccountFleetRow');
    const delFleetTick = document.getElementById('deleteAccountFleetTick');
    let delTarget = null;
    function syncDeleteConfirm() {
      const typedOk = delTarget && delTyped.value === delTarget.account.username;
      const fleetOk = !delTarget || !delTarget.needsFleetTick || delFleetTick.checked;
      delConfirm.disabled = !(typedOk && fleetOk) || Boolean(delTarget && delTarget.refusal && !delTarget.needsFleetTick);
    }
    async function openDeleteAccount(userId) {
      delErr.hidden = true; delErr.textContent = '';
      delTyped.value = ''; delFleetTick.checked = false; delTarget = null;
      delConfirm.disabled = true;
      try {
        delTarget = await fetchJson('/api/auth/admin-delete-account-preview?userId=' + encodeURIComponent(userId));
      } catch (error) {
        showErr(userSearchErr, error.message);
        return;
      }
      const c = delTarget.counts;
      delBody.innerHTML = `
        <p>This permanently deletes <strong>${escapeHtml(delTarget.account.username)}</strong> (${escapeHtml(delTarget.account.email)}).
        Their builder and seller profiles go with it, and they are signed out everywhere. Orders other people hold keep their own record.</p>
        <ul>
          <li>${c.landletsClaimed} lándlets claimed</li>
          <li>${c.productsListed} products listed</li>
          <li>${c.ordersAsBuyer} orders as buyer, ${c.ordersAsSeller} as seller</li>
          <li>${c.friends} friends</li>
        </ul>
        ${delTarget.refusal && !delTarget.needsFleetTick ? '<p class="err">' + escapeHtml(delTarget.refusal) + '</p>' : ''}`;
      delFleetRow.hidden = !delTarget.needsFleetTick;
      delDialog.showModal();
      delTyped.focus();
    }
    delTyped.addEventListener('input', syncDeleteConfirm);
    delFleetTick.addEventListener('change', syncDeleteConfirm);
    document.getElementById('deleteAccountCancel').addEventListener('click', () => delDialog.close());
    document.getElementById('deleteAccountForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      delConfirm.disabled = true;
      delErr.hidden = true;
      try {
        await fetchJson('/api/auth/admin-delete-account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: delTarget.account.userId, confirmUsername: delTyped.value, includeFleet: delFleetTick.checked }),
        });
        delDialog.close();
        userDetailWrap.innerHTML = '<p class="ok">Account deleted.</p>';
        const refreshUsers = document.getElementById('usersRefreshBtn');
        if (refreshUsers) refreshUsers.click();
      } catch (error) {
        showErr(delErr, error.message);
        syncDeleteConfirm();
      }
    });

    async function loadUserDetail(userId) {
      clearMsg(userSearchErr);
      userDetailWrap.innerHTML = '<p class="empty">Loading…</p>';
      try {
        const body = await fetchJson('/api/auth/admin-user-detail?userId=' + encodeURIComponent(userId));
        renderUserDetail(body);
      } catch (error) {
        showErr(userSearchErr, error.message);
        userDetailWrap.innerHTML = '';
      }
    }

    // #4060: the users table (admin-dashboard-8.js) opens a row's detail through this.
    window.__adminLoadUserDetail = loadUserDetail;
    if (window.__adminUsersTableInit) window.__adminUsersTableInit();

    suspendForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearMsg(suspendErr, suspendOk);
      const email = suspendForm.elements.email.value.trim();
      const reason = suspendForm.elements.reason.value.trim();
      const evidenceNote = suspendForm.elements.evidenceNote.value.trim();
      const graceDaysRaw = suspendForm.elements.graceDays.value.trim();
      const removeContent = suspendForm.elements.removeContent.checked;
      const submitBtn = suspendForm.querySelector('button[type="submit"]');
      // #4757: the owner's rule (#3278) is that an action with consequences is confirmed in the in-app dialog, naming the thing;
      // Delete account and Rename already were, this was the one that posted straight from the form.
      const confirmed = await window.adminConfirm({
        title: 'Suspend account',
        message: 'Suspend ' + email + '? Their listings and placed content leave the world right away and they cannot sign in until it is lifted. '
          + 'The grace period is ' + (graceDaysRaw ? graceDaysRaw + ' days' : '30 days (the default)') + '. Reason on record: ' + reason + '.'
          + (removeContent ? ' Every sign post and calendar event they wrote is also removed, and that cannot be undone.' : ''),
        confirmLabel: 'Suspend account',
      });
      if (!confirmed) return;
      submitBtn.disabled = true;
      try {
        const body = await fetchJson('/api/auth/suspend-account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email, reason,
            ...(evidenceNote ? { evidenceNote } : {}),
            ...(graceDaysRaw ? { graceDays: Number(graceDaysRaw) } : {}),
            ...(removeContent ? { removeContent: true } : {}),
          }),
        });
        showOk(suspendOk, 'Suspended. Grace period ends ' + body.suspension.gracePeriodEndsAt +
          (body.removedContent ? ' — posted content removed.' : '.'));
        suspendForm.reset();
      } catch (error) {
        showErr(suspendErr, error.message);
      } finally {
        submitBtn.disabled = false;
      }
    });

    unsuspendForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearMsg(unsuspendErr, unsuspendOk);
      const email = unsuspendForm.elements.email.value.trim();
      const submitBtn = unsuspendForm.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      try {
        await fetchJson('/api/auth/unsuspend-account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        showOk(unsuspendOk, 'Unsuspended.');
        unsuspendForm.reset();
      } catch (error) {
        showErr(unsuspendErr, error.message);
      } finally {
        submitBtn.disabled = false;
      }
    });

    statusBtn.addEventListener('click', async () => {
      clearMsg(statusErr);
      const email = statusEmailInput.value.trim();
      if (!email) { showErr(statusErr, 'Enter an email to look up.'); return; }
      statusBtn.disabled = true;
      try {
        const body = await fetchJson('/api/auth/suspension-status?email=' + encodeURIComponent(email));
        renderSuspensionStatus(statusResult, body.suspension);
      } catch (error) {
        showErr(statusErr, error.message);
      } finally {
        statusBtn.disabled = false;
      }
    });

    ncmecForm.elements.decisionType.addEventListener('change', syncNcmecFields);
    ncmecRefreshBtn.addEventListener('click', loadNcmecReports);
    // #5427: one tap that asks NCMEC's TEST service whether it is reachable and the entered details are accepted. It shows only ok or not
    // ok, NCMEC's code and the Request-ID (what NCMEC support asks for); never a credential. It opens no report and sends nothing about anyone.
    const ncmecCheckBtn = document.getElementById('ncmecCheckBtn');
    const ncmecCheckResult = document.getElementById('ncmecCheckResult');
    ncmecCheckBtn.addEventListener('click', async () => {
      ncmecCheckBtn.disabled = true;
      ncmecCheckResult.hidden = false;
      ncmecCheckResult.textContent = 'Asking the NCMEC test service…';
      try {
        const { check } = await fetchJson('/api/ncmec-reports/connection-check', { method: 'POST', body: JSON.stringify({}) });
        const ids = (check.code != null ? ' Code ' + check.code + '.' : '') + (check.httpStatus ? ' HTTP ' + check.httpStatus + '.' : '')
          + (check.requestId ? ' Request-ID ' + check.requestId + '.' : '');
        ncmecCheckResult.textContent = check.ok
          ? check.service + ': reachable, and the details were accepted.' + ids
          : check.service + ': NOT ok. ' + (check.message || 'It refused.') + ids;
        // #5427: a call with no login at all is made first, so a refused account can be told from a refused network.
        if (check.diagnosis && !check.ok) ncmecCheckResult.textContent += ' Without a login it answered HTTP ' + (check.withoutLogin && check.withoutLogin.httpStatus != null ? check.withoutLogin.httpStatus : 'nothing') + '. ' + check.diagnosis;
      } catch (error) {
        ncmecCheckResult.textContent = 'Not checked: ' + error.message;
      } finally {
        ncmecCheckBtn.disabled = false;
      }
    });
    // #5427 slice 3: the whole submission against NCMEC's TEST service with a harmless picture of our own, retracted at the end and never
    // finished. One line per step: ok or not ok, NCMEC's code and the Request-ID; no credential, body or report id.
    const ncmecTestRunBtn = document.getElementById('ncmecTestRunBtn');
    const STEP_WORDS = { open: 'open a report', upload: 'upload the test picture', fileinfo: 'send its details', retract: 'retract the report' };
    ncmecTestRunBtn.addEventListener('click', async () => {
      ncmecTestRunBtn.disabled = true;
      ncmecCheckResult.hidden = false;
      ncmecCheckResult.textContent = 'Running the test submission against the NCMEC test service…';
      try {
        const { run } = await fetchJson('/api/ncmec-reports/test-run', { method: 'POST', body: JSON.stringify({}) });
        const lines = run.steps.map((s) => (s.ok ? 'ok' : 'NOT ok') + ': ' + (STEP_WORDS[s.step] || s.step)
          + (s.code != null ? ' (code ' + s.code + ')' : '') + (s.requestId ? ' Request-ID ' + s.requestId : '')
          + (!s.ok && s.message ? ' ' + s.message : ''));
        ncmecCheckResult.textContent = run.service + ': ' + (run.ok ? 'every step was accepted, and the test report was retracted. ' : 'it did not go through. ')
          + lines.join('; ') + '.';
      } catch (error) {
        ncmecCheckResult.textContent = 'Not run: ' + error.message;
      } finally {
        ncmecTestRunBtn.disabled = false;
      }
    });
    ncmecForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearMsg(ncmecErr, ncmecOk);
      const decisionType = ncmecForm.elements.decisionType.value;
      const note = ncmecForm.elements.note.value.trim();
      let payload;
      try {
        if (decisionType === 'account_suspension') {
          const contentRefsText = ncmecForm.elements.contentRefs.value.trim();
          payload = {
            decisionType,
            suspensionId: ncmecForm.elements.suspensionId.value.trim(),
            ...(contentRefsText ? { contentRefs: parseContentRefs(contentRefsText) } : {}),
          };
        } else {
          payload = {
            decisionType,
            sourceTable: ncmecForm.elements.sourceTable.value.trim(),
            sourceId: ncmecForm.elements.sourceId.value.trim(),
            reportedUserId: ncmecForm.elements.reportedUserId.value.trim(),
          };
        }
      } catch (error) {
        showErr(ncmecErr, error.message);
        return;
      }
      if (note) payload.note = note;
      // Permanent by design (the table rejects any later change), so make
      // the admin confirm before it is written.
      if (!(await window.adminConfirm({ title: 'Record report', message: 'Record this report? It is permanent and cannot be edited or deleted.', confirmLabel: 'Record report' }))) return;
      const submitBtn = ncmecForm.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      try {
        const body = await fetchJson('/api/ncmec-reports', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showOk(ncmecOk, 'Report recorded (' + body.report.reportId + ').');
        ncmecForm.reset();
        syncNcmecFields();
        loadNcmecReports();
      } catch (error) {
        showErr(ncmecErr, error.message);
      } finally {
        submitBtn.disabled = false;
      }
    });

    loadNcmecReports();
  };
})();

// #5320: the two switches for the emails sent when a real person arrives. A look-only admin reads them locked; a person is refused and the box stays hidden.
(function () {
  const box = document.getElementById('operatorAlertsBox');
  if (!box) return;
  const inputs = { new_account: document.getElementById('operatorAlertsNewAccount'), arrival: document.getElementById('operatorAlertsArrival'), state_threshold: document.getElementById('operatorAlertsStateThreshold'), dispute_opened: document.getElementById('operatorAlertsDispute') };
  const note = document.getElementById('operatorAlertsNote');
  const original = note.textContent;
  fetch('/api/auth/admin-operator-alerts').then((response) => (response.ok ? response.json() : null)).then((result) => {
    if (!result) return;
    for (const [kind, input] of Object.entries(inputs)) input.checked = result.switches[kind] !== false;
    box.hidden = false;
    // A look-only admin reads the switches and changes nothing (the server refuses the write as well).
    if (window.__adminRole) window.__adminRole.then((role) => { if (role === 'viewer') for (const input of Object.values(inputs)) input.disabled = true; });
  }).catch(() => {});
  for (const [kind, input] of Object.entries(inputs)) {
    input.addEventListener('change', async () => {
      input.disabled = true;
      try {
        const response = await fetch('/api/auth/admin-set-operator-alerts', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, enabled: input.checked }),
        });
        if (!response.ok) throw new Error(((await response.json().catch(() => null)) || {}).error || 'That did not go through.');
        note.textContent = original;
      } catch (error) {
        input.checked = !input.checked;
        note.textContent = error.message;
      } finally {
        input.disabled = false;
      }
    });
  }
})();
