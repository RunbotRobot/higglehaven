// #4122: the Video-to-3D jobs panel. One admin-only list (GET /api/admin-video-jobs, the latest 50, no paging until
// 50 no longer reaches back a week) and, on a failed job, "Check the saved result" (POST .../check), which shows what
// the provider's output holds and whether saving it would work now. Nothing here changes a job or a credit.
(function () {
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  async function fetchJson(url, options) {
    const response = await fetch(url, options);
    let body;
    try { body = await response.json(); } catch (_) { body = null; }
    if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    return body;
  }

  const REASONS = {
    download_refused: 'The provider refused the download of the finished model.',
    too_big: 'The finished model is over the size limit.',
    not_a_glb: 'The finished file is not a model we accept.',
    no_model_url: 'The provider reported success but gave no file.',
    store_error: 'Saving failed on our side.',
    task_not_successful: 'The provider says the task is not finished successfully.',
    would_save_now: 'The model would be saved if tried now.',
    unreadable: 'The kept reason could not be read.',
  };

  function describe(detail) {
    if (!detail) return '';
    const parts = [REASONS[detail.reason] || String(detail.reason || '')];
    if (detail.httpStatus) parts.push('HTTP ' + detail.httpStatus);
    if (detail.bytes != null) parts.push(detail.bytes + ' bytes');
    if (detail.contentType) parts.push(detail.contentType);
    if (detail.validatorMessage) parts.push(detail.validatorMessage);
    if (detail.outputKeys && detail.outputKeys.length) parts.push('provider output: ' + detail.outputKeys.join(', '));
    if (detail.checkedAt) parts.push('checked ' + detail.checkedAt);
    return parts.filter(Boolean).join(' · ');
  }

  // #5399: the Model attempts list (GET /api/admin-video-jobs/attempts, the latest 100, newest first, from what the server already keeps).
  // Built for today's size: no paging until 100 no longer reaches back a week. A look-only admin reads it too (usernames only).
  const STAGES = {
    waiting: 'Waiting', making: 'Making', failed: 'Failed', finished: 'Model made, nothing after it',
    product_made: 'Product made', abandoned: 'Stopped after the model',
  };
  // #5398: the steps only the browser knew, in the order they happened (a step is noted once per attempt).
  const STEP_LABELS = {
    video_chosen: 'Video chosen', views_shown: 'Saw the four views', view_changed: 'Changed a view', sent: 'Sent', sizes_reached: 'Reached sizes',
    size_typed: 'Typed a size', sides_set_apart: 'Each side apart', turned_with_rings: 'Turned with the rings', left_before_sending: 'Left before sending',
  };
  const attemptsErr = document.getElementById('modelAttemptsErr');
  const attemptsCounts = document.getElementById('modelAttemptsCounts');
  const attemptsWrap = document.getElementById('modelAttemptsWrap');
  function duration(seconds) {
    if (seconds == null) return '';
    if (seconds < 90) return seconds + ' s';
    return Math.round(seconds / 60) + ' min';
  }
  function countText(label, c) {
    return label + ': ' + c.started + ' started, ' + c.finished + ' finished, ' + c.failed + ' failed, ' + c.abandoned + ' stopped, ' + c.products + ' products';
  }
  async function loadAttempts() {
    attemptsErr.hidden = true;
    attemptsCounts.textContent = 'Loading…';
    try {
      const body = await fetchJson('/api/admin-video-jobs/attempts');
      attemptsCounts.textContent = countText('Last 7 days', body.counts.last7Days) + ' · ' + countText('last 30 days', body.counts.last30Days)
        + (body.attempts.length === 0 ? ' · No attempts yet.' : '');
      attemptsWrap.innerHTML = body.attempts.length === 0 ? '' : '<table><thead><tr><th>Started</th><th>Seller</th><th>How far</th><th>Took</th><th>Then</th><th>Steps</th><th>Product</th></tr></thead><tbody>'
        + body.attempts.map((a) => '<tr>'
          + '<td>' + escapeHtml(a.startedAt) + '</td>'
          + '<td>' + escapeHtml(a.username || '') + '</td>'
          + '<td>' + escapeHtml(STAGES[a.stage] || a.stage) + '</td>'
          + '<td>' + escapeHtml(duration(a.seconds)) + '</td>'
          + '<td>' + escapeHtml(a.message || '') + '</td>'
          + '<td>' + escapeHtml((a.steps || []).map((x) => STEP_LABELS[x.step] || x.step).join(' → ')) + '</td>'
          + '<td>' + (a.product
            ? (a.product.imageUrl ? '<img class="attempt-still" src="' + escapeHtml(a.product.imageUrl) + '" alt="" width="40" height="40"> ' : '')
              + escapeHtml(a.product.name) + (a.product.removed ? ' (removed)' : '')
            : '') + '</td>'
          + '</tr>').join('')
        + '</tbody></table>';
    } catch (e) {
      attemptsErr.textContent = e.message;
      attemptsErr.hidden = false;
      attemptsCounts.textContent = '';
    }
  }

  const err = document.getElementById('videoJobsErr');
  const wrap = document.getElementById('videoJobsWrap');
  const countLine = document.getElementById('videoJobsCountLine');
  const balanceLine = document.getElementById('videoJobsBalanceLine');

  async function load() {
    loadAttempts();
    err.hidden = true;
    countLine.textContent = 'Loading…';
    try {
      const body = await fetchJson('/api/admin-video-jobs');
      // #5269: the provider's own account has run out; builders are told it is a problem on our side, so say it here first.
      balanceLine.hidden = !body.providerOutOfBalanceAt;
      balanceLine.textContent = body.providerOutOfBalanceAt
        ? 'The model provider said its account is out of balance (' + body.providerOutOfBalanceAt + '). Until it is topped up, model generation tells builders it is not available and refunds their credit.'
        : '';
      countLine.textContent = body.jobs.length === 0 ? 'No jobs yet.' : body.jobs.length + ' jobs' + (body.jobs.length >= body.limit ? ' (the latest ' + body.limit + ')' : '');
      wrap.innerHTML = body.jobs.length === 0 ? '' : '<table><thead><tr><th>Started</th><th>Builder</th><th>Status</th><th>Why</th><th></th></tr></thead><tbody>'
        + body.jobs.map((job) => '<tr data-job="' + escapeHtml(job.jobId) + '">'
          + '<td>' + escapeHtml(job.createdAt) + '</td>'
          + '<td>' + escapeHtml(job.username || '') + '</td>'
          + '<td>' + escapeHtml(job.status) + '</td>'
          + '<td class="video-job-why">' + escapeHtml(describe(job.detail) || job.message || '') + '</td>'
          + '<td>' + (job.canCheck ? '<button class="secondary" data-check="' + escapeHtml(job.jobId) + '">Check the saved result</button>' : '') + '</td>'
          + '</tr>').join('')
        + '</tbody></table>';
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      countLine.textContent = '';
    }
  }

  async function check(button) {
    const jobId = button.dataset.check;
    button.disabled = true;
    err.hidden = true;
    try {
      const result = await fetchJson('/api/admin-video-jobs/' + encodeURIComponent(jobId) + '/check', { method: 'POST' });
      const cell = button.closest('tr').querySelector('.video-job-why');
      cell.textContent = describe(result.detail);
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  wrap.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-check]');
    if (button) check(button);
  });
  document.getElementById('videoJobsRefreshBtn').addEventListener('click', load);

  window.__adminDashboardPanels = window.__adminDashboardPanels || {};
  window.__adminDashboardPanels['video-jobs'] = load;
})();

// #4198: the Landlet overrides panel's "Items off their lándlet" check: a read-only list from
// GET /api/admin-items-outside-landlets (one row per lándlet with something outside, a few examples each).
(function () {
  const btn = document.getElementById('outsideItemsBtn');
  if (!btn) return;
  const err = document.getElementById('outsideItemsErr');
  const count = document.getElementById('outsideItemsCount');
  const wrap = document.getElementById('outsideItemsWrap');
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  btn.addEventListener('click', async () => {
    err.hidden = true;
    btn.disabled = true;
    count.textContent = 'Checking…';
    try {
      const response = await fetch('/api/admin-items-outside-landlets');
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      count.textContent = body.outsideItems + ' of ' + body.checkedItems + ' items stand outside their lándlet';
      wrap.innerHTML = body.landlets.length === 0 ? '' : '<table><thead><tr><th>Lándlet</th><th>Owner</th><th>Outside</th><th>Of</th><th>Examples (product at x, y)</th></tr></thead><tbody>'
        + body.landlets.map((row) => '<tr><td>' + esc(row.landletId) + '</td><td>' + esc(row.owner || '') + '</td><td>' + row.outside + '</td><td>' + row.items + '</td><td>'
          + row.examples.map((e) => esc((e.product || 'item') + ' at ' + e.x + ', ' + e.y)).join('; ') + '</td></tr>').join('')
        + '</tbody></table>';
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      count.textContent = '';
    } finally {
      btn.disabled = false;
    }
  });
})();
