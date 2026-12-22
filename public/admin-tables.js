// #4134: one shared piece for every table in the admin dashboard. Tap a row and it stays marked while the table is
// scrolled sideways or down (a reading aid only: it selects nothing and runs nothing); tap it again, or another row,
// to move the mark. A tap on a button or link in the row still does that control's job and also marks the row. The
// header rows stay in view and the first column stays in place by CSS (admin-dashboard.css); this script only owns
// the mark. A table that redraws (a sort, a filter, a refresh) keeps the mark on the same row, found again by its
// first two cells. Classic script: the site's CSP allows scripts from this origin only.
(function () {
  'use strict';
  var MARK = 'row-marked';
  var marked = new Map(); // table key -> row key

  function tableKey(table) {
    if (table.id) return '#' + table.id;
    var panel = table.closest('.panel');
    var all = Array.prototype.slice.call((panel || document).querySelectorAll('table'));
    return (panel && panel.id ? panel.id : 'page') + ':' + all.indexOf(table);
  }
  function rowKey(row) {
    var cells = row.cells;
    return (cells[0] ? cells[0].textContent.trim() : '') + '\u0001' + (cells[1] ? cells[1].textContent.trim() : '');
  }
  function clear(table) {
    Array.prototype.forEach.call(table.querySelectorAll('tbody tr.' + MARK), function (row) {
      row.classList.remove(MARK);
      row.removeAttribute('aria-selected');
    });
  }
  function setMark(table, row) {
    clear(table);
    row.classList.add(MARK);
    row.setAttribute('aria-selected', 'true');
    marked.set(tableKey(table), rowKey(row));
  }

  document.addEventListener('click', function (event) {
    var cell = event.target.closest && event.target.closest('main tbody td');
    if (!cell) return;
    var row = cell.parentElement;
    var table = row.closest('table');
    if (!table) return;
    // Someone selecting text to copy it is not asking for a mark.
    var selection = window.getSelection && window.getSelection();
    if (selection && !selection.isCollapsed && String(selection).trim() !== '') return;
    if (row.classList.contains(MARK)) {
      clear(table);
      marked.delete(tableKey(table));
    } else {
      setMark(table, row);
    }
  });

  // A second header row (the Users table's filter row) sticks just under the first, so it needs the first one's
  // height, which changes with the width of the screen and of the columns.
  function fixHeads() {
    Array.prototype.forEach.call(document.querySelectorAll('main thead'), function (thead) {
      if (thead.rows.length < 2) return;
      var table = thead.closest('table');
      table.style.setProperty('--users-head-h', thead.rows[0].getBoundingClientRect().height + 'px');
    });
  }
  window.addEventListener('resize', fixHeads);

  // #5322: how any table sorts a column, in one place (the Users table and the Products table both read it): a value that is
  // missing sorts last whichever way the column goes, numbers and money by size, dates as the text they are, yes/no with yes
  // after no, and everything else as words, case-insensitively with digits read as numbers ("2" before "10"). `kind` is the
  // column's kind (text, choice, bool, number, money, date).
  window.adminCompareValues = function adminCompareValues(kind, a, b) {
    var isNil = function (v) { return v === null || v === undefined || v === ''; };
    if (isNil(a) && isNil(b)) return 0;
    if (isNil(a)) return 1;
    if (isNil(b)) return -1;
    if (kind === 'number' || kind === 'money') return a - b;
    if (kind === 'bool') return (a ? 1 : 0) - (b ? 1 : 0);
    if (kind === 'date') return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
  };

  // #5497: every table in the admin dashboard has widths that can be adjusted, as the Users table does (that one draws
  // its own handles from its column list and is left alone). A handle sits at the right edge of each heading in the
  // table's first heading row: drag it by mouse or finger, double-click or double-tap to put the column back, or use the
  // arrow keys (Home or Delete resets). The widths are remembered in this browser, one set per table, by the heading's
  // words, so a table that gains or loses a column keeps the widths of the rest. A table that redraws gets them again.
  var MIN_W = 48;
  var MAX_W = 900;
  var STORE = 'hh-admin-colw:';
  function readWidths(table) {
    try { var raw = window.localStorage.getItem(STORE + tableKey(table)); var v = raw ? JSON.parse(raw) : {}; return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
  }
  function writeWidths(table, widths) {
    try {
      if (Object.keys(widths).length) window.localStorage.setItem(STORE + tableKey(table), JSON.stringify(widths));
      else window.localStorage.removeItem(STORE + tableKey(table));
    } catch (_) { /* a private window: the widths just last until the page is left */ }
  }
  function headCells(table) {
    var row = table.tHead && table.tHead.rows[0];
    return row ? Array.prototype.slice.call(row.cells) : [];
  }
  function headName(th, i) { return (th.textContent || '').replace(/\s+/g, ' ').trim() || ('#' + i); }
  function clamp(px) { return Math.max(MIN_W, Math.min(MAX_W, Math.round(px))); }
  // Fix every column of the table at a width (the saved one, else the one it has now) so that changing one never
  // moves the others, and let the table scroll sideways inside its own box when the sum is wider than the page.
  function applyWidths(table, widths) {
    var cells = headCells(table);
    var now = cells.map(function (th) { return th.getBoundingClientRect().width; });
    var total = 0;
    cells.forEach(function (th, i) {
      var w = widths[headName(th, i)] != null ? widths[headName(th, i)] : now[i];
      th.style.width = clamp(w) + 'px';
      total += clamp(w);
    });
    table.style.tableLayout = 'fixed';
    table.style.width = total + 'px';
    table.style.maxWidth = 'none';
    var box = table.parentElement;
    if (box && window.getComputedStyle(box).overflowX === 'visible') box.style.overflowX = 'auto';
    table.setAttribute('data-colw', '1');
  }
  function resetTable(table) {
    headCells(table).forEach(function (th) { th.style.width = ''; });
    table.style.tableLayout = '';
    table.style.width = '';
    table.style.maxWidth = '';
    table.removeAttribute('data-colw');
  }
  function setColumn(table, th, i, px) {
    var widths = readWidths(table);
    var name = headName(th, i);
    if (px == null) delete widths[name];
    else widths[name] = clamp(px);
    if (!Object.keys(widths).length) { resetTable(table); writeWidths(table, widths); return; }
    if (!table.hasAttribute('data-colw')) applyWidths(table, widths);
    else {
      var cells = headCells(table);
      var total = 0;
      cells.forEach(function (c, j) {
        if (px == null && c === th) { c.style.width = ''; }
        var w = c === th ? (px == null ? null : clamp(px)) : parseFloat(c.style.width);
        if (w == null || isNaN(w)) w = c.getBoundingClientRect().width;
        c.style.width = clamp(w) + 'px';
        total += clamp(w);
      });
      table.style.width = total + 'px';
    }
    writeWidths(table, widths);
  }
  function addHandles(table) {
    if (table.classList.contains('users-table') || table.hasAttribute('data-nocolw')) return;
    var cells = headCells(table);
    if (!cells.length || cells.some(function (th) { return th.colSpan > 1; })) return;
    var saved = null;
    cells.forEach(function (th, i) {
      if (th.querySelector('.col-resize')) return;
      if (!saved) saved = readWidths(table);
      if (window.getComputedStyle(th).position === 'static') th.style.position = 'relative';
      var h = document.createElement('span');
      h.className = 'col-resize';
      h.setAttribute('role', 'separator');
      h.setAttribute('aria-orientation', 'vertical');
      h.setAttribute('tabindex', '0');
      h.setAttribute('aria-label', 'Resize the ' + headName(th, i) + ' column');
      h.setAttribute('title', 'Drag to resize; double-click to reset');
      th.appendChild(h);
    });
    if (saved && Object.keys(saved).length && !table.hasAttribute('data-colw')) applyWidths(table, saved);
  }
  var colDrag = null;
  var colTap = { th: null, at: 0 };
  function handleParts(e) {
    var h = e.target.closest && e.target.closest('.col-resize');
    if (!h) return null;
    var th = h.parentElement;
    var table = th.closest('table');
    return table ? { h: h, th: th, table: table, i: headCells(table).indexOf(th) } : null;
  }
  document.addEventListener('pointerdown', function (e) {
    var p = handleParts(e);
    if (!p) return;
    e.preventDefault();
    if (!p.table.hasAttribute('data-colw')) applyWidths(p.table, readWidths(p.table));
    colDrag = { p: p, startX: e.clientX, startW: p.th.getBoundingClientRect().width, moved: false, type: e.pointerType };
    try { p.h.setPointerCapture(e.pointerId); } catch (_) { /* a synthetic pointer cannot be captured */ }
    p.h.classList.add('dragging');
  });
  document.addEventListener('pointermove', function (e) {
    if (!colDrag) return;
    var dx = e.clientX - colDrag.startX;
    if (Math.abs(dx) > 3) colDrag.moved = true;
    if (colDrag.moved) setColumn(colDrag.p.table, colDrag.p.th, colDrag.p.i, colDrag.startW + dx);
  });
  function endColDrag() {
    if (!colDrag) return;
    var d = colDrag;
    colDrag = null;
    d.p.h.classList.remove('dragging');
    if (d.moved) { colTap = { th: null, at: 0 }; return; }
    if (d.type !== 'mouse') {
      var now = Date.now();
      if (colTap.th === d.p.th && now - colTap.at < 400) { setColumn(d.p.table, d.p.th, d.p.i, null); colTap = { th: null, at: 0 }; }
      else colTap = { th: d.p.th, at: now };
    }
  }
  document.addEventListener('pointerup', endColDrag);
  document.addEventListener('pointercancel', endColDrag);
  document.addEventListener('dblclick', function (e) {
    var p = handleParts(e);
    if (p) setColumn(p.table, p.th, p.i, null);
  });
  document.addEventListener('keydown', function (e) {
    var p = handleParts(e);
    if (!p) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (!p.table.hasAttribute('data-colw')) applyWidths(p.table, readWidths(p.table));
      setColumn(p.table, p.th, p.i, p.th.getBoundingClientRect().width + (e.key === 'ArrowRight' ? 16 : -16));
    } else if (e.key === 'Home' || e.key === 'Delete') {
      e.preventDefault();
      setColumn(p.table, p.th, p.i, null);
    }
  });
  // A heading is a sort button on some tables: a tap on the handle must not reach it.
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.col-resize')) e.stopPropagation(); }, true);

  // After a table is redrawn, put the mark back on the same row if it is still there.
  var pending = false;
  function reapply() {
    pending = false;
    fixHeads();
    Array.prototype.forEach.call(document.querySelectorAll('main table'), addHandles);
    marked.forEach(function (key, tKey) {
      var table = Array.prototype.slice.call(document.querySelectorAll('main table')).filter(function (t) { return tableKey(t) === tKey; })[0];
      if (!table || table.querySelector('tbody tr.' + MARK)) return;
      var rows = table.querySelectorAll('tbody tr');
      for (var i = 0; i < rows.length; i++) {
        if (rowKey(rows[i]) === key) {
          rows[i].classList.add(MARK);
          rows[i].setAttribute('aria-selected', 'true');
          return;
        }
      }
    });
  }
  fixHeads();
  Array.prototype.forEach.call(document.querySelectorAll('main table'), addHandles);
  var main = document.querySelector('main');
  if (main && window.MutationObserver) {
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      window.requestAnimationFrame(reapply);
    }).observe(main, { childList: true, subtree: true });
  }
})();
