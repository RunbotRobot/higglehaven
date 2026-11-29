(function () {
  const API = '/api/control-room';
  const POLL_MS = 15000;
  // Owner feedback: "Let's make a quick-look tab in the Control Room that
  // shows the single most important thing needed from me with a textarea
  // for me to respond." Not a real task status — a synthetic tab value
  // render() special-cases (see renderQuickLook/pickQuickLookTask below)
  // rather than a filterStatus that ever reaches the API.
  const QUICK_LOOK = '__quicklook__';
  let tasks = [];
  let totalTasks = 0;
  let filterStatus = '';
  // #1858: same monotonic-token supersede-guard idiom used throughout
  // src/main.js (friendsLoadToken, notificationsLoadToken, etc.) -- without
  // it, a slow tab-switch request landing after a faster, more recent one
  // overwrites tasks/totalTasks with results scoped to a filter that's no
  // longer the active one, and render() then filters the freshly-assigned
  // (wrong) tasks against the current filterStatus.
  let tasksLoadToken = 0;
  let searchTerm = '';
  const expanded = new Set();
  const repliesCache = new Map(); // taskId -> replies array
  // #1908: per-taskId monotonic-token guard, same idiom as tasksLoadToken
  // above -- loadReplies(id) is called from the toggle-expand handler, the
  // jump-to-task handler, the reply-send flow, and the 15s poll (for every
  // expanded card), all of which can race on the same taskId. Without this,
  // a slow poll response for a task can land after a newer reply-send
  // response for that same task and overwrite repliesCache with stale data,
  // hiding a reply that was just posted.
  const repliesLoadTokens = new Map(); // taskId -> token
  // Full re-renders happen often (polling, expanding a card, any mutation)
  // and rebuild every card's HTML from scratch — including a reply
  // textarea mid-draft. Without this, an in-flight loadReplies() finishing
  // right after someone starts typing wipes what they typed before they
  // can click Send (found via this page's own e2e test flaking on exactly
  // that race). Tracked by task id, restored into the fresh textarea's
  // initial content on every render, cleared once that reply actually
  // sends.
  const drafts = new Map(); // taskId -> in-progress reply text
  // #1398: same rebuild-wipes-mid-edit race as `drafts` above, for the
  // adjacent reply "From" input -- it sits in the same reply-row but never
  // got the same draft-preservation treatment.
  const fromDrafts = new Map(); // taskId -> in-progress reply "from" value

  const listEl = document.getElementById('list');
  const statusLine = document.getElementById('statusLine');
  const errLine = document.getElementById('errLine');

  function showError(message) {
    errLine.hidden = false;
    errLine.textContent = message;
  }

  // Grows the new-task textarea to fit its content instead of scrolling
  // horizontally (owner feedback) — reset to 'auto' first so a shrink
  // (backspacing a wrapped line away) actually shrinks the box back down,
  // not just ratchets taller forever off scrollHeight's own prior value.
  function autoGrowTextarea(el) {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }
  function clearError() {
    errLine.hidden = true;
    errLine.textContent = '';
  }

  async function apiCall(path, options) {
    const response = await fetch(API + path, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options && options.headers) },
    });
    let body = null;
    try { body = await response.json(); } catch (_) { /* no body */ }
    if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
    return body;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function relativeTime(iso) {
    if (!iso) return '';
    const diffMs = Date.now() - new Date(iso).getTime();
    const mins = Math.round(diffMs / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    const hours = Math.round(mins / 60);
    if (hours < 24) return hours + 'h ago';
    return Math.round(hours / 24) + 'd ago';
  }

  function taskById(number) {
    return tasks.find((t) => t.number === number);
  }

  // Owner feedback (control room note 96d6d08c, 2026-09-28): "Inline
  // mentions of tasks (such as #668) need to be links to see the card in
  // the control room." A `#123`-style reference typed into a title/note/
  // reply was plain text with nowhere to go; this turns it into the same
  // clickable `data-jump-to` chip the "Blocked on #n" pill and sub-issue
  // chips already use (see their own comments above), so tapping it jumps
  // to that card the same way. Only linkifies a mention that actually
  // resolves to a loaded task; an unresolved `#N` (a typo, or a task
  // outside this board's up-to-500-row window) stays plain text.
  //
  // Takes the *raw*, unescaped text and does its own escaping of every
  // segment — found via #1537: an earlier version ran this regex on
  // escapeHtml's own output instead, on the theory that "`#`/digits never
  // appear in escapeHtml's own replacement set, so this can't reintroduce
  // anything it escaped." That reasoning missed that the apostrophe
  // entity itself, `&#39;`, literally contains the substring `#39` — so
  // any text with an apostrophe near a loaded task numbered so its digits
  // lined up after that `#` got its apostrophe corrupted into a bogus
  // jump-chip. Escaping only the plain-text segments between real `#N`
  // matches (and the matched text itself) avoids ever running this regex
  // over escapeHtml's own entity syntax.
  function linkifyMentions(rawText) {
    const text = String(rawText == null ? '' : rawText);
    const regex = /#(\d+)/g;
    let lastIndex = 0;
    let html = '';
    let match;
    while ((match = regex.exec(text))) {
      const target = taskById(Number(match[1]));
      if (!target) continue;
      html += escapeHtml(text.slice(lastIndex, match.index));
      html += '<span class="chip-jump" data-jump-to="' + match[1] + '">' + escapeHtml(match[0]) + '</span>';
      lastIndex = match.index + match[0].length;
    }
    html += escapeHtml(text.slice(lastIndex));
    return html;
  }

  // Owner feedback (#ce3d9c55): "make the subtasks listed below a tracking
  // task header clickable, linking to that task" — reuses the same
  // data-jump-to click handling PR #699 added for the "Blocked on #n" pill
  // (see the listEl click listener below), rather than a second mechanism.
  // Only clickable when the sub-issue's own task is actually loaded (`sub`)
  // — a summary-only reference to a task this board hasn't fetched (yet, or
  // ever) has nowhere to jump to, so it stays plain text, same as before.
  function subIssueChips(task) {
    if (!task.subIssues || !task.subIssues.length) return '';
    return task.subIssues.map((n) => {
      const sub = taskById(n);
      const mark = sub ? (sub.status === 'done' ? '✓' : '○') : '';
      const summary = task.subIssueSummaries && task.subIssueSummaries[n];
      const attrs = (summary ? ' title="' + escapeHtml(summary) + '"' : '') +
        (sub ? ' data-jump-to="' + n + '"' : '');
      return '<span class="chip' + (sub ? ' chip-jump' : '') + '"' + attrs + '>' +
        mark + ' #' + n + '</span>';
    }).join('');
  }

  // Owner feedback (#8fc45660): a task card showed no number at all, only
  // its title -- but the owner already refers to tasks by number in their
  // own replies ("#646", "N43") and this Control Room's own reply/tracking
  // conventions do the same. A GitHub-issue-backed task carries `number`;
  // a message-shaped feedback/question note carries `noteNumber` instead
  // (this board's own sequential "N" numbering, distinct from GitHub's) —
  // the create API now auto-assigns one for exactly that shape of task
  // (see docs/API.md's POST /api/control-room/tasks), so this only ever
  // renders nothing for a kind this board doesn't number at all.
  function taskNumberLabel(task) {
    if (task.number != null) return '#' + task.number;
    if (task.noteNumber != null) return 'N' + task.noteNumber;
    return '';
  }

  // #2206: url got the card-title link treatment and imageUrl got a
  // dedicated thumbnail (#1110), but pr (served from the pr_url column,
  // see worker/index.js) had no rendering anywhere -- a session's own
  // pr_url write (routine on task completion, per AGENTS.md's Control Room
  // conventions) was write-only from the board's own side. Mirrors the
  // existing url link's <a> treatment; pulls the PR number out of a
  // github.com .../pull/<n> URL for a readable label, falling back to a
  // bare "PR" for any other host.
  function prChip(task) {
    if (!task.pr) return '';
    const match = /\/pull\/(\d+)/.exec(task.pr);
    const label = match ? 'PR #' + match[1] : 'PR';
    return '<a class="chip" href="' + escapeHtml(task.pr) + '" target="_blank" rel="noopener">' + label + '</a>';
  }

  // Owner feedback (#f16fac53): waitingOn isn't only 'owner'/'claude' — a
  // tracking task (e.g. #326) sets it to another task's own GitHub issue
  // number (as a string, e.g. "583") to mean "blocked on that task", which
  // this used to render as the generic "Ready for Claude" pill (the plain
  // `!== 'owner'` fallback below), giving no indication anything was
  // actually blocking it. Rendered as its own clickable pill instead;
  // data-jump-to (handled in the click listener below) is what makes
  // tapping it actually jump to the blocking task's own card.
  // Owner feedback: tracking tasks needed a third waitingOn value distinct
  // from a single "blocked on #n" link above -- 'subtasks' means "waiting on
  // this task's own subIssues generally", set from the new button below
  // rather than by pointing at any one of them.
  function waitingBadge(task) {
    if (task.status === 'done') return '';
    if (task.waitingOn === 'owner') {
      // #2254: AGENTS.md documents this exact failure mode -- a card whose
      // owner already spoke last (the real reply thread, not the note,
      // which is history -- see this file's own note on why `note` is
      // never a signal to act on by itself) with no session reply
      // following still sitting at waitingOn: 'owner'. Ordinarily
      // unreachable through the real API as of this fix (a reply from the
      // owner while waitingOn is already 'owner' auto-clears it in the same
      // request, same as a direct-D1 write bypassing that logic), so this
      // is a safety-net signal for exactly that bypass, not the common
      // case -- and that bypass is just as reachable on an in_progress
      // card as a queued one (#2700), so this doesn't gate on status the
      // way the outer waitingOn === 'owner' check above doesn't either
      // (status is already guaranteed non-done by the function's own
      // first line).
      if (task.lastReplyFrom === 'owner') {
        return '<span class="pill pill-waiting-owner-unexplained">Waiting on: Owner (unexplained)</span>';
      }
      return '<span class="pill pill-waiting-owner">Waiting on: Owner</span>';
    }
    if (task.waitingOn === 'subtasks') return '<span class="pill pill-waiting-subtasks">Waiting on: Subtasks</span>';
    if (task.waitingOn && task.waitingOn !== 'claude') {
      return '<span class="pill pill-blocked-on" data-jump-to="' + escapeHtml(task.waitingOn) + '">Blocked on #' + escapeHtml(task.waitingOn) + '</span>';
    }
    // #913: the "Ready for Claude" default below is only meaningful for a
    // queued card -- an in_progress card with no explicit waitingOn just
    // means someone's already on it, not that it's newly actionable. Render
    // nothing rather than a false-positive green light in that case (same
    // "quiet unless an actual explicit wait" rule this badge already
    // follows for status === 'done' above).
    if (task.status === 'in_progress') return '';
    return '<span class="pill pill-waiting-claude">Ready for Claude</span>';
  }

  // #1269: AGENTS.md's own Control Room section documents this exact
  // badge ("a kind: 'question' task still showing status: 'queued' is
  // unanswered; the board itself renders it with an inline 'Needs your
  // answer' tag") but it was never actually built into this real,
  // N31-era page -- it only ever existed on the old, decommissioned
  // Claude-Artifact board this page replaced. Restoring it rather than
  // inventing new behavior, since the owner already approved this exact
  // condition once.
  function needsAnswerBadge(task) {
    if (task.kind !== 'question' || task.status !== 'queued') return '';
    return '<span class="pill pill-needs-answer">Needs your answer</span>';
  }

  // #2403: the status pill printed the raw snake_case status value
  // (e.g. "in_progress") as its own display text -- every other place this
  // same tri-state value appears in this file (tab bar, action buttons)
  // already shows a human label. Keep task.status itself for the CSS class
  // so .pill-in_progress styling is untouched; only the text changes.
  const STATUS_LABELS = { queued: 'Queued', in_progress: 'In progress', done: 'Done' };
  function statusLabel(status) {
    return STATUS_LABELS[status] || status;
  }

  function matchesSearch(task) {
    if (!searchTerm) return true;
    const haystack = [task.title, task.note, task.session, task.tag, task.from]
      .filter(Boolean).join(' ').toLowerCase();
    return searchTerm.split(/\s+/).every((word) => haystack.includes(word));
  }

  function threadEntries(task, replies) {
    const entries = [];
    if (task.note) {
      // #2720: a bug-report card's own screenshot (task.imageUrl) otherwise
      // only ever renders as the tiny 28x28 card-head thumbnail -- carrying
      // it onto the note's own thread entry reuses the existing
      // `<img class="msg-img">` treatment every reply's imageUrl already
      // gets (see the threadHtml map below), giving the note a full-size
      // preview once the card is expanded, with no new markup needed. Any
      // other kind's card with both a note and an imageUrl benefits the
      // same way -- not special-cased to kind === 'bug-report' alone.
      entries.push({ from: task.noteAuthor || task.session || task.from || '', text: task.note, at: task.noteUpdatedAt || task.updatedAt, imageUrl: task.imageUrl });
    }
    (replies || []).forEach((r) => entries.push({ from: r.from, text: r.text, at: r.createdAt, imageUrl: r.imageUrl }));
    return entries.sort((a, b) => new Date(a.at) - new Date(b.at));
  }

  // #2720: the one visible place a task's `kind` wasn't already surfaced
  // as its own badge (needsAnswerBadge covers 'question'; every
  // GitHub-backed/feedback kind is implicit from its number/chip/url) --
  // a bug report has none of those, so without this it's indistinguishable
  // from an ordinary owner-posted feedback note at a glance.
  // #2819: same gap for a voice-chat conduct report (worker/lib/social.js's
  // handleVoiceReportCreate) -- reuses the same pill styling as bug-report
  // (just its own label/color below) rather than inventing a new visual
  // language for "a trust-and-safety item that needs a human look."
  const CONDUCT_REPORT_LABELS = {
    'nearby-chat-report': 'Nearby chat report',
    'direct-message-report': 'Direct message report',
    'sign-post-report': 'Sign-post report',
    'product-review-report': 'Review report',
    'bundle-report': 'Bundle report',
  };

  function kindBadge(task) {
    if (task.kind === 'bug-report') return '<span class="pill pill-bug-report">Bug report</span>';
    if (task.kind === 'voice-report') return '<span class="pill pill-voice-report">Voice report</span>';
    // #4783: every other conduct report the same, with its own label (they read as owner notes before).
    const conduct = CONDUCT_REPORT_LABELS[task.kind];
    if (conduct) return `<span class="pill pill-voice-report">${conduct}</span>`;
    return '';
  }

  function renderCard(task) {
    const isOpen = expanded.has(task.id);
    const replies = repliesCache.get(task.id);
    // #1584: task.id is a caller-supplied field (POST /api/control-room/tasks'
    // `id`) with no character restriction server-side, unlike every other
    // field rendered in this template -- escape it once here rather than at
    // each of the many HTML-attribute interpolation sites below, which all
    // use this escaped copy (JS Map lookups below still key off the raw id).
    const safeId = escapeHtml(task.id);
    const linkTitle = task.url
      ? '<a href="' + escapeHtml(task.url) + '" target="_blank" rel="noopener">' + escapeHtml(task.title) + '</a>'
      : escapeHtml(task.title);

    let body = '';
    if (isOpen) {
      const entries = threadEntries(task, replies);
      const threadHtml = entries.length
        ? entries.map((e) => (
            '<div class="msg"><div class="msg-head">' + escapeHtml(e.from || '(unknown)') +
            ' · ' + relativeTime(e.at) + '</div><div class="msg-text">' + linkifyMentions(e.text) + '</div>' +
            (e.imageUrl ? '<img class="msg-img" src="' + escapeHtml(e.imageUrl) + '" alt="" />' : '') +
            '</div>'
          )).join('')
        : '<div class="meta">No messages yet.</div>';

      body = '<div class="body">' +
        '<div class="thread">' + (replies === undefined ? '<div class="meta">Loading thread…</div>' : threadHtml) + '</div>' +
        '<div class="actions">' +
          '<button class="secondary" data-action="status" data-value="in_progress" data-task="' + safeId + '">In progress</button>' +
          '<button class="secondary" data-action="status" data-value="queued" data-task="' + safeId + '">Requeue</button>' +
          '<button class="secondary" data-action="status" data-value="done" data-task="' + safeId + '">Mark done</button>' +
          '<button class="secondary" data-action="waitingClaude" data-task="' + safeId + '">Ready for Claude</button>' +
          (task.subIssues && task.subIssues.length
            ? '<button class="secondary" data-action="waitingSubtasks" data-task="' + safeId + '">Waiting on: Subtasks</button>'
            : '') +
          '<button class="secondary" data-action="waitingOwner" data-task="' + safeId + '">Waiting on: Owner…</button>' +
          '<button class="secondary" data-action="toggleViewed" data-task="' + safeId + '">' +
            (task.viewed ? 'Mark unviewed' : 'Mark viewed') +
          '</button>' +
          (task.tag ? '<button class="secondary" data-action="clearTag" data-task="' + safeId + '">Clear tag</button>' : '') +
        '</div>' +
        '<div class="reply-row">' +
          '<input name="replyFrom" data-reply-from="' + safeId + '" value="' + escapeHtml(fromDrafts.get(task.id) || 'owner') + '" />' +
          '<textarea placeholder="Reply…" data-reply-text="' + safeId + '">' + escapeHtml(drafts.get(task.id) || '') + '</textarea>' +
          '<button data-action="reply" data-task="' + safeId + '">Send</button>' +
        '</div>' +
      '</div>';
    }

    return '<div class="card' + (isOpen ? ' open' : '') + '" data-task-id="' + safeId + '">' +
      '<div class="card-head" data-toggle="' + safeId + '">' +
        (taskNumberLabel(task) ? '<span class="chip">' + escapeHtml(taskNumberLabel(task)) + '</span>' : '') +
        prChip(task) +
        (task.viewed ? '' : '<span class="pill pill-unviewed">New</span>') +
        (task.imageUrl ? '<img class="card-thumb" src="' + escapeHtml(task.imageUrl) + '" alt="" />' : '') +
        '<span class="title">' + linkTitle + '</span>' +
        '<span class="pill pill-' + escapeHtml(task.status) + '">' + escapeHtml(statusLabel(task.status)) + '</span>' +
        (task.tag ? '<span class="pill pill-tag">' + escapeHtml(task.tag) + '</span>' : '') +
        kindBadge(task) +
        needsAnswerBadge(task) +
        waitingBadge(task) +
        (task.session ? '<span class="meta">' + escapeHtml(task.session) + '</span>' : '') +
        '<span class="meta">' + relativeTime(task.createdAt) + '</span>' +
      '</div>' +
      (subIssueChips(task) ? '<div style="margin-top:6px">' + subIssueChips(task) + '</div>' : '') +
      body +
    '</div>';
  }

  // waitingOn:'owner' is already this board's own existing signal for "a
  // Claude session says it needs the owner" (see waitingBadge's own
  // comment) — not a new heuristic invented for this tab, just the one
  // already-intentional field that means exactly that. Oldest updatedAt
  // first: the longest-neglected ask is the most overdue, not necessarily
  // whichever was posted most recently. Only searches the same up-to-500
  // most-recently-updated tasks `tasks` itself is capped to (see render's
  // own "list capped at" note) — a genuinely stale, long-unanswered ask
  // outside that window would need a real total/pagination redesign to
  // reach, which this tab doesn't attempt to solve on its own.
  function pickQuickLookTask() {
    const waitingOnOwner = tasks.filter((t) => t.status !== 'done' && t.waitingOn === 'owner');
    if (waitingOnOwner.length === 0) return null;
    return waitingOnOwner.slice().sort((a, b) => new Date(a.updatedAt) - new Date(b.updatedAt))[0];
  }

  function renderQuickLook() {
    statusLine.textContent = 'Quick Look — the one thing that has been waiting on you the longest';
    const task = pickQuickLookTask();
    if (!task) {
      listEl.innerHTML = '<div class="empty">Nothing is waiting on you right now.</div>';
      return;
    }
    // Always shown expanded (thread + reply box) — there is no separate
    // "open this one" step for a tab whose entire point is showing the one
    // task and a textarea to answer it. Replying bumps its own updatedAt
    // without clearing waitingOn, so pickQuickLookTask naturally advances
    // to the next-longest-waiting task once this one's been answered,
    // rather than needing this tab to track "already handled" itself.
    expanded.add(task.id);
    if (!repliesCache.has(task.id)) loadReplies(task.id);
    setListHTML(renderCard(task));
  }

  // Owner feedback: "the keyboard occasionally disappears" while typing a
  // reply -- every poll tick (and any mutation) rebuilds #list's innerHTML
  // from scratch, destroying and recreating the reply <textarea> (and, per
  // #1398, the adjacent "From" <input>) mid-keystroke. `drafts`/`fromDrafts`
  // already preserve the typed *value* across that rebuild, but never the
  // focus/cursor -- losing focus on either field is exactly what makes a
  // mobile browser dismiss its on-screen keyboard. This wraps every #list
  // innerHTML rewrite so whichever reply field is currently focused gets
  // refocused (cursor position included) once the new DOM node exists.
  function setListHTML(html) {
    const active = document.activeElement;
    const activeIsReplyText = active && listEl.contains(active) && active.matches('textarea[data-reply-text]');
    const activeIsReplyFrom = active && listEl.contains(active) && active.matches('input[data-reply-from]');
    const focusState = activeIsReplyText
      ? { selector: 'textarea[data-reply-text="', taskId: active.dataset.replyText, selectionStart: active.selectionStart, selectionEnd: active.selectionEnd }
      : activeIsReplyFrom
        ? { selector: 'input[data-reply-from="', taskId: active.dataset.replyFrom, selectionStart: active.selectionStart, selectionEnd: active.selectionEnd }
        : null;
    listEl.innerHTML = html;
    if (focusState) {
      // #2526: taskId can come from a direct-D1-written row whose id skipped
      // the HTTP API's controlRoomTaskIdValue regex -- escape it so a quote
      // or other selector metacharacter doesn't throw a SyntaxError here.
      const el = listEl.querySelector(focusState.selector + CSS.escape(focusState.taskId) + '"]');
      if (el) {
        el.focus();
        el.setSelectionRange(focusState.selectionStart, focusState.selectionEnd);
      }
    }
  }

  function render() {
    if (filterStatus === QUICK_LOOK) {
      renderQuickLook();
      return;
    }
    const visible = tasks
      .filter((t) => (filterStatus ? t.status === filterStatus : true))
      .filter(matchesSearch);
    statusLine.textContent = totalTasks + ' tasks total · ' + visible.length + ' shown' +
      (tasks.length < totalTasks ? ' (list capped at the ' + tasks.length + ' most recently updated)' : '');
    setListHTML(visible.length
      ? visible.map(renderCard).join('')
      : '<div class="empty">Nothing here.</div>');
  }

  async function loadTasks() {
    const myLoadToken = ++tasksLoadToken;
    try {
      // #988: the server already validates and scopes both the row list and
      // `total` to this filter (controlRoomStatusValue, #915/#986) -- QUICK_LOOK
      // is excluded per its own comment above (a synthetic client-only value
      // that must never reach the API).
      const query = (filterStatus && filterStatus !== QUICK_LOOK)
        ? '?status=' + encodeURIComponent(filterStatus)
        : '';
      const data = await apiCall('/tasks' + query);
      if (myLoadToken !== tasksLoadToken) return; // superseded while loading — a newer call owns the board now
      tasks = data.tasks;
      totalTasks = data.total;
      clearError();
      render();
    } catch (error) {
      if (myLoadToken !== tasksLoadToken) return; // superseded while loading — a newer call owns the board now
      showError('Could not load tasks: ' + error.message);
    }
  }

  async function loadReplies(taskId) {
    const myLoadToken = (repliesLoadTokens.get(taskId) || 0) + 1;
    repliesLoadTokens.set(taskId, myLoadToken);
    try {
      const data = await apiCall('/tasks/' + encodeURIComponent(taskId) + '/replies');
      if (repliesLoadTokens.get(taskId) !== myLoadToken) return; // superseded while loading
      repliesCache.set(taskId, data.replies);
      render();
    } catch (error) {
      if (repliesLoadTokens.get(taskId) !== myLoadToken) return; // superseded while loading
      showError('Could not load replies: ' + error.message);
    }
  }

  listEl.addEventListener('input', (event) => {
    const el = event.target.closest('[data-reply-text]');
    if (el) drafts.set(el.dataset.replyText, el.value);
    const fromEl = event.target.closest('[data-reply-from]');
    if (fromEl) fromDrafts.set(fromEl.dataset.replyFrom, fromEl.value);
  });


  // #4522: a required reason is asked for in the page's own dialog, not window.prompt() (a phone browser can
  // suppress a native prompt, which answered null at once, so the button did nothing and said nothing).
  // Resolves the trimmed text, or '' for Cancel, Escape, the backdrop or an empty answer.
  function askReason(title, label) {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'reason-dialog';
      const form = document.createElement('form');
      form.method = 'dialog';
      const heading = document.createElement('h3');
      heading.textContent = title;
      const field = document.createElement('label');
      field.textContent = label;
      const input = document.createElement('textarea');
      input.className = 'reason-input';
      input.rows = 3;
      input.required = true;
      field.append(input);
      const toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'secondary reason-cancel';
      cancel.textContent = 'Cancel';
      const ok = document.createElement('button');
      ok.type = 'submit';
      ok.className = 'reason-ok';
      ok.textContent = 'Save';
      toolbar.append(cancel, ok);
      form.append(heading, field, toolbar);
      dialog.append(form);
      document.body.append(dialog);
      let answer = '';
      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', () => { answer = input.value.trim(); });
      dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
      dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
      dialog.showModal();
      input.focus();
    });
  }

  listEl.addEventListener('click', async (event) => {
    // Checked before data-toggle below: the "Blocked on #n" pill (see
    // waitingBadge) sits inside a card-head, which itself carries
    // data-toggle for expand/collapse — closest() would otherwise also
    // match that ancestor. Returning here instead of falling through means
    // a tap only ever jumps, never also toggles the card it's tapped from.
    const jumpBtn = event.target.closest('[data-jump-to]');
    if (jumpBtn) {
      const jumpToNumber = Number(jumpBtn.dataset.jumpTo);
      let target = taskById(jumpToNumber);
      // Clear whatever tab/search would otherwise hide the target task —
      // "jump to it" should work even from a filtered view, not just when
      // the tab/search already happens to include it.
      filterStatus = '';
      document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.status === ''));
      searchTerm = '';
      document.getElementById('search').value = '';
      if (!target) {
        // loadTasks scopes its own fetch to the active tab's status
        // server-side (#988), not just the client-side render -- the
        // target may simply not be in `tasks` yet rather than not
        // existing at all. Reload now that the filter above is cleared,
        // then retry once before giving up.
        await loadTasks();
        target = taskById(jumpToNumber);
        if (!target) return;
      }
      expanded.add(target.id);
      if (!repliesCache.has(target.id)) loadReplies(target.id);
      render();
      // #2526: see setListHTML's own comment above -- target.id may contain
      // a selector metacharacter if written via the direct-D1 fallback.
      const targetEl = listEl.querySelector('[data-task-id="' + CSS.escape(target.id) + '"]');
      if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const toggle = event.target.closest('[data-toggle]');
    if (toggle) {
      const id = toggle.dataset.toggle;
      if (expanded.has(id)) {
        expanded.delete(id);
      } else {
        expanded.add(id);
        if (!repliesCache.has(id)) loadReplies(id);
      }
      render();
      return;
    }

    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    const taskId = actionBtn.dataset.task;
    const action = actionBtn.dataset.action;
    try {
      if (action === 'status') {
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', status: actionBtn.dataset.value }),
        });
      } else if (action === 'waitingClaude') {
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', waitingOn: 'claude' }),
        });
      } else if (action === 'waitingSubtasks') {
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', waitingOn: 'subtasks' }),
        });
      } else if (action === 'waitingOwner') {
        const reason = await askReason('Waiting on the owner', 'Reason for waiting on the owner (required):');
        if (!reason) return;
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', waitingOn: 'owner', reason }),
        });
      } else if (action === 'clearTag') {
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', tag: null }),
        });
      } else if (action === 'toggleViewed') {
        const task = tasks.find((t) => t.id === taskId);
        await apiCall('/tasks/' + encodeURIComponent(taskId), {
          method: 'PATCH', body: JSON.stringify({ caller: 'owner', viewed: !(task && task.viewed) }),
        });
      } else if (action === 'reply') {
        // #2526: see setListHTML's own comment above -- taskId may contain
        // a selector metacharacter if written via the direct-D1 fallback.
        const textEl = listEl.querySelector('[data-reply-text="' + CSS.escape(taskId) + '"]');
        const fromEl = textEl.closest('.reply-row').querySelector('input[name="replyFrom"]');
        const text = textEl.value.trim();
        if (!text) return;
        await apiCall('/tasks/' + encodeURIComponent(taskId) + '/replies', {
          method: 'POST', body: JSON.stringify({ from: fromEl.value.trim() || 'owner', text }),
        });
        textEl.value = '';
        drafts.delete(taskId);
        fromDrafts.delete(taskId);
        repliesCache.delete(taskId);
        await loadReplies(taskId);
      }
      clearError();
      await loadTasks();
    } catch (error) {
      showError(error.message);
    }
  });

  document.getElementById('tabs').addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-status]');
    if (!btn) return;
    filterStatus = btn.dataset.status;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b === btn));
    loadTasks();
  });

  document.getElementById('search').addEventListener('input', (event) => {
    searchTerm = event.target.value.trim().toLowerCase();
    render();
  });

  document.getElementById('grantAdminBtn').addEventListener('click', async () => {
    const emailEl = document.getElementById('grantAdminEmail');
    const statusEl = document.getElementById('grantAdminStatus');
    const email = emailEl.value.trim();
    if (!email) return;
    statusEl.textContent = 'Working…';
    try {
      const response = await fetch('/api/auth/grant-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      statusEl.textContent = (body.user.email || email) + ' is now an admin.';
      emailEl.value = '';
      await loadAdmins();
    } catch (error) {
      statusEl.textContent = 'Error: ' + error.message;
    }
  });

  const adminsListEl = document.getElementById('adminsList');
  let adminsLoadToken = 0;
  async function loadAdmins() {
    const myLoadToken = ++adminsLoadToken;
    try {
      const response = await fetch('/api/auth/admins');
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error((body && body.error) || ('Request failed (' + response.status + ')'));
      if (myLoadToken !== adminsLoadToken) return;
      adminsListEl.innerHTML = body.admins.map((a) =>
        '<div>' + escapeHtml(a.email) +
          (a.username ? ' (' + escapeHtml(a.username) + ')' : '') +
          ' <span class="meta">· admin since ' + relativeTime(a.adminGrantedAt || a.createdAt) + '</span></div>'
      ).join('') || 'No admins found.';
    } catch (error) {
      if (myLoadToken !== adminsLoadToken) return;
      adminsListEl.textContent = 'Error: ' + error.message;
    }
  }
  document.getElementById('refreshAdminsBtn').addEventListener('click', loadAdmins);

  const composeTitleEl = document.querySelector('.compose-row textarea[name="title"]');
  composeTitleEl.addEventListener('input', () => autoGrowTextarea(composeTitleEl));

  document.getElementById('composeBtn').addEventListener('click', async () => {
    const row = document.querySelector('.compose-row');
    const from = row.querySelector('input[name="from"]').value.trim() || 'owner';
    const kind = row.querySelector('select[name="kind"]').value;
    const title = composeTitleEl.value.trim();
    if (!title) return;
    try {
      await apiCall('/tasks', { method: 'POST', body: JSON.stringify({ from, kind, title }) });
      composeTitleEl.value = '';
      autoGrowTextarea(composeTitleEl);
      clearError();
      await loadTasks();
    } catch (error) {
      showError(error.message);
    }
  });

  loadTasks();
  loadAdmins();
  setInterval(() => {
    // #2883: this is a plain always-on setInterval with no Page
    // Visibility handling -- a forgotten-open/backgrounded admin tab kept
    // hitting /tasks (+ one /replies call per expanded card) every
    // POLL_MS indefinitely, against the same D1 database #2868's own
    // voiceChat.js poll already drove to its free-tier daily row-read cap
    // once today. Same fix as that one: skip the network calls while
    // hidden, resume on the very next tick once visible again (document.
    // hidden is read fresh each tick, so no separate visibilitychange
    // listener is needed).
    if (document.hidden) return;
    loadTasks();
    expanded.forEach((id) => loadReplies(id));
  }, POLL_MS);
})();
