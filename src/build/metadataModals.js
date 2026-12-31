// #2560 (part of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): the product-metadata modals
// operating on a selected productMeshes entry -- sign posts, calendar
// events, backup chain -- extracted wholesale from src/main.js. Save
// Bundle (the other button declared alongside these in main.js) is a
// separate concern (Bundles, not per-instance metadata) and stays in
// main.js.
//
// hideBackupReferenceMesh stays exported: src/catalog/picker.js (#2558)
// needs it for its own closeCatalogPicker cleanup when a Backup chain pick
// session ends (the low-opacity placement reference this module shows
// must disappear the moment the picker closes, pick or cancel alike).
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { promptModerationCategory } from '../ui/moderationCategoryModal.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { signNoteAuthorText } from './signNoteAuthor.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { openTextNoteModal } from '../ui/textNoteModal.js';
import {
  fetchSignPosts, deleteSignPost,
  fetchCalendarEvents, deleteCalendarEvent, editCalendarEvent,
  fetchInstanceBackups, addInstanceBackup, reorderInstanceBackups, deleteInstanceBackup,
} from '../api.js';
import { findTemplate, createMeshForInstance, disposeObject } from '../world/models.js';
import { currentAuthUser } from '../account/auth.js';
import { openCatalogPickerForPick } from '../catalog/picker.js';
import { localBoundingBox } from '../shop/signSurface.js';
import { chooseSignFace } from '../shop/signSurfaceLayout.js';
import { nextSignSurface, nextSignSize, nextSignLettering, nextSignColour, storedSignStyle } from './signStyleChoice.js';
import { selectedMeshes, updateSelectionUI, persistLayout, syncUpdate, landletElevationGroup } from './scene.js';
import { dateTimeText } from '../dateText.js';

const communitySignBtn = document.getElementById('toggle-community-sign');
const communityCalendarBtn = document.getElementById('toggle-community-calendar');
const backupChainBtn = document.getElementById('toggle-backup-chain');

// Community sign (docs/SPEC.md §6, docs/API.md's "Community signs") — an
// immediate-PATCH flag on the single selected instance the first time (the
// same pattern the Seller modal's own Flooring button uses for a
// per-instance/per-template boolean rather than a form with its own Save
// step). Once already flagged, this same button instead opens the Manage
// Posts panel (#sign-posts-modal, below) rather than un-flagging directly
// — un-flagging lives inside that panel's own "Remove community sign"
// button instead. A dedicated always-present "Manage Posts" toolbar button
// was tried first and reverted: on a phone-width viewport it pushed
// #gizmo-mode-controls' wrapped button row tall enough to physically
// overlap and intercept taps meant for the 3D canvas beneath it (caught by
// e2e/bundles.test.mjs — an unrelated test — suddenly failing to select a
// placed tree). Folding both actions into one button removes that extra
// row entirely.
// #5025: Notes on the card of a sign opens the same list as More > Sign Manage.
// #5025 (slice 2): the button says how many notes are on the sign ("Notes (3)"), read when the card of a sign opens and again whenever the
// list is drawn (a delete changes it). Plain "Notes" (no badge) until the count is in, and when it cannot be read: the button works either way.
const itemCardNotesBtn = document.getElementById('item-card-notes-btn');
let signNotesCountToken = 0;
function setSignNotesCount(count) {
  // The count is a small badge on the button's corner, not more text in it: the card's action row has no room for a wider label
  // (a wider one wraps More onto a second line and moves everything under it, #3576), and the accessible name carries the number.
  let badge = itemCardNotesBtn.querySelector('.item-card-notes-count');
  if (!Number.isInteger(count)) {
    badge?.remove();
    itemCardNotesBtn.removeAttribute('aria-label');
    itemCardNotesBtn.removeAttribute('data-count');
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'item-card-notes-count';
    badge.setAttribute('aria-hidden', 'true');
    itemCardNotesBtn.appendChild(badge);
  }
  badge.textContent = count > 99 ? '99+' : String(count);
  itemCardNotesBtn.dataset.count = String(count);
  itemCardNotesBtn.setAttribute('aria-label', `Notes, ${count}`);
}
async function refreshSignNotesCount(mesh) {
  const myToken = ++signNotesCountToken;
  setSignNotesCount(null);
  const instanceId = mesh?.userData?.instanceId;
  if (!instanceId) return;
  try {
    const { totalCount } = await fetchSignPosts(instanceId);
    if (myToken === signNotesCountToken) setSignNotesCount(totalCount);
  } catch {
    // a failed read leaves the plain word; the list itself says why when it is opened
  }
}
document.addEventListener('hh-sign-card-opened', (event) => refreshSignNotesCount(event.detail?.mesh));
itemCardNotesBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (mesh.userData.isCommunitySign) openSignPostsModal(mesh);
});

// #5026 leaf b: the sign's writing choices from its card. Each tap steps to the next choice, the sign redraws on the item at
// once, and the change is saved like any other edit to the item (undoable, sent with the layout and the single-item update).
const signFaceBtn = document.getElementById('item-card-sign-face-btn');
const signSizeBtn = document.getElementById('item-card-sign-size-btn');
async function changeSignStyle(mesh, patch) {
  mesh.userData.signStyle = storedSignStyle(mesh.userData.signStyle, patch);
  document.dispatchEvent(new CustomEvent('hh-sign-changed', { detail: { mesh } }));
  updateSelectionUI();
  persistLayout();
  await syncUpdate(mesh);
}
signFaceBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (!mesh.userData.isCommunitySign) return;
  const box = localBoundingBox(mesh);
  const fits = (id) => !!box && chooseSignFace(box, id) !== null;
  const current = mesh.userData.signStyle?.surface ?? 'auto';
  changeSignStyle(mesh, { surface: nextSignSurface(current, fits) });
});
signSizeBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (!mesh.userData.isCommunitySign) return;
  changeSignStyle(mesh, { size: nextSignSize(mesh.userData.signStyle?.size ?? 'medium') });
});
// Lettering and Colour step through the same set the lándlet wordmark offers (shared/wordmark-set.js), so a pick by the owner
// narrows both; the sign redraws on the item at once, in the chosen face once it has arrived.
const signLetteringBtn = document.getElementById('item-card-sign-lettering-btn');
const signColourBtn = document.getElementById('item-card-sign-colour-btn');
signLetteringBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (!mesh.userData.isCommunitySign) return;
  changeSignStyle(mesh, { lettering: nextSignLettering(mesh.userData.signStyle?.lettering ?? 'default') });
});
signColourBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (!mesh.userData.isCommunitySign) return;
  changeSignStyle(mesh, { colour: nextSignColour(mesh.userData.signStyle?.colour ?? 'default') });
});

communitySignBtn.addEventListener('click', async () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (mesh.userData.isCommunitySign) {
    openSignPostsModal(mesh);
    return;
  }
  mesh.userData.isCommunitySign = true;
  document.dispatchEvent(new CustomEvent('hh-sign-changed', { detail: { mesh } })); // #5026 leaf c: Build draws the sign's notes on it
  updateSelectionUI();
  // #5026 leaf b: Face and Size come last in More, below the fold of a card that scrolls (seen live at 390x844, where a tap by
  // coordinate on the clipped part landed on the world). Marking the item as a sign is the moment a builder wants them, so bring
  // them into view once; nothing above them moves (#3576). Centred, not "nearest": the card fades its cut edges (#5023), and a
  // button scrolled only just into view sits half under the fade (seen live after #5070).
  signSizeBtn.scrollIntoView?.({ block: 'center' }); // Size is the second of four (Face, Size, Lettering, Colour): centred, the whole group is in view
  persistLayout();
  await syncUpdate(mesh);
});

// A builder's moderation view onto one sign's posts (see docs/API.md's
// "Community signs"), reusing the same modal shell #notifications-modal
// already establishes. Build mode never renders a sign's post sprites
// itself (those are Shop-mode-only, see registerShopSign), so this modal
// is the only place a builder ever sees what's actually been posted.
const signPostsModalEl = document.getElementById('sign-posts-modal');
const signPostsModalContentEl = document.getElementById('sign-posts-modal-content');
const signPostsCloseBtn = document.getElementById('sign-posts-close-btn');
const signPostsListEl = document.getElementById('sign-posts-list');
const signPostsEmptyEl = document.getElementById('sign-posts-empty');
const signPostsTruncatedEl = document.getElementById('sign-posts-truncated');
const signPostsUnflagBtn = document.getElementById('sign-posts-unflag-btn');
let signPostsTargetMesh = null;
// Guards against reopening this modal on a different mesh before an
// earlier renderSignPosts()'s own await resolves — without it, the
// earlier call's stale fetch can land after the target has switched and
// append its rows (with the old instanceId baked into each delete
// button) onto a list the user now believes belongs to the new mesh.
// Same pattern as axisPreviewLoadToken/claimMapLoadToken elsewhere in
// this file.
let signPostsLoadToken = 0;

function formatSignPostTime(isoString) {
  return dateTimeText(isoString);
}

// #6079: the rows on show stay until the new ones are ready and are swapped in one go (a redraw after a delete or an edit never stands blank);
// a panel that opens for a place shows "Loading…" in the empty-state line meanwhile, which is not the empty state's words (#3773).
async function renderSignPosts() {
  signPostsTruncatedEl.hidden = true;
  if (!signPostsTargetMesh) return;
  const myLoadToken = ++signPostsLoadToken;
  const instanceId = signPostsTargetMesh.userData.instanceId;
  let posts;
  let totalCount;
  try {
    ({ posts, totalCount } = await fetchSignPosts(instanceId));
  } catch (err) {
    if (myLoadToken !== signPostsLoadToken) return; // superseded while fetching
    signPostsListEl.replaceChildren();
    signPostsEmptyEl.textContent = err.message || 'Couldn\'t load posts.';
    signPostsEmptyEl.hidden = false;
    return;
  }
  if (myLoadToken !== signPostsLoadToken) return; // superseded — a newer call owns the list now
  // #1128: same reset-on-success fix as reviewEmptyEl in the Seller
  // modal — without it a past fetch failure leaves this stuck on its
  // error message forever, even once a later load succeeds with zero posts.
  signPostsEmptyEl.textContent = 'No posts on this sign yet.';
  signPostsEmptyEl.hidden = posts.length > 0;
  // #1274: posts is windowed to the newest 200 (worker/index.js's
  // handleSignPosts); totalCount is the real, uncapped count, so this is
  // the only way to tell a builder older posts exist but aren't shown.
  if (selectedMeshes.size === 1 && selectedMeshes.has(signPostsTargetMesh)) { signNotesCountToken += 1; setSignNotesCount(totalCount); }
  signPostsTruncatedEl.hidden = totalCount <= posts.length;
  signPostsTruncatedEl.textContent = `Showing newest ${posts.length} of ${totalCount} posts.`;
  const postRows = [];
  for (const post of posts) {
    const row = document.createElement('div');
    row.className = 'sign-post-row';
    const body = document.createElement('div');
    body.className = 'sign-post-row-body';
    const author = document.createElement('div');
    author.className = 'sign-post-row-author';
    // #5025: a note written before notes recorded their author has no account behind it; say so rather than show a bare name that could be anyone's.
    author.textContent = signNoteAuthorText(post);
    body.appendChild(author);
    const text = document.createElement('div');
    text.textContent = post.text;
    body.appendChild(text);
    const time = document.createElement('div');
    time.className = 'sign-post-row-time';
    time.textContent = formatSignPostTime(post.createdAt);
    body.appendChild(time);
    row.appendChild(body);
    const deleteRowBtn = document.createElement('button');
    deleteRowBtn.className = 'sign-post-row-delete';
    deleteRowBtn.type = 'button';
    deleteRowBtn.textContent = '×';
    deleteRowBtn.setAttribute('aria-label', 'Delete post');
    deleteRowBtn.addEventListener('click', async () => {
      // #2388: this panel is the landlet owner's moderation view -- the
      // server now requires a removal category on that path (see
      // worker/lib/content-moderation.js), collected here instead of the
      // native confirm() this flow used before.
      const category = await promptModerationCategory();
      if (!category) return;
      deleteRowBtn.disabled = true;
      try {
        await deleteSignPost(instanceId, post.postId, { category });
        document.dispatchEvent(new CustomEvent('hh-sign-changed', { detail: { mesh: signPostsTargetMesh } })); // #5026 leaf c: redraw without the note
        await renderSignPosts();
      } catch (err) {
        // #3889 (shape b): said in this panel, kept and selectable (was a
        // notice modal over it, #3359). The re-render below rebuilds only the
        // list, so the line stays.
        showInlineActionStatus(signPostsModalContentEl, err.message || 'Couldn\'t delete this post.');
        // #2963: re-render instead of just re-enabling the button -- a
        // concurrent delete of this same post (the author's own composer,
        // or a second open copy of this panel) is exactly the kind of
        // failure this alert fires for, and leaving the stale row in
        // place just repeats the same dead-end delete on every retry.
        await renderSignPosts();
      }
    });
    row.appendChild(deleteRowBtn);
    postRows.push(row);
  }
  signPostsListEl.replaceChildren(...postRows);
}

function openSignPostsModal(mesh) {
  signPostsTargetMesh = mesh;
  showInlineActionStatus(signPostsModalContentEl, '');
  signPostsModalEl.classList.add('visible');
  openModalA11y(signPostsModalEl, closeSignPostsModal);
  signPostsListEl.replaceChildren(); // #6079: not the last place's posts
  signPostsEmptyEl.textContent = 'Loading…';
  signPostsEmptyEl.hidden = false;
  renderSignPosts();
}
function closeSignPostsModal() {
  signPostsModalEl.classList.remove('visible');
  signPostsTargetMesh = null;
  closeModalA11y(signPostsModalEl);
}
signPostsCloseBtn.addEventListener('click', closeSignPostsModal);
signPostsUnflagBtn.addEventListener('click', async () => {
  if (!signPostsTargetMesh) return;
  const mesh = signPostsTargetMesh;
  mesh.userData.isCommunitySign = false;
  mesh.userData.signStyle = null; // #5026 leaf b: the server keeps no writing choices for a non-sign, so neither does the item here
  document.dispatchEvent(new CustomEvent('hh-sign-changed', { detail: { mesh } })); // #5026 leaf c: the writing comes off the item
  signPostsModalEl.classList.remove('visible');
  signPostsTargetMesh = null;
  closeModalA11y(signPostsModalEl);
  updateSelectionUI();
  persistLayout();
  await syncUpdate(mesh);
});

// Community calendar (docs/SPEC.md §6, docs/API.md's "Community
// calendar") — structurally identical to Community sign just above (same
// toggle-then-manage button design, same reasoning), deliberately kept as
// its own independent flag/table rather than merged with signs — see
// migrations/0042's own comment.
communityCalendarBtn.addEventListener('click', async () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  if (mesh.userData.isCommunityCalendar) {
    openCalendarEventsModal(mesh);
    return;
  }
  mesh.userData.isCommunityCalendar = true;
  updateSelectionUI();
  persistLayout();
  await syncUpdate(mesh);
});

// A builder's moderation view onto one calendar's events — same shell/
// pattern as the sign posts modal just above.
const calendarEventsModalEl = document.getElementById('calendar-events-modal');
const calendarEventsModalContentEl = document.getElementById('calendar-events-modal-content');
const calendarEventsCloseBtn = document.getElementById('calendar-events-close-btn');
const calendarEventsListEl = document.getElementById('calendar-events-list');
const calendarEventsEmptyEl = document.getElementById('calendar-events-empty');
const calendarEventsTruncatedEl = document.getElementById('calendar-events-truncated');
const calendarEventsUnflagBtn = document.getElementById('calendar-events-unflag-btn');
let calendarEventsTargetMesh = null;
// See signPostsLoadToken above — same reopen-on-a-different-mesh race,
// same fix.
let calendarEventsLoadToken = 0;

function formatCalendarEventTime(isoString) {
  return dateTimeText(isoString);
}

// #6079: as renderSignPosts.
async function renderCalendarEvents() {
  calendarEventsTruncatedEl.hidden = true;
  if (!calendarEventsTargetMesh) return;
  const myLoadToken = ++calendarEventsLoadToken;
  const instanceId = calendarEventsTargetMesh.userData.instanceId;
  let events;
  let totalCount;
  try {
    ({ events, totalCount } = await fetchCalendarEvents(instanceId));
  } catch (err) {
    if (myLoadToken !== calendarEventsLoadToken) return; // superseded while fetching
    calendarEventsListEl.replaceChildren();
    calendarEventsEmptyEl.textContent = err.message || 'Couldn\'t load events.';
    calendarEventsEmptyEl.hidden = false;
    return;
  }
  if (myLoadToken !== calendarEventsLoadToken) return; // superseded — a newer call owns the list now
  // #1128: same reset-on-success fix as reviewEmptyEl in the Seller
  // modal — without it a past fetch failure leaves this stuck on its
  // error message forever, even once a later load succeeds with zero events.
  calendarEventsEmptyEl.textContent = 'No events on this calendar yet.';
  calendarEventsEmptyEl.hidden = events.length > 0;
  // #1274: same truncation signal as sign posts above (handleCalendarEvents
  // windows to the newest 200 but returns the real, uncapped totalCount).
  calendarEventsTruncatedEl.hidden = totalCount <= events.length;
  calendarEventsTruncatedEl.textContent = `Showing newest ${events.length} of ${totalCount} events.`;
  const eventRows = [];
  for (const event of events) {
    const row = document.createElement('div');
    row.className = 'calendar-event-row';
    const body = document.createElement('div');
    body.className = 'calendar-event-row-body';
    const author = document.createElement('div');
    author.className = 'calendar-event-row-author';
    author.textContent = event.authorLabel;
    body.appendChild(author);
    const text = document.createElement('div');
    text.textContent = event.text;
    body.appendChild(text);
    const time = document.createElement('div');
    time.className = 'calendar-event-row-time';
    time.textContent = formatCalendarEventTime(event.createdAt);
    body.appendChild(time);
    if (event.scheduledAt) {
      const schedule = document.createElement('div');
      schedule.className = 'calendar-event-row-time';
      schedule.textContent = event.triggeredAt
        ? `🎉 Fired at ${formatCalendarEventTime(event.triggeredAt)}`
        : `⏳ Scheduled for ${formatCalendarEventTime(event.scheduledAt)}`;
      body.appendChild(schedule);
    }
    row.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'calendar-event-row-actions';
    // #1975: editing is author-only (handleCalendarEvents' own PATCH
    // branch 403s "Not your event" for anyone else) — this modal lists
    // every event on the calendar, not just this viewer's own, so the
    // edit button only renders for rows this session's own account
    // authored, same userId-match idiom as the sign-post/product-review
    // "myPost"/"myReview" checks use elsewhere.
    if (event.userId && currentAuthUser && event.userId === currentAuthUser.userId) {
      const editRowBtn = document.createElement('button');
      editRowBtn.className = 'calendar-event-row-edit';
      editRowBtn.type = 'button';
      editRowBtn.textContent = '✎';
      editRowBtn.setAttribute('aria-label', 'Edit event');
      editRowBtn.addEventListener('click', async () => {
        // #3359: the shared in-app note modal (src/ui/textNoteModal.js), not
        // prompt()/alert(): a live 280 count, an empty or over-long edit
        // refused inside it with the typed text kept, a server error shown
        // inside it. A concurrent delete of this event (#2963) refreshes
        // the list and tells the person, as the old alert path did.
        editRowBtn.disabled = true;
        try {
          await openTextNoteModal({
            title: 'Edit this event',
            label: 'Event details',
            existing: { text: event.text },
            submitLabel: 'Save changes',
            emptyMessage: 'Describe the event first.',
            returnFocusEl: editRowBtn,
            onSubmit: async ({ text }) => {
              try {
                await editCalendarEvent(instanceId, event.eventId, { text });
              } catch (err) {
                // #2963: re-render instead of leaving the stale row behind.
                await renderCalendarEvents();
                if (err?.status !== 404) throw err;
                showInlineActionStatus(calendarEventsModalContentEl, 'This event was already removed, so your edit was not saved.'); // #3889 shape b
                return;
              }
              await renderCalendarEvents();
            },
          });
        } finally {
          editRowBtn.disabled = false;
        }
      });
      actions.appendChild(editRowBtn);
    }
    const deleteRowBtn = document.createElement('button');
    deleteRowBtn.className = 'calendar-event-row-delete';
    deleteRowBtn.type = 'button';
    deleteRowBtn.textContent = '×';
    deleteRowBtn.setAttribute('aria-label', 'Delete event');
    deleteRowBtn.addEventListener('click', async () => {
      // #2388: same moderation-category requirement as the sign-posts panel
      // above -- this panel lists (and lets the landlet owner delete) every
      // event on the calendar, not just this viewer's own.
      const category = await promptModerationCategory();
      if (!category) return;
      deleteRowBtn.disabled = true;
      try {
        await deleteCalendarEvent(instanceId, event.eventId, { category });
        await renderCalendarEvents();
      } catch (err) {
        showInlineActionStatus(calendarEventsModalContentEl, err.message || 'Couldn\'t delete this event.'); // #3889 shape b
        // #2963: re-render instead of just re-enabling the button -- see
        // the sign-posts delete handler's own comment above.
        await renderCalendarEvents();
      }
    });
    actions.appendChild(deleteRowBtn);
    row.appendChild(actions);
    eventRows.push(row);
  }
  calendarEventsListEl.replaceChildren(...eventRows);
}

function openCalendarEventsModal(mesh) {
  calendarEventsTargetMesh = mesh;
  showInlineActionStatus(calendarEventsModalContentEl, '');
  calendarEventsModalEl.classList.add('visible');
  openModalA11y(calendarEventsModalEl, closeCalendarEventsModal);
  calendarEventsListEl.replaceChildren(); // #6079: not the last calendar's events
  calendarEventsEmptyEl.textContent = 'Loading…';
  calendarEventsEmptyEl.hidden = false;
  renderCalendarEvents();
}
function closeCalendarEventsModal() {
  calendarEventsModalEl.classList.remove('visible');
  calendarEventsTargetMesh = null;
  closeModalA11y(calendarEventsModalEl);
}
calendarEventsCloseBtn.addEventListener('click', closeCalendarEventsModal);
calendarEventsUnflagBtn.addEventListener('click', async () => {
  if (!calendarEventsTargetMesh) return;
  const mesh = calendarEventsTargetMesh;
  mesh.userData.isCommunityCalendar = false;
  calendarEventsModalEl.classList.remove('visible');
  calendarEventsTargetMesh = null;
  closeModalA11y(calendarEventsModalEl);
  updateSelectionUI();
  persistLayout();
  await syncUpdate(mesh);
});

// Backup chain (#2050/#2051, docs/API.md's "Placed instance backup
// chains") — an ordered, per-instance list of replacement products,
// auto-activated server-side the moment the active one sells out. Unlike
// Community sign/Calendar above, every placed instance can have one (it's
// not gated behind some other flag), so this button always opens the same
// manage panel directly rather than toggling a flag first — see
// backupChainBtn's own disabled-only (no active state) line in
// updateSelectionUI.
const backupChainModalEl = document.getElementById('backup-chain-modal');
const backupChainModalContentEl = document.getElementById('backup-chain-modal-content');
const backupChainCloseBtn = document.getElementById('backup-chain-close-btn');
const backupChainListEl = document.getElementById('backup-chain-list');
const backupChainEmptyEl = document.getElementById('backup-chain-empty');
const backupChainAddBtn = document.getElementById('backup-chain-add-btn');
let backupChainTargetMesh = null;
// Same stale-fetch guard idiom as signPostsLoadToken/calendarEventsLoadToken
// above.
let backupChainLoadToken = 0;

// #2051: the low-opacity placement/alignment reference the owner
// explicitly asked for ("when placing a backup product, the existing
// product should be visible in low opacity") — a second, independent
// rebuild of the currently-selected instance's own mesh at its own
// position, shown only while the catalog picker is open for a backup
// pick. Never added to productMeshes, so it's automatically never a
// raycast target for selection or the placement-click handler (both only
// ever check that array) — no separate "non-interactive" flag needed,
// same reasoning addBuildModeNeighborOutlines' own low-opacity overlay
// already relies on.
const BACKUP_REFERENCE_OPACITY = 0.35;
let backupReferenceMesh = null;

async function showBackupReferenceMesh(mesh) {
  hideBackupReferenceMesh();
  const reference = await createMeshForInstance({
    templateId: mesh.userData.template.templateId,
    x: mesh.position.x,
    y: mesh.position.y,
    z: mesh.position.z,
    rotationX: mesh.rotation.x,
    rotationY: mesh.rotation.y,
    rotationZ: mesh.rotation.z,
    crop: mesh.userData.crop,
    scale: mesh.userData.scale,
    label: mesh.userData.label,
  });
  if (!reference) return;
  // Same "traverse every part's material(s), including a multi-mesh
  // loaded GLTF" idiom as setShopAvatarOpacity — a product mesh can have
  // arbitrarily many parts, unlike a simple procedural box.
  reference.traverse((object) => {
    if (!object.material) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      material.transparent = true;
      material.opacity = BACKUP_REFERENCE_OPACITY;
    }
  });
  // #2871: x/y/z above was copied straight from mesh.position (already
  // landletElevationGroup-local post-reparenting), so the reference needs
  // to live in that same group to render at the matching height.
  landletElevationGroup.add(reference);
  backupReferenceMesh = reference;
}

// Exported for src/catalog/picker.js (#2558) -- its own closeCatalogPicker
// needs this same cleanup when a Backup chain pick session ends.
export function hideBackupReferenceMesh() {
  if (!backupReferenceMesh) return;
  landletElevationGroup.remove(backupReferenceMesh);
  disposeObject(backupReferenceMesh);
  backupReferenceMesh = null;
}
// #2051: e2e-only hook (same window.__test* convention as
// window.__testShopAvatarHasTransparentMaterial above) -- lets a test
// confirm the low-opacity placement reference actually appears while the
// catalog picker is open for a backup pick, and is gone again once it
// closes, without needing to read raw WebGL pixels. Always inert unless a
// test calls it.
window.__testBackupReferenceMeshVisible = () => backupReferenceMesh !== null;

function formatInstanceBackupTemplateName(templateId) {
  return findTemplate(templateId)?.name ?? templateId;
}

// #6079: as renderSignPosts.
async function renderBackupChain() {
  if (!backupChainTargetMesh) return;
  const myLoadToken = ++backupChainLoadToken;
  const instanceId = backupChainTargetMesh.userData.instanceId;
  let backups;
  try {
    ({ backups } = await fetchInstanceBackups(instanceId));
  } catch (err) {
    if (myLoadToken !== backupChainLoadToken) return; // superseded while fetching
    backupChainListEl.replaceChildren();
    backupChainEmptyEl.textContent = err.message || 'Couldn\'t load the backup chain.';
    backupChainEmptyEl.hidden = false;
    return;
  }
  if (myLoadToken !== backupChainLoadToken) return; // superseded — a newer call owns the list now
  // #1128-style reset-on-success: without this, a past fetch failure
  // leaves this stuck on its error message forever, even once a later
  // load succeeds with an empty (but genuinely empty) chain.
  backupChainEmptyEl.textContent = 'No backups configured yet.';
  backupChainEmptyEl.hidden = backups.length > 0;
  const chainRows = [];
  backups.forEach((backup, index) => {
    const row = document.createElement('div');
    row.className = 'backup-chain-row';
    const name = document.createElement('span');
    name.className = 'backup-chain-row-name';
    name.textContent = `${index + 1}. ${formatInstanceBackupTemplateName(backup.templateId)}`;
    row.appendChild(name);
    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'backup-chain-row-up';
    upBtn.textContent = '▲';
    upBtn.setAttribute('aria-label', 'Move up in the chain');
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => reorderBackupChainRow(backups, index, index - 1));
    row.appendChild(upBtn);
    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'backup-chain-row-down';
    downBtn.textContent = '▼';
    downBtn.setAttribute('aria-label', 'Move down in the chain');
    downBtn.disabled = index === backups.length - 1;
    downBtn.addEventListener('click', () => reorderBackupChainRow(backups, index, index + 1));
    row.appendChild(downBtn);
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'backup-chain-row-remove';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', 'Remove backup');
    removeBtn.addEventListener('click', async () => {
      // #3278: its own in-app modal (not window.confirm), opened over the
      // backup-chain modal; a refusal is shown inside it.
      let failed = false;
      const removed = await confirmDestructive({
        title: 'Remove this backup?',
        message: 'Remove this backup? This can\'t be undone.',
        confirmLabel: 'Remove',
        returnFocusEl: removeBtn,
        restoreModalEl: backupChainModalEl,
        restoreCloseFn: closeBackupChainModal,
        onConfirm: async () => {
          try {
            await deleteInstanceBackup(instanceId, backup.backupId);
          } catch (err) {
            failed = true;
            // #2969: refresh the list right away so a dead row self-heals
            // behind the modal while it shows why the remove failed.
            renderBackupChain();
            throw new Error(err.message || 'Couldn\'t remove this backup.');
          }
        },
      });
      // #2969: a concurrent delete of this same backup (a second open copy
      // of this panel) is the kind of failure that leaves a dead row, and
      // leaving it just repeats the same dead-end delete on every retry. A
      // failure already refreshed the list above; this covers success.
      if (removed) await renderBackupChain();
    });
    row.appendChild(removeBtn);
    chainRows.push(row);
  });
  backupChainListEl.replaceChildren(...chainRows);
}

async function reorderBackupChainRow(backups, fromIndex, toIndex) {
  const reordered = [...backups];
  const [moved] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, moved);
  const instanceId = backupChainTargetMesh.userData.instanceId;
  // Every row's Up/Down button closes over this same `backups` snapshot, so
  // a second reorder click anywhere in the list (same row or a different
  // one) before this request resolves would compute its own move against
  // the same now-stale ordering -- reorderInstanceBackups is a full-replace
  // PUT, so whichever response lands last would silently discard the other.
  // Disabling every currently-enabled button for the duration (restoring
  // only those, not a row's own boundary-disabled Up/Down) closes that
  // window the same way removeBtn's own disable-during-await already does.
  const buttonsToRestore = [...backupChainListEl.querySelectorAll('button:not(:disabled)')];
  buttonsToRestore.forEach((btn) => { btn.disabled = true; });
  try {
    await reorderInstanceBackups(instanceId, reordered.map((backup) => backup.backupId));
    await renderBackupChain();
  } catch (err) {
    // #3889 (shape b): said in the backup-chain panel it came from.
    showInlineActionStatus(backupChainModalContentEl, err.message || 'Couldn\'t reorder the backup chain.');
    // #2969: re-render instead of just re-enabling the buttons -- see
    // removeBtn's own handler above. A concurrent delete of one of these
    // backups (a second open copy of this panel) would 409 this full-
    // replace reorder, and simply re-enabling buttons against the now-
    // stale `backups` list this closure captured would let every retry
    // keep targeting a backup_id that no longer exists.
    await renderBackupChain();
  }
}

function openBackupChainModal(mesh) {
  backupChainTargetMesh = mesh;
  showInlineActionStatus(backupChainModalContentEl, '');
  backupChainModalEl.classList.add('visible');
  openModalA11y(backupChainModalEl, closeBackupChainModal);
  backupChainListEl.replaceChildren(); // #6079: not the last product's chain
  backupChainEmptyEl.textContent = 'Loading…';
  backupChainEmptyEl.hidden = false;
  renderBackupChain();
}
function closeBackupChainModal() {
  backupChainModalEl.classList.remove('visible');
  backupChainTargetMesh = null;
  hideBackupReferenceMesh();
  closeModalA11y(backupChainModalEl);
}
backupChainCloseBtn.addEventListener('click', closeBackupChainModal);
backupChainBtn.addEventListener('click', () => {
  if (selectedMeshes.size !== 1) return;
  const [mesh] = selectedMeshes;
  openBackupChainModal(mesh);
});
backupChainAddBtn.addEventListener('click', async () => {
  if (!backupChainTargetMesh) return;
  const mesh = backupChainTargetMesh;
  const instanceId = mesh.userData.instanceId;
  closeBackupChainModal();
  await showBackupReferenceMesh(mesh);
  openCatalogPickerForPick(
    async (template) => {
      try {
        await addInstanceBackup(instanceId, { templateId: template.templateId });
        await renderBackupChain();
      } catch (err) {
        // #3889 (shape b): back to the backup-chain panel, which says it.
        openBackupChainModal(mesh);
        showInlineActionStatus(backupChainModalContentEl, err.message || 'Couldn\'t add this backup.');
      }
    },
    () => openBackupChainModal(mesh),
  );
});
