// #3649 (part of #3648, interface week #3539; the owner chose direction C, "one bud"):
// the interface folds into one small living thing in a corner. Tapping it unfolds petals;
// a petal runs an action or opens a leaf. This module is the small contract every other
// leaf of that work builds on (docs/DESIGN.md, "The bud"):
//
//   registerBudPetals(mode, [{ id, label, name?, run, domId? }])  one definition per mode; a mode with none has no bud
//   addBudPetals(mode, [petal])                    adds petals to a mode without replacing the others
//                                                  (#3690: each Build slice adds its own); a petal with
//                                                  `element` adopts that element instead of making a
//                                                  button, and `visible()` says when it is drawn
//   refreshBud()                                   re-reads every `visible()` (call when it may have changed)
//   openLeaf({ id, title, render, onClose }) / closeLeaf()  one soft sheet at a time, close upper-right;
//                                                  onClose runs as it goes (give back anything lent to it)
//   setBudMark(key) / clearBudMark(key)            any key set shows the bud's one unread mark
//   setBudWord(key, text, { open, label }) / clearBudWord(key)
//                                                  the bud wears a short word beside it (a minimised
//                                                  conversation's name); "Menu" comes back when none is set.
//                                                  A word that announces something carries its door:
//                                                  `open` runs when the note is tapped (the owner of the
//                                                  key clears the word once the thing is open), `label`
//                                                  is what a screen reader says. With no `open` the word
//                                                  is just a word, as before (#3774)
//   beginBudModeSwitch(target)                     a mode petal was tapped (#3752): the chosen petal is lit at
//                                                  once and the ring stays open across the reload; the new page
//                                                  folds it when the mode is on screen
//
// The bud is the existing #account-menu-toggle and its petals are the buttons of
// #account-menu-panel, so the account rows (Settings, Friends, My purchases, ...) are petals
// without being rebuilt, and the id the e2e suite drives is unchanged.

import { stemPathD } from './stemPath.js';
import { watchScrollFade } from './scrollFade.js';
import { iconKeyFor, svgIcon } from './budIcons.js';
import { BUD_MENUS, BUD_ROW, BUD_ALL, budMenuProblem } from './budMenuRules.js';

export { BUD_MENUS };

const FIRST_OPEN_KEY = 'hh_bud_opened';
const registry = new Map();
const marks = new Set();
const words = new Map();
const MENU_WORD = 'Menu';
// Rows that already sit in #account-menu-panel (static HTML with their own handlers) and the menu
// each belongs to. Everything else in the panel is a registered petal, which carries its own menu.
// #4025: three menus (Shop, Build, Sell) and one row along the top (BUD_ROW) for what belongs to no place.
const STATIC_MENU = {
  'account-auth-btn': BUD_ROW,
  'notifications-btn': BUD_ALL, // #5021 leaf c: Notices is a leaf on every stem, not an icon in the row
  'assistant-menu-btn': BUD_ROW,
  'settings-btn': BUD_ROW,
  'friends-btn': 'shop',
  'my-purchases-btn': 'shop',
  'account-menu-tax-notice': 'sell',
  // The lándlet name at the top of the open menu (#3770) is a heading, not a tool: it is in no menu, so it
  // shows above whichever one is open (its own `hidden` decides when there is a lándlet to name).
};
let openMenu = 'shop';
let leafEl = null;
let leafId = null;

const toggle = () => document.getElementById('account-menu-toggle');
const panel = () => document.getElementById('account-menu-panel');

const copyPetal = (p) => ({ id: p.id, label: p.label, name: p.name, run: p.run, domId: p.domId, element: p.element, visible: p.visible });

function refuse(message) {
  if (import.meta.env?.DEV) throw new Error(`bud: ${message}`);
  console.error(`bud: ${message}`);
}
function accepted(menu, petals) {
  return petals.filter((petal) => {
    const problem = budMenuProblem(menu, petal);
    if (problem) refuse(problem);
    return !problem;
  });
}

export function registerBudPetals(mode, petals) {
  registry.set(mode, accepted(mode, petals).map(copyPetal));
  syncBud();
}

// #3690: slices of one mode's petals land separately, so a leaf adds its own rather than
// rewriting the whole list. A petal with the same id replaces the earlier one.
export function addBudPetals(mode, petals) {
  const list = registry.get(mode) || [];
  for (const petal of accepted(mode, petals)) {
    const at = list.findIndex((p) => p.id === petal.id);
    if (at >= 0) list[at] = copyPetal(petal);
    else list.push(copyPetal(petal));
  }
  registry.set(mode, list);
  syncBud();
}

export function refreshBud() {
  syncBud();
}

export function budPetalsFor(mode) {
  return registry.get(mode) || [];
}

// #3752: the three mode petals grow out of the bud and fold back into it. body[data-bud-ring]
// says what the ring is doing beyond "the bud is unfolded" (src/app.css): "held" while a chosen
// mode loads (open, still, the chosen petal lit) and "folding" for the short trip back in.
const SWITCH_KEY = 'higglehaven.budSwitch';
const SWITCH_FRESH_MS = 60000;
const FOLD_MS = 300;
let foldTimer = null;
// The switch this page was opened by, if any: { target, from }.
let switching = null;

function setRing(state) {
  if (state) document.body.setAttribute('data-bud-ring', state);
  else document.body.removeAttribute('data-bud-ring');
}

function foldRing() {
  clearTimeout(foldTimer);
  setRing('folding');
  foldTimer = setTimeout(() => {
    if (document.body.getAttribute('data-bud-ring') === 'folding') setRing(null);
  }, FOLD_MS);
}

// #4012: the flower folds in the reverse order it unfolds, so nothing is ever drawn without what it grows
// from: the leaves fold into the stem, then the stem draws up into the head, then the petals close. The
// panel keeps drawing (class bud-folding, not tappable) for the first two steps while the petals stay
// out and still (data-bud-ring="staged"); then the ring folds as it always has. Each step is
// --motion-fold (0.2 s, src/tokens.css), and the stem's animation ending ends them. Reduced motion skips the stages.
const STAGED_FALLBACK_MS = 1500; // if the stem's animation never ends (the panel was not drawn)
let stagedTimer = null;
let stagedListener = null;
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function endStagedFold() {
  clearTimeout(stagedTimer);
  const host = panel();
  if (stagedListener) host?.removeEventListener('animationend', stagedListener);
  stagedListener = null;
  host?.classList.remove('bud-folding');
  host?.removeAttribute('inert');
}

// Whatever closes the menu (its own toggle, Escape, a leaf opening) only removes `expanded`; the fold
// starts from that change (the observer in wire(), below), so every way of closing folds the same way.
function foldBud() {
  panel()?.classList.remove('expanded');
  toggle()?.classList.remove('active');
  toggle()?.setAttribute('aria-expanded', 'false');
}

function startFold() {
  const host = panel();
  // The row folds with the petals, so while it does nothing in it can be pressed or take focus (a leaf that
  // closes the menu hands focus back to the head, not to a button that is about to go).
  rowEl().setAttribute('inert', '');
  const ring = document.body.getAttribute('data-bud-ring');
  // The petals fold in instead of vanishing, unless a mode is still loading (they stay out then).
  if (ring === 'held' || ring === 'staged') return;
  if (host && document.body.dataset.bud === 'on' && !reducedMotion()) {
    endStagedFold();
    host.classList.add('bud-folding');
    host.setAttribute('inert', '');
    setRing('staged');
    const finish = () => {
      endStagedFold();
      if (document.body.getAttribute('data-bud-ring') === 'staged') foldRing(); // not if a mode began loading meanwhile
    };
    // The stem is the last thing to draw up, so its animation ending is the end of the two stages.
    stagedListener = (event) => { if (event.animationName === 'bud-stem-draw' && event.target.closest?.('#bud-stem')) finish(); };
    host.addEventListener('animationend', stagedListener);
    stagedTimer = setTimeout(finish, STAGED_FALLBACK_MS);
    return;
  }
  foldRing();
}

// Marks one mode's petal as the current one; the others are not.
function litPetal(mode) {
  for (const btn of document.querySelectorAll('.mode-nav-btn')) {
    if (btn.dataset.mode === mode) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
}

export function beginBudModeSwitch(target) {
  const from = document.body.dataset.mode || null;
  try { sessionStorage.setItem(SWITCH_KEY, JSON.stringify({ target, from, at: Date.now() })); } catch { /* the ring just folds as usual */ }
  litPetal(target);
}

function readSwitch() {
  let record = null;
  try {
    record = JSON.parse(sessionStorage.getItem(SWITCH_KEY) || 'null');
    sessionStorage.removeItem(SWITCH_KEY);
  } catch { return null; }
  if (!record || typeof record.target !== 'string' || Date.now() - Number(record.at) > SWITCH_FRESH_MS) return null;
  return { target: record.target, from: record.from };
}

// Petals registered for the current mode are buttons in the panel: created once, shown only
// while their mode is showing. Existing account rows keep their own handlers and ids.
// The row's petals show in every mode; a place's own only while it is the current one.
const inMode = (petalMode, mode) => petalMode === BUD_ROW || petalMode === mode;

// #4025: the row of icons along the top of the open flower: the account, Notices, Settings, Help. It is a
// sibling of the petal ring (shown with it, CSS), holds the existing buttons (their ids and handlers carry
// over) and is part of the flower: it grows and folds with the petals.
function rowEl() {
  let row = document.getElementById('bud-row');
  if (!row) {
    row = document.createElement('div');
    row.id = 'bud-row';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Account and help');
    (document.getElementById('bud-modes') || panel())?.after(row);
  }
  return row;
}

// Every leaf in the panel carries the menu it belongs to, and is drawn only while that menu is the
// open one. The static rows are marked here; registered petals were marked as they were made.
function markMenus(host) {
  for (const [id, menu] of Object.entries(STATIC_MENU)) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.dataset.budMenu = menu;
  }
  for (const el of host.querySelectorAll('[data-bud-menu]')) {
    el.toggleAttribute('data-menu-off', el.dataset.budMenu !== BUD_ALL && el.dataset.budMenu !== openMenu);
  }
}

function syncBud() {
  // Until a mode has been entered (setCurrentMode) nothing is decided: no flash of the bud
  // on a page that is about to be Build or Sell.
  const mode = document.body.dataset.mode;
  const host = panel();
  if (!host) return;
  for (const [petalMode, petals] of registry) {
    for (const petal of petals) {
      if (petal.element) {
        // An element that already exists (a pair of buttons with their own handlers): the bud
        // holds it and shows it only in its mode, and only while `visible()` says so.
        if (petal.element.parentElement !== host && !(petalMode === BUD_ROW && petal.element.parentElement === rowEl())) host.appendChild(petal.element);
        petal.element.dataset.budMenu = petalMode;
        petal.element.hidden = !inMode(petalMode, mode) || (petal.visible ? !petal.visible() : false);
        continue;
      }
      // A petal may adopt a button that already exists (domId), keeping its id and its own
      // handler: the Build catalog's Add item is the one that did, so its tests and its
      // placement state (its label says Cancel while an item is being placed) carry over.
      const id = petal.domId ?? `bud-petal-${petalMode}-${petal.id}`;
      let btn = document.getElementById(id);
      if (btn && petal.domId && !btn.dataset.budMode) {
        btn.classList.add('bud-petal');
        btn.dataset.budMode = petalMode;
        btn.addEventListener('click', foldBud);
        if (btn.parentElement !== host && !(petalMode === BUD_ROW && btn.parentElement === rowEl())) host.appendChild(btn);
      }
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.id = id;
        btn.className = 'bud-petal';
        btn.dataset.budMode = petalMode;
        btn.textContent = petal.label;
        // A petal whose word is a symbol ("?") names itself for a screen reader (#3818).
        if (petal.name) btn.setAttribute('aria-label', petal.name);
        btn.addEventListener('click', () => {
          foldBud();
          petal.run();
        });
        host.appendChild(btn);
      }
      btn.dataset.budMenu = petalMode;
      btn.hidden = !inMode(petalMode, mode);
    }
  }
  markMenus(host);
  scheduleStem();
  if (!mode) return;
  homeRow(registry.has(mode));
  // A mode with a definition has the bud; without one its old controls are still its way in.
  document.body.dataset.bud = registry.has(mode) ? 'on' : 'off';
  // #3723: the three modes are a group of their own, a half-ring of petals at the bud's corner
  // (docs/DESIGN.md, "The bud"), the same three in every mode with the current one marked. They
  // are the existing .mode-nav-btn buttons moved here, so their ids and handlers carry over; a
  // mode without a bud keeps them in the old top row.
  placeModePetals(registry.has(mode), mode);
}

// The row's buttons live in #bud-row while the bud is on and in the panel (where they always were) while
// it is not, so a mode with no bud (the layout preview) still has its Notices and Settings.
function homeRow(inBud) {
  const host = panel();
  if (!host) return;
  const home = inBud ? rowEl() : host;
  for (const el of document.querySelectorAll('[data-bud-menu="row"], #account-auth-btn, #assistant-menu-btn, #settings-btn')) {
    if (el.parentElement !== home) home.appendChild(el);
  }
}

// The three mode buttons live in the ring while the bud is on and in the old top row while it is
// not; the current one is marked.
function placeModePetals(inBud, mode) {
  const ring = modesRing();
  for (const btn of document.querySelectorAll('.mode-nav-btn')) {
    if (inBud && btn.parentElement !== ring) ring.appendChild(btn);
    if (!inBud && btn.parentElement === ring) document.getElementById('mode-nav')?.appendChild(btn);
    if (inBud && btn.dataset.mode === mode) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
    if (inBud) decoratePetal(btn);
  }
}

// #3761 (part of #3759): each of the three mode petals is a picture first with its one small word
// under it, like every leaf. The icon goes inside the petal's upright label, so it stays upright
// with the word however the petal is turned. Once per button; the word is the label's own text.
function decoratePetal(btn) {
  const label = btn.querySelector('.mode-nav-label');
  if (!label || label.querySelector('.bud-icon')) return;
  const icon = document.createElement('span');
  icon.className = 'bud-icon';
  icon.dataset.icon = iconKeyFor(btn);
  icon.appendChild(svgIcon(icon.dataset.icon));
  label.prepend(icon);
}


// #3761 (part of #3759): an open menu is a stem with leaves on both sides, and every leaf is an
// icon with its word under it. This only decorates and places what is already in the panel: which
// leaf is in which menu is decided elsewhere (registerBudPetals and friends), so it walks the
// *visible* children, never :nth-child, and runs again whenever one is added, shown, hidden or has
// its text replaced (Add item's "Cancel placing" does that).
// #4199: the top row draws no words; the word is the button's own text (kept for a screen reader) and also its
// title, so a mouse hover or a long-press still says it.
function rowWord(el) {
  return [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
}

function decorateLeaf(el) {
  if (el.parentElement?.id === 'bud-row') {
    const word = rowWord(el);
    if (word && el.title !== word) el.title = word;
  }
  // The sign-in leaf says "Log in / Sign up" before an account and the person's name after it: an
  // arrow into a door, then a person.
  const key = el.id === 'account-auth-btn' && !/log in|sign up/i.test(el.textContent) ? 'person' : iconKeyFor(el);
  const have = el.querySelector(':scope > .bud-icon');
  if (have && have.dataset.icon === key) return;
  have?.remove();
  const icon = document.createElement('span');
  icon.className = 'bud-icon';
  icon.dataset.icon = key;
  icon.setAttribute('aria-hidden', 'true');
  icon.appendChild(svgIcon(key));
  el.prepend(icon);
}

function layoutStem() {
  const host = panel();
  if (!host) return;
  // #4877: the leaves and the stem grow with the text size, up to what the screen has room for
  // (the panel is the stem's 88px, a 76px leaf and a gutter, all times the scale).
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const leafScale = Math.max(1, Math.min(rootPx / 16, (window.innerWidth - 16) / 180));
  host.style.setProperty('--leaf-scale', String(Math.round(leafScale * 100) / 100));
  // #4877: the Shop/Build/Sell petals grow with the text as well (a little less, they sit in a ring), set on <body>
  // because the petals are the panel's sibling.
  const petalScale = Math.round(Math.min(leafScale, 1.35) * 100) / 100;
  document.body.style.setProperty('--petal-scale', String(petalScale));
  document.body.toggleAttribute('data-petal-large', petalScale > 1);
  if (host.classList.contains('bud-folding')) return; // #4012: the leaves are folding, so their boxes are not the stem's length
  const rowButtons = [...(document.getElementById('bud-row')?.querySelectorAll('button') || [])];
  rowButtons.forEach(decorateLeaf);
  let index = 0;
  let first = null;
  let last = null;
  for (const el of host.children) {
    if (!el.matches('button, .bud-pair')) continue;
    if (el.matches('.bud-pair')) el.querySelectorAll('button').forEach(decorateLeaf);
    else decorateLeaf(el);
    if (el.hidden || el.hasAttribute('data-menu-off') || el.style.display === 'none') {
      el.removeAttribute('data-side');
      continue;
    }
    // Alternate: the first leaf on the right (the head is upper left, so the right has the room),
    // then left, and so on; --leaf-i staggers the unfold from the stem's root outward.
    el.setAttribute('data-side', index % 2 === 0 ? 'right' : 'left');
    el.style.setProperty('--leaf-i', String(index));
    first ||= el;
    last = el;
    index += 1;
  }
  drawStem(host, first, last);
}

// #4026 (part of #3759): the stem is one curve with no corner. It leaves the head at the head's own centre
// line, runs down, curves across to the leaves' line above the first leaf and goes straight down to the middle
// of the last leaf (so the notes under the leaves, the lándlet cap, are not struck through). Drawn as two
// paths of length 1 (a pale edge under a green core) so the unfold can draw it down from the head and the
// fold draw it back up into it (stroke-dashoffset, src/app.css). Measured only while the panel is drawn.
const SVG_NS = 'http://www.w3.org/2000/svg';
function stemSvg(host) {
  let svg = host.querySelector(':scope > #bud-stem');
  if (!svg) {
    svg = document.createElementNS(SVG_NS, 'svg');
    svg.id = 'bud-stem';
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const cls of ['bud-stem-edge', 'bud-stem-core']) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('class', cls);
      path.setAttribute('pathLength', '1');
      svg.appendChild(path);
    }
    host.prepend(svg);
  }
  return svg;
}

function drawStem(host, first, last) {
  const hostBox = host.getBoundingClientRect();
  if (!first || !last || hostBox.height <= 0) return;
  const head = toggle()?.getBoundingClientRect();
  if (!head || head.height <= 0) return;
  const stemX = 88 * (parseFloat(host.style.getPropertyValue('--leaf-scale')) || 1);
  // #4200: the head is turned to point down and to the right, toward the petals, so its base is at its upper left
  // (public/bud-head.svg: the bud is rotated 135 degrees, the logo stays upright). The stem enters the head there
  // and runs down the left behind it (the head is drawn above the stem), so it never crosses the logo.
  const x0 = Math.round(head.left + head.width * 0.19 - hostBox.left); // the head's base, at its upper left
  const y0 = Math.round(head.top + head.height * 0.19 - hostBox.top);
  const firstTop = first.getBoundingClientRect().top - hostBox.top;
  // #4200: leaves join at their tips (their top corner on the stem), so the stem ends just below the last tip, not half way down
  // the last leaf (the notes under the leaves, the lándlet cap, are not struck through either way).
  const lastMid = Math.round(last.getBoundingClientRect().top + 6 - hostBox.top);
  // The curve takes the room above the first leaf (at most 56px); a shorter run still curves, just tighter.
  const curve = Math.max(16, Math.min(56, firstTop - y0 - 24));
  const y2 = Math.round(firstTop - 6); // where it is on the leaves' line
  const y1 = y2 - curve;
  const d = stemPathD({ x0, y0, stemX, y1, y2, lastMid });
  for (const path of stemSvg(host).children) path.setAttribute('d', d);
}

let stemPending = false;
function scheduleStem() {
  if (stemPending) return;
  stemPending = true;
  queueMicrotask(() => {
    stemPending = false;
    layoutStem();
  });
}

let leafOnClose = null;

// The ring lives after the petal column, so it is last in reading order, and CSS shows it only
// while the bud is unfolded. It holds the three places (#4025: there is no Menu petal): three petals
// around the head. A place you are not in takes you there (the page reloads); the place you are in
// is marked, and its own menu is the stem that is already open.
function modesRing() {
  let ring = document.getElementById('bud-modes');
  if (ring && ring.dataset.wired) return ring;
  if (!ring) {
    ring = document.createElement('div');
    ring.id = 'bud-modes';
    ring.setAttribute('role', 'group');
    panel()?.after(ring);
  }
  // The ring may already exist (public/bud-switch.js draws it from the first paint), so its label is set here.
  ring.setAttribute('aria-label', 'Places');
  ring.dataset.wired = '1';
  addRingPetals(ring);
  // Another place: the page reloads and keeps the ring out (beginBudModeSwitch). The place you are
  // already in: its menu is already open (the bud always opens on the current place's menu), so its
  // petal only says where you are and does nothing more (#4025).
  return ring;
}

// #5021 leaf b: the open flower is five whole petals, so Settings and Help stand in the ring beside the three places.
// They are the fourth and fifth petals in reading order and do what the row's buttons do (tapping one taps that
// button), so nothing is wired twice; leaf c moves the account and Notices in and takes the row away.
const RING_PETALS = [
  { petal: 'settings', label: 'Settings', target: 'settings-btn' },
  { petal: 'help', label: 'Help', target: 'bud-petal-row-help' },
];
function addRingPetals(ring) {
  for (const spec of RING_PETALS) {
    if (ring.querySelector(`[data-petal="${spec.petal}"]`)) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ring-petal-btn';
    btn.dataset.petal = spec.petal;
    const label = document.createElement('span');
    label.className = 'mode-nav-label';
    label.textContent = spec.label;
    btn.appendChild(label);
    btn.addEventListener('click', () => document.getElementById(spec.target)?.click());
    ring.appendChild(btn);
    decoratePetal(btn);
  }
}

export function currentBudMenu() {
  return openMenu;
}

// The petal of the place you are in is the lit one: its menu is the open one.
function markOpenPetal(menu) {
  for (const btn of document.querySelectorAll('#bud-modes .mode-nav-btn')) {
    btn.setAttribute('aria-expanded', String(btn.dataset.mode === menu));
  }
}

// The open menu is always the menu of the place a person is in (#4025), set each time the bud opens and
// when the place is known. `menu` is one of BUD_MENUS.
function showMenu(menu) {
  if (!BUD_MENUS.includes(menu)) return;
  openMenu = menu;
  document.body.dataset.budMenu = menu;
  syncBud();
  markOpenPetal(menu);
}

// #3876: a leaf folds back into the flower instead of vanishing. What folds is a picture of the leaf
// (an inert copy with no ids, so nothing that looks an element up by id can find it, a new leaf can take the
// old one's id at once, and what the leaf lent out has already gone home); it plays the unfold backwards
// and removes itself. With reduced motion it only fades. A timer removes it if the animation never ends.
const LEAF_FOLD_FALLBACK_MS = 600;
function foldLeafAway(leaf) {
  if (!leaf?.isConnected || typeof leaf.cloneNode !== 'function') return null;
  const ghost = leaf.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  ghost.removeAttribute('aria-labelledby');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  // Its close control is not a close control any more: nothing that looks for one (a test, a script) may find it.
  ghost.querySelectorAll('.bud-leaf-close').forEach((close) => {
    close.classList.replace('bud-leaf-close', 'bud-leaf-close-ghost');
    close.tabIndex = -1;
  });
  ghost.classList.add('bud-leaf-folding');
  return ghost;
}

export function closeLeaf() {
  const onClose = leafOnClose;
  leafOnClose = null;
  // The picture is taken before the leaf's lent contents go home, so the fold shows the leaf as it was.
  const ghost = foldLeafAway(leafEl);
  // Before the leaf goes, so anything it was lent can be handed back while it still exists.
  if (onClose) onClose();
  if (ghost) {
    leafEl.after(ghost);
    const remove = () => ghost.remove();
    ghost.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, LEAF_FOLD_FALLBACK_MS);
  }
  leafEl?.remove();
  leafEl = null;
  leafId = null;
}

export function openLeaf({ id, title, render, onClose = null }) {
  if (id === 'help') document.body.removeAttribute('data-bud-teach-help');
  closeLeaf();
  leafOnClose = onClose;
  foldBud();
  const leaf = document.createElement('section');
  leaf.className = 'bud-leaf';
  leaf.id = `bud-leaf-${id}`;
  leaf.setAttribute('role', 'dialog');
  leaf.setAttribute('aria-modal', 'true'); // #3818: with Tab kept inside it (below), nothing behind is reached
  leaf.setAttribute('aria-labelledby', `${leaf.id}-title`);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'bud-leaf-close';
  close.setAttribute('aria-label', 'Close');
  close.textContent = '×';
  close.addEventListener('click', () => {
    closeLeaf();
    toggle()?.focus({ preventScroll: true });
  });
  const heading = document.createElement('h2');
  heading.id = `${leaf.id}-title`;
  heading.textContent = title;
  const body = document.createElement('div');
  body.className = 'bud-leaf-body';
  leaf.append(close, heading, body);
  document.body.appendChild(leaf);
  watchScrollFade(leaf); // #5023: the leaf's cut edge fades while there is more to read
  leafEl = leaf;
  leafId = id;
  render(body);
  close.focus({ preventScroll: true });
  return body;
}

// Whether the flower's menu or one of its leaves is open (Escape closes that before anything else, #4160).
export function isBudOpen() {
  return Boolean(leafEl) || Boolean(panel()?.classList.contains('expanded'));
}

export function currentLeafId() {
  return leafId;
}

function showMarks() {
  document.body.toggleAttribute('data-bud-mark', marks.size > 0);
  nameHead();
}

export function setBudMark(key) {
  marks.add(key);
  showMarks();
}

export function clearBudMark(key) {
  marks.delete(key);
  showMarks();
}

// #3653: while a word is set the bud wears it (the last one set), whether or not the bud has
// been opened before; with none set the default word and its first-visit rule apply again.
// #3818: the head's name for a screen reader says what the sight shows: its word when it wears one
// that is not a door (a door has its own button) and that something new is waiting.
function nameHead() {
  const head = toggle();
  if (!head) return;
  const latest = [...words.values()].pop();
  const parts = ['Account menu'];
  if (latest && !latest.open) parts.push(latest.label || latest.text);
  if (marks.size > 0) parts.push('something new');
  head.setAttribute('aria-label', parts.join(', '));
}

function showWord() {
  const wordEl = toggle()?.querySelector('.bud-word');
  const latest = [...words.values()].pop();
  nameHead();
  if (wordEl) wordEl.textContent = latest ? latest.text : MENU_WORD;
  document.body.toggleAttribute('data-bud-word', words.size > 0);
  showNote(latest && latest.open ? latest : null);
}

// #3774: the note beside the head is a door when it announces something. It is its own button (a
// button cannot sit inside the head's button), attached to the head, 44px tall, and grows out of
// it and folds back like the petals. The plain word inside the head stays for words with no door.
let noteEl = null;
let noteTimer = null;
function ensureNote() {
  if (noteEl) return noteEl;
  const host = document.getElementById('account-menu');
  if (!host) return null;
  noteEl = document.createElement('button');
  noteEl.id = 'bud-note';
  noteEl.type = 'button';
  noteEl.hidden = true;
  noteEl.addEventListener('click', () => {
    const latest = [...words.values()].pop();
    if (!latest || !latest.open) return;
    foldBud();
    latest.open();
  });
  host.appendChild(noteEl);
  return noteEl;
}
function showNote(entry) {
  const el = entry ? ensureNote() : noteEl;
  if (!el) return;
  clearTimeout(noteTimer);
  if (entry) {
    el.textContent = entry.text;
    el.setAttribute('aria-label', entry.label || entry.text);
    el.classList.remove('folding');
    el.hidden = false;
    document.body.setAttribute('data-bud-note', 'on');
  } else if (!el.hidden) {
    document.body.removeAttribute('data-bud-note');
    el.classList.add('folding');
    noteTimer = setTimeout(() => { el.hidden = true; el.classList.remove('folding'); }, 200); // = --motion-fold (src/tokens.css)
  }
}

// #4199 (area 13): a word the head puts on (an orb limit, a reply, Removed items) changes only the head's name,
// which a screen reader reads when the head is focused, so a person who cannot see the head was never told. One
// polite, visually hidden live region says it once when it is set. (The sentence itself is behind the word.)
let wordLiveEl = null;
function announceWord(entry) {
  if (typeof document === 'undefined' || !document.body) return;
  if (!wordLiveEl) {
    wordLiveEl = document.createElement('div');
    wordLiveEl.id = 'bud-word-live';
    wordLiveEl.setAttribute('role', 'status');
    wordLiveEl.setAttribute('aria-live', 'polite');
    wordLiveEl.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;';
    document.body.appendChild(wordLiveEl);
  }
  wordLiveEl.textContent = entry.label || entry.text;
}

export function setBudWord(key, text, { open = null, label = '' } = {}) {
  const entry = { text: String(text), open: typeof open === 'function' ? open : null, label: String(label || '') };
  const before = words.get(key);
  words.set(key, entry);
  showWord();
  if (!before || before.text !== entry.text || before.label !== entry.label) announceWord(entry);
}

export function clearBudWord(key) {
  words.delete(key);
  showWord();
}

// Until the bud has been opened once it pulses and says Menu; after that the word goes.
function learned() {
  try { return localStorage.getItem(FIRST_OPEN_KEY) === '1'; } catch { return false; }
}
function markLearned() {
  try { localStorage.setItem(FIRST_OPEN_KEY, '1'); } catch { /* the word just stays */ }
  document.body.removeAttribute('data-bud-new');
  document.body.removeAttribute('data-bud-teach-help');
}

if (typeof document !== 'undefined') {
  document.addEventListener('higglehaven:mode', syncBud);
  // #3752: this page was opened by tapping a mode petal. The ring is already out with the chosen
  // petal lit; it folds when the mode is on screen, or stays and says so when the mode will not load
  // (the opening screen shows the reason in a sentence).
  switching = readSwitch();
  if (switching) {
    // The bud and its ring are there from the first paint, so the opening screen does not show the
    // old top row for a moment first; syncBud takes over once the mode is known.
    document.body.dataset.bud = 'on';
    placeModePetals(true, switching.target);
    setRing('held');
  }
  document.addEventListener('higglehaven:mode-ready', () => {
    if (!switching) return;
    switching = null;
    foldRing();
  });
  document.addEventListener('higglehaven:mode-failed', () => {
    if (switching) litPetal(switching.from);
  });
  // Opening the bud again while it is still folding (the stages or the petals) cancels the fold.
  if (panel()) {
    new MutationObserver(() => {
      if (!panel().classList.contains('expanded')) return;
      const ring = document.body.getAttribute('data-bud-ring');
      if (ring === 'staged') endStagedFold();
      if (ring === 'folding' || ring === 'staged') {
        clearTimeout(foldTimer);
        setRing(null);
      }
    }).observe(panel(), { attributes: true, attributeFilter: ['class'] });
  }
  // Every time the bud opens it opens on the menu of the place the person is in (#4025).
  const host = panel();
  if (host) {
    let wasOpen = host.classList.contains('expanded');
    new MutationObserver(() => {
      const open = host.classList.contains('expanded');
      if (open && !wasOpen) {
        document.getElementById('bud-row')?.removeAttribute('inert');
        showMenu(document.body.dataset.mode);
      }
      if (!open && wasOpen) startFold();
      wasOpen = open;
    }).observe(host, { attributes: true, attributeFilter: ['class'] });
  }
  document.body.dataset.budMenu = openMenu;
  if (panel()) {
    new MutationObserver(scheduleStem).observe(panel(), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    scheduleStem();
  }
  if (!learned()) document.body.setAttribute('data-bud-new', '');
  toggle()?.setAttribute('aria-controls', 'account-menu-panel');
  toggle()?.addEventListener('click', (event) => {
    // #4923: a leaf and the open flower are never on screen together (openLeaf folds the flower), so opening the flower
    // while a leaf is up folds the leaf first; it was left open, and the leaves showed faintly through its sheet.
    if (leafEl && !panel()?.classList.contains('expanded')) closeLeaf();
    if (panel()?.classList.contains('expanded')) markLearned();
    // #3762: the first time the bud is opened ever, the "?" leaf pulses so a newcomer sees where the
    // instructions are (the bud's own "Menu" word has gone while it is open). It stops when "?" is
    // opened or the bud is closed, and is not shown again once learned. The menu's own click handler
    // opens the panel after this one runs, hence the deferred check.
    else if (!learned()) setTimeout(() => { if (panel()?.classList.contains('expanded') && !learned()) document.body.setAttribute('data-bud-teach-help', ''); }, 0);
    // #3818: opened from the keyboard (Enter or Space gives a click with no pointer), focus goes
    // into the menu, to its first leaf, so Tab reads it in order; a tap leaves focus where it was.
    // Checked a frame later, for the same reason: the menu's own handler opens it after this one.
    if (event.detail === 0) {
      requestAnimationFrame(() => {
        if (!panel()?.classList.contains('expanded')) return;
        const first = [...panel().querySelectorAll('button')].find((b) => !b.hidden && b.getBoundingClientRect().width > 0);
        first?.focus({ preventScroll: true });
      });
    }
  });
  // #3818: while a leaf is open Tab stays inside it: from its last control to its first, and back.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !leafEl) return;
    const items = [...leafEl.querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.disabled && !el.hidden && el.getBoundingClientRect().width > 0);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const here = document.activeElement;
    if (event.shiftKey && (here === first || !leafEl.contains(here))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (here === last || !leafEl.contains(here))) { event.preventDefault(); first.focus(); }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // This Escape is spent closing the menu: it must not also let go of a selected item in Build (#4160).
    if (leafEl) { event.preventDefault(); closeLeaf(); toggle()?.focus({ preventScroll: true }); return; }
    if (panel()?.classList.contains('expanded')) { event.preventDefault(); foldBud(); toggle()?.focus({ preventScroll: true }); }
  });
}

// Shop's petals. Settings, Friends and My purchases are rows of the same panel already;
// the modes are the half-ring (#3723); "?" is a leaf that adds itself to Shop and Build from
// src/ui/helpLeaf.js (#3762: it holds how to move and the manuals; this file cannot import it, since it
// imports this one). (Chat arrives with the
// leaf that moves the chat controls, so there is never a second way in.) Sell's own petals are
// registered by src/sell/mode.js, next to the product list they open (#3699).
registerBudPetals('shop', []);

// Build's petals. The modes are the same half-ring as everywhere. Add item
// adopts the old "+ Add Item" button, so there is no second control for it: it sits in the bud and
// keeps its id and its handler (src/catalog/picker.js). Levels, Tools and Undo/Redo arrive with
// the slices that move them (#3690, #3691), so they are never in two places.
registerBudPetals('build', [
  { id: 'add-item', label: 'Add item', domId: 'add-item-btn', run: () => {} },
  // #3760: My lándlets is a Build tool, so it lives in Build's menu, not the top row. The row keeps
  // its id and its handler (src/account/menu.js, which also shows it only in Build).
  { id: 'my-lands', label: 'My lándlets', domId: 'my-lands-btn', run: () => {} },
]);
