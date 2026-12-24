// #2556 (part of #2504/#2500's src/main.js module split, see #2503's
// design comment for the full dependency map): notifications/friends/DM/
// my-lands account-menu chrome, extracted wholesale from src/main.js.
// refreshNotificationsBadge/refreshFriendsBadge/refreshDmBadge are
// exported since mode-entry code in main.js (bootstrap()/enterSellMode()/
// enterLayoutPreviewMode()) and the seller Edit size save flow refresh
// these three badges directly after resolving builderId; everything else
// below is only ever reached from inside this module's own account-menu
// panel/modals.
import { scheduleRetry } from '../retryRead.js';
import { EMPTY_COPY } from '../ui/emptyState.js';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { createPurchaseRow, basketHeadText, createBankPaymentRow, createTabOwedRow } from './myPurchases.js';
import { builderId, currentMode, currentLandletId } from '../world/state.js';
import { isSentByMe } from './dmSide.js';
import { currentAuthUser } from './auth.js';
import { showBudPlace, hideBudPlace } from '../ui/budPlace.js';
import { openWordmarkPicker } from '../ui/wordmarkPicker.js';
import { wordmarkChoiceAvailable, renderWordmark } from '../ui/wordmark.js';
import { setBudWord, clearBudWord } from '../ui/bud.js';
import { formatArea } from '../settings.js';
// formatHiggles/START_MODE_KEY/BUILD_TARGET_LANDLET_ID_KEY stay owned by
// main.js (formatHiggles is a shared money formatter used throughout that
// file; the other two are reload-carried sessionStorage keys read by
// main.js's own resolveLandletId/bootstrap) — imported back the same
// temporary-circular-import way account/auth.js and account/identity.js
// already do for their own not-yet-extracted dependencies.
import { formatHiggles, START_MODE_KEY, BUILD_TARGET_LANDLET_ID_KEY } from '../main.js';
// #2781 (sub-issue of #2777): join/leave a friend voice channel also has
// to open/close this module's own RTCPeerConnection, not just write the
// membership row -- src/shop/voiceChat.js owns that (and keeps running
// its own reconciliation regardless of Shop mode, see that module's own
// comment), so this panel calls into it rather than hitting the API
// directly the way fetchFriendVoiceChannels (read-only, used for
// rendering only) does.
import { joinFriendVoiceChannel, leaveFriendVoiceChannel } from '../shop/voiceChat.js';
import { confirmAndBlockPerson } from '../blocks.js';
import { promptReportReason } from '../ui/reportReasonModal.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { promptBundleName } from '../ui/bundleNameModal.js';
import {
  fetchMyBuilder,
  fetchTaxSummary,
  fetchNotifications,
  fetchMyPurchases,
  disputePurchase,
  fetchUnreadNotificationCount,
  markNotificationRead,
  deleteNotification,
  markAllNotificationsRead,
  clearReadNotifications,
  fetchFriendships,
  sendFriendRequest,
  acceptFriendRequest,
  removeFriendship,
  fetchBlockedPeople,
  unblockPerson,
  fetchWorld,
  fetchBuilders,
  fetchDirectMessages,
  sendDirectMessage,
  sendDirectMessageReport,
  clearDirectMessageIdempotencyKey,
  markDirectMessagesRead,
  fetchUnreadDirectMessageCount,
  fetchAllLandlets,
  renameLandlet,
  setLandletWordmark,
  fetchFriendVoiceChannels,
} from '../api.js';
import { dateTimeText } from '../dateText.js';
import { camera } from '../world/scene.js';
import { friendWhereWords } from './friendWhere.js';

// Builder-facing notifications (see migrations/0038_notifications.sql) —
// currently only ever produced by a seller changing a placed product's
// dimensions (notifyBuildersOfDimensionChange, worker/index.js). A plain
// pill button + badge count, refreshed whenever a builder identity
// resolves or the modal itself opens/closes — no live polling, since
// nothing else in this app pushes updates to an already-open tab either.
const notificationsBtn = document.getElementById('notifications-btn');
const notificationsBadgeEl = document.getElementById('notifications-badge');
const notificationsModalEl = document.getElementById('notifications-modal');
const notificationsCloseBtn = document.getElementById('notifications-close-btn');
const notificationsListEl = document.getElementById('notifications-list');
const notificationsEmptyEl = document.getElementById('notifications-empty');
const notificationsActionsEl = document.getElementById('notifications-actions');
const notificationsMarkAllBtn = document.getElementById('notifications-mark-all-btn');
const notificationsClearReadBtn = document.getElementById('notifications-clear-read-btn');
const notificationsLoadMoreBtn = document.getElementById('notifications-load-more-btn');

// #3774: the faux-layout preview has no flower (its own toolbar sits where the note would grow), so
// nothing is announced there; the badges on the menu buttons still count.
const budShowsNotes = () => document.body.dataset.mode !== 'layoutPreview';

// #3774: both counts are answered only for a verified account (the endpoints refuse the rest with a
// 403, which a page would log as an error), the same bar every other social call in Shop uses.
const canReadMenuCounts = () => Boolean(currentAuthUser?.ageAttested) && currentAuthUser.trustTier !== 'none';

export async function refreshNotificationsBadge() {
  return refreshNotificationsBadgeAttempt(0);
}

// #4317: a failed read is asked again in the background (after 2 s, then 8 s) instead of being kept as the answer,
// so one network blip at start-up does not leave the head without its notices dot for the whole visit.
async function refreshNotificationsBadgeAttempt(attempt) {
  if (!canReadMenuCounts()) return; // #3774: Shop reads it too, with no builder identity of its own
  try {
    // A real count query, not fetchNotifications({ unreadOnly: true })'s
    // own first page — that list is cursor-paginated (issue #320) one
    // page at a time, which would still undercount the badge if this read
    // only the first page's own .length (e.g. a popular auction's worth
    // of bid notifications).
    const count = await fetchUnreadNotificationCount();
    notificationsBadgeEl.textContent = String(count);
    notificationsBadgeEl.hidden = count === 0;
    // #3774: the head says so too, and the note is a door to the Notices leaf.
    if (count > 0 && budShowsNotes()) setBudWord('notices', count === 1 ? 'Notice' : `${count} notices`, { open: () => notificationsBtn.click(), label: count === 1 ? 'You have a notice. Open Notices.' : `You have ${count} notices. Open Notices.` });
    else clearBudWord('notices');
  } catch (err) {
    console.warn('Could not refresh notifications badge:', err);
    scheduleRetry(refreshNotificationsBadgeAttempt, attempt);
  }
}

function formatNotificationTime(isoString) {
  return dateTimeText(isoString);
}

// #245: renderNotifications awaits fetchNotifications() before populating
// the panel; if it's invoked again (e.g. the bell clicked twice in quick
// succession) before that await resolves, the second call's own
// `innerHTML = ''` clears whatever the first call is about to append,
// but nothing then stops the first call's now-stale fetch from appending
// its rows on top of the second call's fresh ones once it resolves —
// duplicate rows, the same missing-re-entrancy-guard shape #244 already
// fixed for renderSignPosts/renderCalendarEvents (lower severity here:
// this always renders the same session-wide list, never a per-click
// target that could show the wrong object's data). Each call captures the
// token's value before it starts awaiting, then checks it's still the
// latest afterward; a superseded call bails out quietly instead of
// rendering anything.
let notificationsLoadToken = 0;
// The cursor for whatever page comes after the ones currently rendered —
// null once there's nothing more to load (see fetchNotifications'/
// handleNotifications' nextCursor, issue #320). Reset to null every time
// renderNotifications starts a fresh first page; advanced by
// loadMoreNotifications as later pages come in.
let notificationsNextCursor = null;

// #3554: actions with nothing to act on are not shown -- Mark all read needs an
// unread notice, Clear read needs a read one, and the row of both needs a row.
function updateNotificationActions() {
  const rows = notificationsListEl.children.length;
  const unread = notificationsListEl.querySelectorAll('.notification-row.unread').length;
  notificationsMarkAllBtn.hidden = unread === 0;
  notificationsClearReadBtn.hidden = rows - unread === 0;
  notificationsActionsEl.hidden = rows === 0 || (unread === 0 && rows - unread === 0);
}

// #4498: where a tap on a notice goes, by its `kind` (set where the notice is made). A notice with no kind,
// or one this build does not know, opens nothing beyond being marked read, as before.
const NOTICE_DESTINATIONS = {
  friends: () => friendsBtn.click(),
  // A new message is read from the friend's thread, which lives in the Friends panel.
  messages: () => friendsBtn.click(),
  // Shipped and refunded notices are about an order the person made: it is read from My purchases.
  purchases: () => myPurchasesBtn.click(),
  // The payout-setup notice (a seller's account that stopped being able to take payouts) reads "Open Payouts to finish": it does, from any mode.
  payouts: () => { import('../sell/payoutsLeaf.js').then((m) => m.openPayoutsLeaf()).catch((err) => console.warn('Could not open Payouts:', err)); },
  // The seller's own notices about a sale (delivery confirmed, refunded, disputed) are read from Orders, a leaf that opens from any mode.
  orders: () => { import('../sell/ordersLeaf.js').then((m) => m.openOrdersLeaf()).catch((err) => console.warn('Could not open Orders:', err)); },
  // A buyer's review of a product, or their feedback on a purchase, is read in My products (the feedback summary on top, a product's reviews on its row).
  products: () => { import('../sell/mode.js').then((m) => m.openSellerModal()).catch((err) => console.warn('Could not open My products:', err)); },
  // An auction bid, outbid or result is read where auctions live: Settings, Build tab.
  auctions: () => { import('../settings/modal.js').then((m) => m.openSettingsOnBuildTab()).catch((err) => console.warn('Could not open auctions:', err)); },
  // A lándlet reassigned to a person, or taken from them, is read where their lándlets are listed: Settings, Build tab.
  landlets: () => { import('../settings/modal.js').then((m) => m.openSettingsOnBuildTab()).catch((err) => console.warn('Could not open lándlets:', err)); },
  // A message about an order is read in that order's thread; the notice carries the thread's id (#5601).
  'order-thread': (refId) => { import('./orderThread.js').then((m) => m.openOrderThreadLeaf({ threadId: refId })).catch((err) => console.warn('Could not open the order messages:', err)); },
  assistant: () => { import('../shop/assistantChat.js').then((m) => m.openAssistantQuestions()).catch((err) => console.warn('Could not open the assistant:', err)); },
};

function openNoticeDestination(kind, refId = null) {
  const open = NOTICE_DESTINATIONS[kind];
  if (!open) return false;
  closeNotificationsModal();
  open(refId);
  return true;
}

function appendNotificationRow(notification) {
  const row = document.createElement('div');
  row.className = 'notification-row';
  row.classList.toggle('unread', !notification.readAt);
  const message = document.createElement('div');
  message.textContent = notification.message;
  row.appendChild(message);
  const time = document.createElement('div');
  time.className = 'notification-row-time';
  time.textContent = formatNotificationTime(notification.createdAt);
  // #3280: the time and a Delete button share one footer line.
  const footer = document.createElement('div');
  footer.className = 'notification-row-footer';
  footer.appendChild(time);
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'notification-row-delete';
  deleteBtn.textContent = 'Delete';
  deleteBtn.setAttribute('aria-label', `Delete notification: ${notification.message}`);
  deleteBtn.addEventListener('click', async (event) => {
    // Deleting must not also fire the row's tap-to-mark-read handler.
    event.stopPropagation();
    deleteBtn.disabled = true;
    try {
      await deleteNotification(notification.notificationId);
    } catch (err) {
      // 404 means it is already gone (a double tap, or another tab): the row
      // should go either way. Anything else leaves it in place, visibly.
      if (err.status !== 404) {
        deleteBtn.disabled = false;
        deleteBtn.textContent = "Couldn't delete — try again";
        return;
      }
    }
    row.remove();
    notificationsEmptyEl.hidden = notificationsListEl.children.length > 0;
    updateNotificationActions();
    refreshNotificationsBadge();
  });
  footer.appendChild(deleteBtn);
  row.appendChild(footer);
  // Tapping any notice marks just that one read — simpler than a
  // separate per-row dismiss button, and "Mark all read" still exists
  // for clearing the whole list at once.
  const hasDestination = Boolean(NOTICE_DESTINATIONS[notification.kind]);
  if (!notification.readAt) {
    const markReadOnClick = async () => {
      try {
        await markNotificationRead(notification.notificationId);
        row.classList.remove('unread');
        row.removeEventListener('click', markReadOnClick);
        row.removeEventListener('keydown', markReadOnKeydown);
        row.removeAttribute('role');
        row.removeAttribute('tabindex');
        row.removeAttribute('aria-label');
        updateNotificationActions();
        refreshNotificationsBadge();
        // #4498: and then the notice is a door to what it is about.
        openNoticeDestination(notification.kind, notification.refId);
      } catch (err) {
        console.warn('Could not mark notification read:', err);
      }
    };
    // #2329: this row has no native button underneath it, so without an
    // explicit role/tabindex/keydown handler it's reachable by mouse only —
    // every other interactive control in this file is a real <button>.
    const markReadOnKeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      markReadOnClick();
    };
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-label', `${hasDestination ? 'Open' : 'Mark notification as read'}: ${notification.message}`);
    row.addEventListener('click', markReadOnClick);
    row.addEventListener('keydown', markReadOnKeydown);
  } else if (hasDestination) {
    // An already-read notice still opens what it is about.
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.setAttribute('aria-label', `Open: ${notification.message}`);
    row.addEventListener('click', () => openNoticeDestination(notification.kind, notification.refId));
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openNoticeDestination(notification.kind, notification.refId);
    });
  }
  notificationsListEl.appendChild(row);
  updateNotificationActions();
}

async function renderNotifications() {
  const myLoadToken = ++notificationsLoadToken;
  notificationsListEl.innerHTML = '';
  updateNotificationActions();
  notificationsLoadMoreBtn.hidden = true;
  notificationsNextCursor = null;
  // #4041: notices are the account's too: the dot on Notices is read in Shop (no builder identity there), so the
  // leaf must be drawn there as well, not left on "Nothing new" under a dot.
  if (!currentAuthUser) return;
  let page;
  try {
    page = await fetchNotifications();
  } catch (err) {
    if (myLoadToken !== notificationsLoadToken) return; // superseded while loading — a newer call owns the panel now
    notificationsEmptyEl.textContent = err.message || 'Couldn\'t load notices.';
    notificationsEmptyEl.hidden = false;
    return;
  }
  if (myLoadToken !== notificationsLoadToken) return; // superseded while loading — a newer call owns the panel now
  // #1128: same reset-on-success fix as reviewEmptyEl in the Seller
  // modal — without it a past fetch failure leaves this stuck on its
  // error message forever, even once a later load succeeds with zero
  // notifications.
  notificationsEmptyEl.textContent = EMPTY_COPY.notices;
  notificationsEmptyEl.hidden = page.notifications.length > 0;
  for (const notification of page.notifications) appendNotificationRow(notification);
  notificationsNextCursor = page.nextCursor;
  notificationsLoadMoreBtn.hidden = !notificationsNextCursor;
}

notificationsLoadMoreBtn.addEventListener('click', async () => {
  const myLoadToken = notificationsLoadToken; // this panel's current, already-rendered load — not a fresh reset
  notificationsLoadMoreBtn.disabled = true;
  showInlineActionStatus(notificationsLoadMoreBtn.parentElement, '');
  try {
    const page = await fetchNotifications({ cursor: notificationsNextCursor });
    if (myLoadToken !== notificationsLoadToken) return; // panel was reset while this page was loading
    for (const notification of page.notifications) appendNotificationRow(notification);
    notificationsNextCursor = page.nextCursor;
    notificationsLoadMoreBtn.hidden = !notificationsNextCursor;
  } catch (err) {
    console.warn('Could not load more notifications:', err);
    // #4562: said beside the button (it used to just come back, which read as a tap that did nothing).
    showInlineActionStatus(notificationsLoadMoreBtn.parentElement, err.message || 'Couldn\'t load more notices. Try again.');
  } finally {
    notificationsLoadMoreBtn.disabled = false;
  }
});

function closeNotificationsModal() {
  notificationsModalEl.classList.remove('visible');
  refreshNotificationsBadge();
  closeModalA11y(notificationsModalEl);
}
notificationsBtn.addEventListener('click', () => {
  notificationsModalEl.classList.add('visible');
  openModalA11y(notificationsModalEl, closeNotificationsModal);
  renderNotifications();
});
notificationsCloseBtn.addEventListener('click', closeNotificationsModal);
notificationsMarkAllBtn.addEventListener('click', async () => {
  if (!currentAuthUser) return;
  notificationsMarkAllBtn.disabled = true;
  showInlineActionStatus(notificationsLoadMoreBtn.parentElement, '');
  try {
    await markAllNotificationsRead();
    await renderNotifications();
    await refreshNotificationsBadge();
  } catch (err) {
    console.warn('Could not mark all notifications read:', err);
    showInlineActionStatus(notificationsLoadMoreBtn.parentElement, err.message || 'Couldn\'t mark your notices read. Try again.'); // #4562
  } finally {
    notificationsMarkAllBtn.disabled = false;
  }
});

// #3280: remove every notice that has already been read, after confirming in
// the in-app modal (#3278). Unread notices are never removed; the modal says so.
notificationsClearReadBtn.addEventListener('click', async () => {
  if (!currentAuthUser) return;
  await confirmDestructive({
    title: 'Clear read notices?',
    message: 'This removes every notice you have already read. Unread notices stay.',
    confirmLabel: 'Clear read',
    returnFocusEl: notificationsClearReadBtn,
    restoreModalEl: notificationsModalEl,
    restoreCloseFn: closeNotificationsModal,
    onConfirm: async () => {
      try {
        await clearReadNotifications();
      } catch (err) {
        throw new Error(err.message || 'Couldn\'t clear read notices.');
      }
      await renderNotifications();
      await refreshNotificationsBadge();
    },
  });
});

// Owner (Control Room feedback): "Builders should see their lánd cap in
// the menu somewhere" — until now the only place it appeared was Settings
// > Build (renderLandCapField, src/build/scene.js), which needs Build mode active *and*
// Settings opened *and* its Build tab picked. Same "no live polling,
// refresh on open" approach as refreshNotificationsBadge/refreshFriendsBadge
// just below, except the source of truth to refresh against is this panel
// itself (see the accountMenuToggle click handler further down) rather
// than a separate modal.
// #3770: the lándlet a person is on is named at the top of the open menu. Shop keeps it current as the
// avatar crosses lándlets (updateShopLandletInfo); Sell's showroom is not a real place, so it names
// nothing; Build names the lándlet being built, read when the menu opens like the cap below it.
async function refreshAccountMenuPlace() {
  if (currentMode === 'sell') {
    hideBudPlace();
    return;
  }
  if (currentMode !== 'build' || !builderId) return;
  try {
    const [landlets, me] = await Promise.all([fetchAllLandlets(), fetchMyBuilder()]);
    // The lándlet being built is the person's own: a person with none yet (the Claim a lándlet sheet is open) still has the
    // lándlet Shop last stood on as the current one, and naming that "by <me>" put their name on someone else's lot.
    const mine = landlets.find((landlet) => landlet.landletId === currentLandletId && landlet.ownerBuilderId === builderId);
    if (!mine) {
      hideBudPlace();
      return;
    }
    showBudPlace({ name: mine.name || mine.landletId, builder: me.label, wordmarkStyle: mine.wordmarkStyle, wordmarkColors: mine.wordmarkColors });
  } catch (err) {
    console.warn('Could not refresh the lándlet name in the menu:', err);
    hideBudPlace();
  }
}

// Tax reporting notice (#613, sub-issue of #350) — same "no live polling,
// refresh on open" approach as refreshAccountMenuPlace. This
// notice itself is purely informational and never blocks anything — #615's
// actual earnings-above-threshold gate (worker/index.js's
// taxThresholdPayoutBlockedError, both live) re-derives "crossed" straight
// from the same totalCents/thresholdCents this notice shows, independent of
// this element ever having been read.
const accountMenuTaxNoticeEl = document.getElementById('account-menu-tax-notice');
const TAX_NOTICE_TEXT = {
  early: (total, threshold) =>
    `You've earned ${formatHiggles(total)} of this year's ${formatHiggles(threshold)} tax-reporting threshold — no action needed yet.`,
  approaching: (total, threshold) =>
    `You're nearing this year's ${formatHiggles(threshold)} tax-reporting threshold (${formatHiggles(total)} so far) — ` +
    `tax paperwork will be required once you cross it.`,
  crossed: (total, threshold) =>
    `You've crossed this year's ${formatHiggles(threshold)} tax-reporting threshold (${formatHiggles(total)} earned) — ` +
    `tax paperwork will be required to access earnings above it.`,
};
async function refreshAccountMenuTaxNotice() {
  if (!builderId) {
    accountMenuTaxNoticeEl.hidden = true;
    return;
  }
  try {
    const summary = await fetchTaxSummary();
    const text = TAX_NOTICE_TEXT[summary.noticeLevel];
    if (!text) {
      accountMenuTaxNoticeEl.hidden = true;
      return;
    }
    accountMenuTaxNoticeEl.textContent = text(summary.totalCents, summary.thresholdCents);
    accountMenuTaxNoticeEl.classList.toggle('crossed', summary.noticeLevel === 'crossed');
    accountMenuTaxNoticeEl.hidden = false;
  } catch (err) {
    console.warn('Couldn\'t refresh tax notice:', err);
    accountMenuTaxNoticeEl.hidden = true;
  }
}

// Friend requests (docs/SPEC.md §6: "Friend/group systems: standard friend
// requests; social map shows an accepted friend's location.") Same plain
// pill-button-plus-badge design as Notices just above, badge counting
// pending incoming requests rather than unread notices.
const friendsBtn = document.getElementById('friends-btn');
const friendsBadgeEl = document.getElementById('friends-badge');
// #1661: shares friends-btn with friendsBadgeEl above but counts something
// different (unread direct messages, not pending incoming requests) —
// messaging has no top-level entry point of its own (openDmModal is only
// reached per-friend from inside the Friends panel), so this rides the
// one button that leads there.
const dmBadgeEl = document.getElementById('dm-badge');
const friendsModalEl = document.getElementById('friends-modal');
const friendsCloseBtn = document.getElementById('friends-close-btn');
const friendsAddBtn = document.getElementById('friends-add-btn');
const friendsStatusEl = document.getElementById('friends-status');
const friendsRetryBtn = document.getElementById('friends-retry-btn'); // #4578
const friendsIncomingListEl = document.getElementById('friends-incoming-list');
const friendsIncomingHeadingEl = document.getElementById('friends-incoming-heading');
const friendsOutgoingListEl = document.getElementById('friends-outgoing-list');
const friendsOutgoingHeadingEl = document.getElementById('friends-outgoing-heading');
const friendsAcceptedListEl = document.getElementById('friends-accepted-list');
const friendsAcceptedHeadingEl = document.getElementById('friends-accepted-heading');
const friendsBlockedListEl = document.getElementById('friends-blocked-list');
const friendsBlockedHeadingEl = document.getElementById('friends-blocked-heading');
const friendsPanelEmptyEl = document.getElementById('friends-panel-empty');
// #3554: a section with nothing in it is not drawn, and one friendly line
// stands in only when all four are empty (standing decision: "The world is
// the product; every piece of interface has to earn the space it takes").
const friendsSectionCounts = { incoming: 0, outgoing: 0, accepted: 0, blocked: 0 };
function setFriendsSectionCount(key, headingEl, count) {
  friendsSectionCounts[key] = count;
  headingEl.hidden = count === 0;
  friendsPanelEmptyEl.hidden = Object.values(friendsSectionCounts).some((n) => n > 0);
}
// #2781: the caller's own current friend-voice-channel membership status
// line, rendered above the Requests/Friends sections -- see index.html's
// own comment on this element.
const friendsVoiceChannelStatusEl = document.getElementById('friends-voice-channel-status');
const friendsMapBtn = document.getElementById('friends-map-btn');
const friendsMapModalEl = document.getElementById('friends-map-modal');
const friendsMapCloseBtn = document.getElementById('friends-map-close-btn');
const friendsMapCanvas = document.getElementById('friends-map-canvas');
const friendsMapEmptyEl = document.getElementById('friends-map-empty');

// Direct messages (#1637) — a thread with one other builder, reached only
// via each accepted friend's own "Message" button below, same "swaps
// places with #friends-modal" idiom friends-map-modal already uses rather
// than stacking as a second modal layer.
const dmModalEl = document.getElementById('dm-modal');
const dmCloseBtn = document.getElementById('dm-close-btn');
const dmModalTitleEl = document.getElementById('dm-modal-title');
const dmStatusEl = document.getElementById('dm-status');
const dmLoadMoreBtn = document.getElementById('dm-load-more-btn');
const dmListEl = document.getElementById('dm-list');
const dmEmptyEl = document.getElementById('dm-empty');
const dmComposeForm = document.getElementById('dm-compose-form');
const dmComposeInput = document.getElementById('dm-compose-input');
const dmSendBtn = document.getElementById('dm-send-btn');
let dmOtherBuilderId = null;
let dmOtherLabel = '';
// Same missing-re-entrancy-guard shape as friendsLoadToken just above —
// opening a thread, sending a message, and the mark-read call each await
// before touching the DOM, so a stale response landing after a fresher one
// (e.g. the modal reopened against a different friend in between) would
// otherwise append that friend's messages into the wrong thread.
let dmLoadToken = 0;
// #1677: the cursor for whatever page of OLDER messages comes after the
// ones currently rendered — null once there's nothing more to load. Same
// shape as savedLayoutsNextCursor/notificationsNextCursor, just paired
// with a "Load more" that prepends above the thread instead of appending
// below it, since older messages belong visually above what's already shown.
let dmNextCursor = null;

function createDmRow(message) {
  const row = document.createElement('div');
  row.className = isSentByMe(message, dmOtherBuilderId) ? 'dm-row sent' : 'dm-row';
  const text = document.createElement('div');
  text.textContent = message.text;
  row.appendChild(text);
  const time = document.createElement('div');
  time.className = 'dm-row-time';
  time.textContent = formatNotificationTime(message.createdAt);
  row.appendChild(time);
  return row;
}

async function renderDmThread() {
  const myLoadToken = ++dmLoadToken;
  dmListEl.innerHTML = '';
  dmStatusEl.textContent = '';
  dmStatusEl.classList.remove('error');
  dmLoadMoreBtn.hidden = true;
  dmNextCursor = null;
  if (!dmOtherBuilderId) return;
  let messages;
  let nextCursor;
  try {
    const page = await fetchDirectMessages(dmOtherBuilderId);
    messages = page.messages;
    nextCursor = page.nextCursor;
  } catch (err) {
    if (myLoadToken !== dmLoadToken) return; // superseded while loading — a newer call owns the panel now
    dmStatusEl.textContent = err.message || 'Couldn\'t load messages.';
    dmStatusEl.classList.add('error');
    return;
  }
  if (myLoadToken !== dmLoadToken) return; // superseded while loading — a newer call owns the panel now
  dmEmptyEl.hidden = messages.length > 0;
  // Newest-first from the server (same shape as notifications) — reversed
  // here so the thread reads chronologically top-to-bottom, like any chat.
  for (const message of [...messages].reverse()) {
    dmListEl.appendChild(createDmRow(message));
  }
  dmNextCursor = nextCursor;
  dmLoadMoreBtn.hidden = !dmNextCursor;
  dmListEl.scrollTop = dmListEl.scrollHeight;
  // Best-effort — opening the thread is "reading" it, same as notifications'
  // own read-on-click idiom, just for the whole thread at once rather than
  // one row at a time.
  try {
    await markDirectMessagesRead(dmOtherBuilderId);
    // #1661: the just-read thread's own messages no longer count toward
    // the unread total — reflect that promptly rather than waiting for
    // some unrelated later refresh to catch up.
    refreshDmBadge();
  } catch (err) {
    console.warn('Could not mark messages read:', err);
  }
}

dmLoadMoreBtn.addEventListener('click', async () => {
  const myLoadToken = dmLoadToken; // this thread's current render — not a fresh reset
  dmLoadMoreBtn.disabled = true;
  dmStatusEl.textContent = '';
  dmStatusEl.classList.remove('error');
  try {
    const page = await fetchDirectMessages(dmOtherBuilderId, { cursor: dmNextCursor });
    if (myLoadToken !== dmLoadToken) return; // thread was closed/reopened against someone else while this page was loading
    // Prepend above the currently-rendered messages (this page is also
    // newest-first, so reverse it the same way the initial render does) and
    // keep the scroll position anchored to what was already visible, rather
    // than jumping to the newly-inserted top the way a plain append-below
    // (saved layouts'/notifications' own idiom) never has to worry about.
    const scrollHeightBefore = dmListEl.scrollHeight;
    const scrollTopBefore = dmListEl.scrollTop;
    const fragment = document.createDocumentFragment();
    for (const message of [...page.messages].reverse()) {
      fragment.appendChild(createDmRow(message));
    }
    dmListEl.insertBefore(fragment, dmListEl.firstChild);
    dmListEl.scrollTop = scrollTopBefore + (dmListEl.scrollHeight - scrollHeightBefore);
    dmNextCursor = page.nextCursor;
    dmLoadMoreBtn.hidden = !dmNextCursor;
  } catch (err) {
    console.warn('Could not load more messages:', err);
    // #4562: the thread's own status line, the same place its first load says it failed.
    if (myLoadToken === dmLoadToken) { // not for a thread that was closed or swapped meanwhile
      dmStatusEl.textContent = err.message || 'Couldn\'t load older messages. Try again.';
      dmStatusEl.classList.add('error');
    }
  } finally {
    dmLoadMoreBtn.disabled = false;
  }
});

function closeDmModal() {
  dmModalEl.classList.remove('visible');
  closeModalA11y(dmModalEl);
  friendsModalEl.classList.add('visible');
  openModalA11y(friendsModalEl, closeFriendsModal);
}

// #5010: a button in a person's row says whose it is to a screen reader ("Accept neighbor"), so the same word beside
// several people is not heard as several identical buttons. The visible word stays as it is.
function nameFor(button, who) {
  button.setAttribute('aria-label', `${button.textContent} ${who}`);
}

function openDmModal(otherBuilderId, otherLabel) {
  dmOtherBuilderId = otherBuilderId;
  dmOtherLabel = otherLabel;
  dmModalTitleEl.textContent = `Messages: ${otherLabel}`;
  dmComposeInput.value = '';
  friendsModalEl.classList.remove('visible');
  closeModalA11y(friendsModalEl);
  dmModalEl.classList.add('visible');
  openModalA11y(dmModalEl, closeDmModal);
  renderDmThread();
}

dmCloseBtn.addEventListener('click', closeDmModal);

// #3140: Block from the DM header. Blocking also ends the friendship, so on
// success this goes back to the (refreshed) friends list rather than leaving a
// thread open with someone who is no longer a friend.
const dmBlockBtn = document.getElementById('dm-block-btn');
dmBlockBtn.addEventListener('click', async () => {
  if (!dmOtherBuilderId) return;
  dmBlockBtn.disabled = true;
  try {
    if (await confirmAndBlockPerson(dmOtherBuilderId)) {
      closeDmModal();
      await renderFriends();
    }
  } finally {
    dmBlockBtn.disabled = false;
  }
});

// #4169: Report from the DM header, like the nearby chat and voice reports: the reason is optional, the outcome is
// said in the thread's own status line and stays until the next action, and the other person is told nothing.
const dmReportBtn = document.getElementById('dm-report-btn');
dmReportBtn.addEventListener('click', async () => {
  if (!dmOtherBuilderId) return;
  const answer = await promptReportReason({ title: 'Report this person for inappropriate conduct?' });
  if (answer === null) return;
  dmReportBtn.disabled = true;
  dmStatusEl.classList.remove('error');
  dmStatusEl.textContent = '';
  try {
    await sendDirectMessageReport({ reportedBuilderId: dmOtherBuilderId, reason: answer.reason || undefined });
    dmStatusEl.textContent = 'Report sent. Thank you.';
  } catch (err) {
    dmStatusEl.classList.add('error');
    dmStatusEl.textContent = `Couldn't submit the report. ${err?.message || 'Try again.'}`;
  } finally {
    dmReportBtn.disabled = false;
  }
});

dmComposeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = dmComposeInput.value.trim();
  if (!text || !dmOtherBuilderId) return;
  dmStatusEl.textContent = '';
  dmStatusEl.classList.remove('error');
  dmSendBtn.disabled = true;
  try {
    await sendDirectMessage(dmOtherBuilderId, text);
    clearDirectMessageIdempotencyKey(dmOtherBuilderId);
    dmComposeInput.value = '';
    await renderDmThread();
  } catch (err) {
    dmStatusEl.textContent = err.message || 'Couldn\'t send this message.';
    dmStatusEl.classList.add('error');
  } finally {
    dmSendBtn.disabled = false;
  }
});

export async function refreshFriendsBadge() {
  return refreshFriendsBadgeAttempt(0);
}

async function refreshFriendsBadgeAttempt(attempt) { // #4317: as refreshNotificationsBadgeAttempt
  if (!canReadMenuCounts()) return; // #3774: as above
  try {
    const friendships = await fetchFriendships();
    const incoming = friendships.filter((f) => f.direction === 'incoming' && f.status === 'pending');
    friendsBadgeEl.textContent = String(incoming.length);
    friendsBadgeEl.hidden = incoming.length === 0;
    // #3774: the head says so too, and the note is a door to Friends, where the request waits.
    if (incoming.length > 0 && budShowsNotes()) setBudWord('friend-requests', incoming.length === 1 ? 'Friend request' : `${incoming.length} friend requests`, { open: () => friendsBtn.click(), label: incoming.length === 1 ? 'Someone sent you a friend request. Open Friends.' : `${incoming.length} friend requests. Open Friends.` });
    else clearBudWord('friend-requests');
  } catch (err) {
    console.warn('Could not refresh friends badge:', err);
    scheduleRetry(refreshFriendsBadgeAttempt, attempt);
  }
}

// #1661: same shape as refreshFriendsBadge/refreshNotificationsBadge just
// above — fetchUnreadDirectMessageCount already existed (and the backend
// endpoint/index behind it), just never had a caller. Same id_verified gate
// the "Message" button itself uses (see its own #1637 comment above) --
// the endpoint is requireIdVerifiedSessionBuilder-gated server-side, so
// calling it for a non-id_verified account would just always 403.
export async function refreshDmBadge() {
  if (!builderId || currentAuthUser?.trustTier !== 'id_verified') return;
  try {
    const count = await fetchUnreadDirectMessageCount();
    dmBadgeEl.textContent = String(count);
    dmBadgeEl.hidden = count === 0;
  } catch (err) {
    console.warn('Could not refresh DM badge:', err);
  }
}

// "Social map" (see worker/index.js's own comment on handleFriendships for
// why this is simplified to a friend's claimed lándlet rather than a live
// position — exact coordinates, not fuzzed, per #1195's owner decision) —
// rendered here as plain text, not an actual map widget. A real map would
// need its own renderer/camera the way the claim flyover does (a full
// WebGL scene, not something to spin up just for a small modal list) —
// this ships the underlying "where do my friends live" data first.
// #4794: where the person is and which way they face, from the camera (the same point Nearby measures from). Not in Sell, whose
// showroom is not a real place on the map.
function myPlace() {
  if (currentMode === 'sell' || !camera) return null;
  const e = camera.matrixWorld.elements;
  return { me: { x: camera.position.x, y: camera.position.y }, forward: { x: -e[8], y: -e[9] } };
}

function friendWhere(friendship) {
  const place = myPlace();
  return place ? friendWhereWords(place.me, place.forward, friendship.otherLandlet.center) : '';
}

function friendLocationText(friendship) {
  if (!friendship.otherLandlet) return "Hasn't claimed a lándlet yet";
  // #4794: how far and which way from here, in Nearby's words, in place of the lándlet's raw (x, y) in metres.
  const where = friendWhere(friendship);
  return where ? `${friendship.otherLandlet.name} · ${where}` : friendship.otherLandlet.name;
}

function friendLabelByBuilderId(otherBuilderId, accepted) {
  return accepted.find((f) => f.otherBuilderId === otherBuilderId)?.otherLabel ?? otherBuilderId;
}

// #2781 (sub-issue of #2777): renders the caller's own current friend-
// voice-channel membership (at most one meaningfully distinct status this
// simple panel shows -- own channel takes priority if, unusually, the
// caller is somehow a member of more than one at once) above the ordinary
// friend-request sections. `channels` is whatever GET /voice/friend-
// channels just returned -- every channel the caller is currently a
// member of, including one they themselves own. Stays empty (CSS hides
// the element via :empty) when that list is empty.
function renderFriendVoiceChannelStatus(channels, accepted) {
  friendsVoiceChannelStatusEl.innerHTML = '';
  if (channels.length === 0) return;
  const active = channels.find((c) => c.ownerBuilderId === builderId) ?? channels[0];
  const isOwner = active.ownerBuilderId === builderId;
  const otherMembers = active.members.filter((memberBuilderId) => memberBuilderId !== builderId);

  const row = document.createElement('div');
  row.className = 'friend-row';
  const body = document.createElement('div');
  body.className = 'friend-row-body';
  const label = document.createElement('div');
  label.className = 'friend-row-label';
  if (isOwner) {
    label.textContent = otherMembers.length > 0
      ? `Your voice channel — ${otherMembers.map((m) => friendLabelByBuilderId(m, accepted)).join(', ')}`
      : 'Your voice channel (no one has joined yet)';
  } else {
    label.textContent = `In ${friendLabelByBuilderId(active.ownerBuilderId, accepted)}'s voice channel`;
  }
  body.appendChild(label);
  row.appendChild(body);

  const actions = document.createElement('div');
  actions.className = 'friend-row-actions';
  const leaveBtn = document.createElement('button');
  leaveBtn.type = 'button';
  leaveBtn.className = 'danger';
  // The owner leaving ends the channel for everyone -- see
  // worker/lib/social.js's handleFriendVoiceChannels for why, same reason
  // this says "End" rather than "Leave" for that case.
  leaveBtn.textContent = isOwner ? 'End' : 'Leave';
  leaveBtn.addEventListener('click', async () => {
    leaveBtn.disabled = true;
    try {
      await leaveFriendVoiceChannel(active.ownerBuilderId);
      await renderFriends();
    } catch (err) {
      friendsStatusEl.textContent = err.message || 'Couldn\'t leave the voice channel.';
      friendsStatusEl.classList.add('error');
      leaveBtn.disabled = false;
    }
  });
  actions.appendChild(leaveBtn);
  row.appendChild(actions);
  friendsVoiceChannelStatusEl.appendChild(row);
}

// #257: same missing-re-entrancy-guard shape as #244/#245 —
// renderFriends() is called from many places in quick succession (opening
// the panel, accepting/declining/cancelling a request, closing/reopening
// via friendsCloseBtn's own refreshFriendsBadge()), and each of those
// awaits fetchFriendships() before touching the DOM. An earlier call's
// now-stale response would otherwise append duplicate rows on top of a
// later call's fresh ones once it resolves. Same monotonic-token fix as
// axisPreviewLoadToken/notificationsLoadToken.
let friendsLoadToken = 0;

async function renderFriends() {
  const myLoadToken = ++friendsLoadToken;
  friendsIncomingListEl.innerHTML = '';
  friendsOutgoingListEl.innerHTML = '';
  friendsAcceptedListEl.innerHTML = '';
  friendsRetryBtn.hidden = true; // #4578: a new load starts without the retry control
  // #4041: friends are the account's (user_id), not a builder's, so the list draws in Shop, which has no builder
  // identity of its own, exactly as the dot and the note on the head (refreshFriendsBadge) already read them there.
  // It used to stop here for a missing builder id and left the page's own "No friends yet" showing under a waiting request.
  if (!currentAuthUser) return;
  let friendships;
  try {
    friendships = await fetchFriendships();
  } catch (err) {
    if (myLoadToken !== friendsLoadToken) return; // superseded while loading — a newer call owns the panel now
    friendsStatusEl.textContent = err.message || 'Couldn\'t load friends.';
    friendsStatusEl.classList.add('error');
    // #4578: a list that could not be loaded is not an empty one: no "No friends yet", and a way to try again.
    friendsPanelEmptyEl.hidden = true;
    friendsRetryBtn.hidden = false;
    return;
  }
  if (myLoadToken !== friendsLoadToken) return; // superseded while loading — a newer call owns the panel now
  const incoming = friendships.filter((f) => f.direction === 'incoming' && f.status === 'pending');
  const outgoing = friendships.filter((f) => f.direction === 'outgoing' && f.status === 'pending');
  const accepted = friendships.filter((f) => f.status === 'accepted');

  // #2781: voice-channel membership requires the same id_verified bar as
  // the signaling relay itself (worker/lib/social.js's
  // requireIdVerifiedSessionBuilder) -- skip the fetch entirely rather
  // than let it 403 for a caller who could never use this anyway.
  let friendVoiceChannels = [];
  if (currentAuthUser?.trustTier === 'id_verified') {
    try {
      friendVoiceChannels = await fetchFriendVoiceChannels();
    } catch {
      // Best-effort -- a failed fetch here only means no voice-channel
      // status/buttons this render, not a reason to fail the whole panel.
    }
  }
  if (myLoadToken !== friendsLoadToken) return; // superseded while loading — a newer call owns the panel now
  renderFriendVoiceChannelStatus(friendVoiceChannels, accepted);

  setFriendsSectionCount('incoming', friendsIncomingHeadingEl, incoming.length);
  for (const friendship of incoming) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    const body = document.createElement('div');
    body.className = 'friend-row-body';
    const label = document.createElement('div');
    label.className = 'friend-row-label';
    label.textContent = friendship.otherLabel;
    body.appendChild(label);
    row.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'friend-row-actions';
    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.textContent = 'Accept';
    nameFor(acceptBtn, friendship.otherLabel);
    acceptBtn.addEventListener('click', async () => {
      acceptBtn.disabled = true;
      try {
        await acceptFriendRequest(friendship.friendshipId);
        await renderFriends();
        await refreshFriendsBadge();
      } catch (err) {
        friendsStatusEl.textContent = err.message || 'Couldn\'t accept this friend request.';
        friendsStatusEl.classList.add('error');
        acceptBtn.disabled = false;
      }
    });
    actions.appendChild(acceptBtn);
    const declineBtn = document.createElement('button');
    declineBtn.type = 'button';
    declineBtn.className = 'danger';
    declineBtn.textContent = 'Decline';
    nameFor(declineBtn, friendship.otherLabel);
    declineBtn.addEventListener('click', async () => {
      declineBtn.disabled = true;
      try {
        await removeFriendship(friendship.friendshipId);
        await renderFriends();
        await refreshFriendsBadge();
      } catch (err) {
        friendsStatusEl.textContent = err.message || 'Couldn\'t decline this friend request.';
        friendsStatusEl.classList.add('error');
        declineBtn.disabled = false;
      }
    });
    actions.appendChild(declineBtn);
    row.appendChild(actions);
    friendsIncomingListEl.appendChild(row);
  }

  setFriendsSectionCount('outgoing', friendsOutgoingHeadingEl, outgoing.length);
  for (const friendship of outgoing) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    const body = document.createElement('div');
    body.className = 'friend-row-body';
    const label = document.createElement('div');
    label.className = 'friend-row-label';
    label.textContent = friendship.otherLabel;
    body.appendChild(label);
    row.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'friend-row-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'danger';
    cancelBtn.textContent = 'Cancel';
    nameFor(cancelBtn, friendship.otherLabel);
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      try {
        await removeFriendship(friendship.friendshipId);
        await renderFriends();
      } catch (err) {
        friendsStatusEl.textContent = err.message || 'Couldn\'t cancel this friend request.';
        friendsStatusEl.classList.add('error');
        cancelBtn.disabled = false;
      }
    });
    actions.appendChild(cancelBtn);
    row.appendChild(actions);
    friendsOutgoingListEl.appendChild(row);
  }

  setFriendsSectionCount('accepted', friendsAcceptedHeadingEl, accepted.length);
  for (const friendship of accepted) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    const body = document.createElement('div');
    body.className = 'friend-row-body';
    const label = document.createElement('div');
    label.className = 'friend-row-label';
    label.textContent = friendship.otherLabel;
    body.appendChild(label);
    const location = document.createElement('div');
    location.className = 'friend-row-location';
    location.textContent = friendLocationText(friendship);
    body.appendChild(location);
    row.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'friend-row-actions';
    // #1637: DM requires BOTH sides to be trust_tier === 'id_verified' —
    // only this viewer's own tier is known client-side, so the button is
    // gated on that alone; if the other side isn't id_verified, sending
    // still fails with the server's own clear error, shown in dmStatusEl.
    // #3145: friendships key on the account, so a friend can briefly have no
    // builder profile (null otherBuilderId); direct messages and voice are
    // still addressed to a builder profile, so there is nothing to offer then.
    if (currentAuthUser?.trustTier === 'id_verified' && friendship.otherBuilderId) {
      const messageBtn = document.createElement('button');
      messageBtn.type = 'button';
      messageBtn.textContent = 'Message';
      nameFor(messageBtn, friendship.otherLabel);
      messageBtn.addEventListener('click', () => openDmModal(friendship.otherBuilderId, friendship.otherLabel));
      actions.appendChild(messageBtn);

      // #2781: same id_verified gate as Message just above (voice signaling
      // requires it too, worker/lib/social.js's requireIdVerifiedSessionBuilder).
      // Only one of the two buttons below ever shows for a given friend:
      // "Leave voice" once already a member of THIS friend's channel
      // (friendsVoiceChannelStatusEl above already covers ending/leaving
      // whichever channel is active in general -- this is just the
      // same action, reachable from this friend's own row too), or
      // "Join voice" only while the caller isn't a member of ANY channel
      // yet -- this simple one-row-per-friend UI doesn't attempt to show
      // "switch channels" or multi-channel membership at once.
      const myChannelWithThisFriend = friendVoiceChannels.find((c) => c.ownerBuilderId === friendship.otherBuilderId);
      if (myChannelWithThisFriend) {
        const leaveVoiceBtn = document.createElement('button');
        leaveVoiceBtn.type = 'button';
        leaveVoiceBtn.textContent = 'Leave voice';
        nameFor(leaveVoiceBtn, friendship.otherLabel);
        leaveVoiceBtn.addEventListener('click', async () => {
          leaveVoiceBtn.disabled = true;
          try {
            await leaveFriendVoiceChannel(friendship.otherBuilderId);
            await renderFriends();
          } catch (err) {
            friendsStatusEl.textContent = err.message || 'Couldn\'t leave this voice channel.';
            friendsStatusEl.classList.add('error');
            leaveVoiceBtn.disabled = false;
          }
        });
        actions.appendChild(leaveVoiceBtn);
      } else if (friendVoiceChannels.length === 0) {
        const joinVoiceBtn = document.createElement('button');
        joinVoiceBtn.type = 'button';
        joinVoiceBtn.textContent = 'Join voice';
        nameFor(joinVoiceBtn, friendship.otherLabel);
        joinVoiceBtn.addEventListener('click', async () => {
          joinVoiceBtn.disabled = true;
          try {
            await joinFriendVoiceChannel(friendship.otherBuilderId);
            await renderFriends();
          } catch (err) {
            friendsStatusEl.textContent = err.message || 'Couldn\'t join this voice channel.';
            friendsStatusEl.classList.add('error');
            joinVoiceBtn.disabled = false;
          }
        });
        actions.appendChild(joinVoiceBtn);
      }
    }
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'danger';
    removeBtn.textContent = 'Remove';
    nameFor(removeBtn, friendship.otherLabel);
    removeBtn.addEventListener('click', async () => {
      // #3278: confirmed in its own in-app modal (not window.confirm), opened
      // over the friends list; a refusal is shown inside it.
      const removed = await confirmDestructive({
        title: 'Remove this friend?',
        message: `Remove ${friendship.otherLabel} as a friend?`,
        confirmLabel: 'Remove',
        returnFocusEl: removeBtn,
        restoreModalEl: friendsModalEl,
        restoreCloseFn: closeFriendsModal,
        onConfirm: async () => {
          try {
            await removeFriendship(friendship.friendshipId);
          } catch (err) {
            throw new Error(err.message || 'Couldn\'t remove this friend.');
          }
        },
      });
      if (removed) await renderFriends();
    });
    actions.appendChild(removeBtn);
    // #3140: Block sits next to Remove. It also ends the friendship (silently).
    const blockBtn = document.createElement('button');
    blockBtn.type = 'button';
    blockBtn.className = 'danger';
    blockBtn.textContent = 'Block';
    nameFor(blockBtn, friendship.otherLabel);
    blockBtn.addEventListener('click', async () => {
      if (await confirmAndBlockPerson(friendship.otherBuilderId, {
        restoreModalEl: friendsModalEl,
        restoreCloseFn: closeFriendsModal,
        returnFocusEl: blockBtn,
      })) await renderFriends();
    });
    actions.appendChild(blockBtn);
    row.appendChild(actions);
    friendsAcceptedListEl.appendChild(row);
  }
  await renderBlockedPeople(myLoadToken);
}

// #3140: the people this account has blocked, with Unblock. Account-level, so
// it lists by username rather than any builder label.
async function renderBlockedPeople(myLoadToken) {
  let blocks;
  try {
    blocks = await fetchBlockedPeople();
  } catch {
    return; // best-effort: a failed load leaves the section as it was
  }
  if (myLoadToken !== friendsLoadToken) return;
  friendsBlockedListEl.innerHTML = '';
  setFriendsSectionCount('blocked', friendsBlockedHeadingEl, blocks.length);
  for (const block of blocks) {
    const row = document.createElement('div');
    row.className = 'friend-row';
    const body = document.createElement('div');
    body.className = 'friend-row-body';
    const label = document.createElement('div');
    label.className = 'friend-row-label';
    label.textContent = block.username;
    body.appendChild(label);
    row.appendChild(body);
    const actions = document.createElement('div');
    actions.className = 'friend-row-actions';
    const unblockBtn = document.createElement('button');
    unblockBtn.type = 'button';
    unblockBtn.textContent = 'Unblock';
    nameFor(unblockBtn, block.username);
    unblockBtn.addEventListener('click', async () => {
      unblockBtn.disabled = true;
      try {
        await unblockPerson(block.userId);
        await renderFriends();
      } catch (err) {
        friendsStatusEl.textContent = err.message || 'Couldn\'t unblock this person.';
        friendsStatusEl.classList.add('error');
        unblockBtn.disabled = false;
      }
    });
    actions.appendChild(unblockBtn);
    row.appendChild(actions);
    friendsBlockedListEl.appendChild(row);
  }
}

// #1205: plots every accepted friend's claimed lándlet at once, rather
// than the per-friend inline text friendLocationText already shows.
// Deliberately a plain 2D canvas, not a three.js scene like the claim
// flyover's own world map (loadLandletMap) — that one needs a full WebGL
// renderer because it draws every landlet's real polygon with click-to-
// select/confirm wiring; this only needs to plot a handful of already-known
// (x, y) points with labels, which a 2D canvas context does directly with
// no scene/camera/renderer setup at all. World-radius-scaled the same way
// the claim flyover sizes itself, just via a linear 2D transform instead of
// a 3D camera. A friend with no claimed lándlet (otherLandlet null) is
// simply omitted, same as friendLocationText's own "hasn't claimed a
// lándlet yet" case — there's no position to plot for them.
//
// #1348: closing and quickly reopening the map modal fires a second
// drawFriendsMap() before the first's own fetch has resolved — the same
// stale-response-lands-after-a-fresher-one race renderFriends/renderSignPosts/
// renderCalendarEvents already guard against with their own load token. No
// guard existed here, so the earlier (slower) call's response could still
// clear the canvas and redraw with stale points on top of the later call's
// already-correct ones.
let friendsMapLoadToken = 0;
async function drawFriendsMap() {
  const myLoadToken = ++friendsMapLoadToken;
  let world;
  let friendships;
  try {
    [world, friendships] = await Promise.all([fetchWorld(), fetchFriendships()]);
  } catch (err) {
    if (myLoadToken !== friendsMapLoadToken) return; // superseded while loading — a newer call owns the map now
    console.warn('Could not load the friends map:', err);
    friendsMapEmptyEl.textContent = err.message || 'Couldn\'t load the friends map.';
    friendsMapEmptyEl.hidden = false;
    return;
  }
  if (myLoadToken !== friendsMapLoadToken) return; // superseded while loading — a newer call owns the map now
  const located = friendships.filter((f) => f.status === 'accepted' && f.otherLandlet);
  friendsMapEmptyEl.hidden = located.length > 0;
  // #1252: clear any stale canvas content/points from a previous render
  // before the early return below -- otherwise reopening the map after
  // going from "has located friends" back to zero left the last drawn
  // dots/labels on screen underneath the (now-shown) empty-state message,
  // and window.__friendsMapPoints kept pointing at friends who are no
  // longer located.
  friendsMapCanvas.getContext('2d').clearRect(0, 0, friendsMapCanvas.width, friendsMapCanvas.height);
  window.__friendsMapPoints = [];
  window.__friendsMapMe = null; // #4794: the person's own mark goes with the rest of a cleared map
  if (located.length === 0) return;

  // Matches the canvas's own CSS size (width: 100%, aspect-ratio: 1) in
  // real pixels, so the drawing isn't blurrily upscaled/downscaled from a
  // mismatched default 300x150 canvas backing size.
  const rect = friendsMapCanvas.getBoundingClientRect();
  friendsMapCanvas.width = rect.width;
  friendsMapCanvas.height = rect.height;
  const ctx = friendsMapCanvas.getContext('2d');
  const centerPx = { x: friendsMapCanvas.width / 2, y: friendsMapCanvas.height / 2 };
  // A little inset so a friend right at the world edge doesn't plot a dot
  // half-clipped by the canvas border.
  const pxPerMeter = (Math.min(centerPx.x, centerPx.y) * 0.9) / world.radiusM;
  // World +Y is "up"/North (see updateCompassNeedle's own comment on this
  // app's one existing map-orientation convention) — canvas +Y is down, so
  // the y axis is negated going from world meters to canvas pixels.
  function worldToCanvas(x, y) {
    return { x: centerPx.x + x * pxPerMeter, y: centerPx.y - y * pxPerMeter };
  }

  ctx.clearRect(0, 0, friendsMapCanvas.width, friendsMapCanvas.height);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(centerPx.x, centerPx.y, Math.min(centerPx.x, centerPx.y) * 0.9, 0, Math.PI * 2);
  ctx.stroke();

  // A canvas fillStyle has to be an actual resolved color, not a raw
  // `var(...)` reference the way a stylesheet declaration can use —
  // resolved once here via getComputedStyle rather than per-point below.
  const labelColor = getComputedStyle(document.documentElement).getPropertyValue('--pill-text').trim();

  // #1205's own test diagnostic (same "expose what a test needs to read
  // back" idiom as window.__shopAvatarOrientation/__shopOtherAvatars) —
  // canvas pixel content isn't otherwise inspectable from an e2e test
  // without reading back raw ImageData.
  window.__friendsMapPoints = [];
  // #4794: a mark for the person themselves, so a friend's dot is somewhere relative to them.
  const place = myPlace();
  if (place) {
    const mine = worldToCanvas(place.me.x, place.me.y);
    ctx.fillStyle = '#4c9a2a';
    ctx.beginPath();
    ctx.arc(mine.x, mine.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = labelColor;
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('You', mine.x, mine.y + 20);
    window.__friendsMapMe = { x: mine.x, y: mine.y };
  } else {
    window.__friendsMapMe = null;
  }
  // The canvas is a picture, so a screen reader hears the same thing as text.
  friendsMapCanvas.setAttribute('role', 'img');
  friendsMapCanvas.setAttribute('aria-label', 'Friends map. ' + located.map((f) => `${f.otherLabel ?? 'A friend'}: ${friendLocationText(f)}`).join('. '));
  for (const friendship of located) {
    const { x, y } = worldToCanvas(friendship.otherLandlet.center.x, friendship.otherLandlet.center.y);
    ctx.fillStyle = '#2f7de1';
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = labelColor;
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(friendship.otherLabel ?? '', x, y - 10);
    window.__friendsMapPoints.push({ builderId: friendship.otherBuilderId, label: friendship.otherLabel, x, y });
  }
}

function closeFriendsMapModal() {
  friendsMapModalEl.classList.remove('visible');
  closeModalA11y(friendsMapModalEl);
  friendsModalEl.classList.add('visible');
  openModalA11y(friendsModalEl, closeFriendsModal);
}
friendsMapBtn.addEventListener('click', () => {
  friendsModalEl.classList.remove('visible');
  closeModalA11y(friendsModalEl);
  friendsMapModalEl.classList.add('visible');
  openModalA11y(friendsMapModalEl, closeFriendsMapModal);
  drawFriendsMap();
});
friendsMapCloseBtn.addEventListener('click', closeFriendsMapModal);

// Account menu (docs/API.md's "Frontend-only account menu") — the
// Log in/Notices/Friends/Settings buttons above are unchanged in every
// other respect; this only adds the expand/collapse chrome around them.
// Each row's own click handler (accountAuthBtn/notificationsBtn/
// friendsBtn/settingsBtn, all defined elsewhere) already opens its own
// modal, so the only extra behavior needed here is closing the menu once
// a row is picked, and closing it on an outside tap the way every other
// transient popover in this app does.
const accountMenuToggle = document.getElementById('account-menu-toggle');
const accountMenuPanel = document.getElementById('account-menu-panel');
accountMenuToggle.addEventListener('click', () => {
  const expanding = !accountMenuPanel.classList.contains('expanded');
  accountMenuPanel.classList.toggle('expanded');
  accountMenuToggle.classList.toggle('active', accountMenuPanel.classList.contains('expanded'));
  accountMenuToggle.setAttribute('aria-expanded', String(expanding));
  if (expanding) {
    // #3701: a leaf-shaped sheet that is open (Sell's My products) folds when the bud opens, so
    // the petals never unfold over it.
    document.dispatchEvent(new CustomEvent('bud-opening'));
    refreshAccountMenuPlace();
    refreshAccountMenuTaxNotice();
    // #1167 (owner direction, 2026-10-01): My Lands only makes sense from
    // the Build tab, not Shop or Sell — it shipped visible in every mode
    // since nothing here ever gated it on currentMode. Recomputed on open
    // rather than at mode-switch time, same timing the place line
    // just above already uses for this same panel.
    myLandsBtn.hidden = currentMode !== 'build';
  }
});
for (const row of accountMenuPanel.querySelectorAll('button')) {
  row.addEventListener('click', () => {
    accountMenuPanel.classList.remove('expanded');
    accountMenuToggle.classList.remove('active');
    accountMenuToggle.setAttribute('aria-expanded', 'false');
  });
}
document.addEventListener('click', (event) => {
  if (!accountMenuPanel.classList.contains('expanded')) return;
  if (accountMenuToggle.contains(event.target) || accountMenuPanel.contains(event.target)) return; // #3649: the toggle now has children (the bud logo)
  // #3760: the ring's petals (the three places and Menu) decide for themselves: one for a place you are not in
  // folds the bud (src/ui/bud.js), the others change which menu is open and leave it open.
  if (event.target.closest?.('#bud-modes')) return;
  accountMenuPanel.classList.remove('expanded');
  accountMenuToggle.classList.remove('active');
  accountMenuToggle.setAttribute('aria-expanded', 'false');
});

// #1150 (owner request, 2026-10-01, via a live Control Room conversation):
// a land's name/size were visible while standing on it in Shop mode
// (updateShopLandletInfo above) but nowhere in Build mode at all, and a
// builder who owns more than one claimed landlet (auctions can transfer
// extra ones in — see ownedLandletsByBuilderId's own comment in
// worker/index.js, and resolveLandletId's own comment above) had no way to
// see or switch between them. Same modal shell/row-reuse shape as the
// Settings > Build version-history list just above (.version-row/
// .version-action-btn), and the same plain prompt()-based rename flow as
// renameBuilder/renameSeller/updateCatalogTemplate's own UI call sites.
const myLandsBtn = document.getElementById('my-lands-btn');
const myLandsModalEl = document.getElementById('my-lands-modal');
const myLandsCloseBtn = document.getElementById('my-lands-close-btn');
const myLandsStatusEl = document.getElementById('my-lands-status');
const myLandsListEl = document.getElementById('my-lands-list');
const myLandsEmptyEl = document.getElementById('my-lands-empty');
// #4202: the lándlet cap, drawn as a small meter in this leaf (it was a bare line of text lying on the world
// under the menu). Two figures in the unit the rest of Build uses, and what raises the cap, in words.
const myLandsCapEl = document.getElementById('my-lands-cap');
const myLandsCapMeterEl = document.getElementById('my-lands-cap-meter');
const myLandsCapFillEl = document.getElementById('my-lands-cap-fill');
const myLandsCapWordsEl = document.getElementById('my-lands-cap-words');
async function renderMyLandsCap(myToken) {
  try {
    const me = await fetchMyBuilder();
    if (myToken !== myLandsLoadToken) return;
    const held = me.ownedAreaM2 ?? 0;
    const cap = me.landCapM2;
    const share = cap > 0 ? Math.min(1, held / cap) : 0;
    myLandsCapMeterEl.setAttribute('aria-valuemax', String(cap));
    myLandsCapMeterEl.setAttribute('aria-valuenow', String(Math.min(held, cap)));
    myLandsCapMeterEl.setAttribute('aria-valuetext', `${formatArea(held, 0)} of ${formatArea(cap, 0)}`);
    myLandsCapFillEl.style.width = `${Math.round(share * 100)}%`;
    myLandsCapWordsEl.textContent = `You hold ${formatArea(held, 0)} of the ${formatArea(cap, 0)} you may hold.`;
    myLandsCapEl.hidden = false;
  } catch (err) {
    if (myToken === myLandsLoadToken) myLandsCapEl.hidden = true;
    console.warn('Could not load the lándlet cap:', err);
  }
}

// Monotonic-token guard, same idiom as friendsLoadToken/notificationsLoadToken
// above: myLandsBtn's click handler calls renderMyLands() directly on every
// click, including while a previous call's fetchAllLandlets() is still in
// flight (rapid double-click, or close-then-reopen before it resolves) — an
// earlier call's now-stale response would otherwise overwrite a later call's
// fresh render.
let myLandsLoadToken = 0;

async function renderMyLands() {
  const myToken = ++myLandsLoadToken;
  myLandsStatusEl.textContent = '';
  myLandsStatusEl.classList.remove('error');
  myLandsEmptyEl.hidden = true;
  myLandsCapEl.hidden = true;
  myLandsListEl.innerHTML = '<div class="settings-empty-note">Loading…</div>';
  if (builderId) renderMyLandsCap(myToken);
  if (!builderId) {
    myLandsListEl.innerHTML = '';
    myLandsEmptyEl.hidden = false;
    return;
  }
  let owned;
  try {
    owned = await fetchAllLandlets({ status: 'claimed', ownerBuilderId: builderId });
  } catch (err) {
    if (myToken !== myLandsLoadToken) return; // superseded while loading — a newer call owns the panel now
    myLandsListEl.innerHTML = '';
    myLandsStatusEl.textContent = err.message || 'Couldn\'t load your lándlets.';
    myLandsStatusEl.classList.add('error');
    return;
  }
  if (myToken !== myLandsLoadToken) return; // superseded while loading — a newer call owns the panel now
  myLandsListEl.innerHTML = '';
  if (owned.length === 0) {
    myLandsEmptyEl.hidden = false;
    return;
  }
  for (const landlet of owned) {
    const row = document.createElement('div');
    row.className = 'version-row';

    const info = document.createElement('div');
    info.className = 'version-row-info';
    // A real <button>, not an <a> — this always goes through the same
    // reload-into-Build dance every mode switch in this file already uses
    // (START_MODE_KEY's own comment), never a same-page navigation.
    const openLink = document.createElement('button');
    openLink.type = 'button';
    openLink.className = 'my-lands-open-link';
    // #3784: the name in the lettering and colours its builder chose, through the one renderer (#3782); a
    // lándlet with no choice, or while only the default is on offer, reads exactly as before.
    const openName = document.createElement('span');
    openName.className = 'bud-place-name';
    renderWordmark(openName, { name: landlet.name, styleId: landlet.wordmarkStyle, colourId: landlet.wordmarkColors });
    openLink.appendChild(openName);
    openLink.addEventListener('click', () => {
      sessionStorage.setItem(BUILD_TARGET_LANDLET_ID_KEY, landlet.landletId);
      sessionStorage.setItem(START_MODE_KEY, 'build');
      location.reload();
    });
    info.appendChild(openLink);
    info.append(` — ${formatArea(landlet.areaM2)}`);
    row.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'version-row-actions';
    const renameBtn = document.createElement('button');
    renameBtn.className = 'version-action-btn';
    renameBtn.type = 'button';
    renameBtn.textContent = 'Rename';
    renameBtn.addEventListener('click', async () => {
      // #3359: the shared in-app name modal instead of window.prompt() (a
      // browser that suppresses native dialogs made Rename do nothing). Its
      // input is maxlength 100, so the old over-length alert() is gone.
      const result = await promptBundleName({ title: 'Rename this lándlet', initialName: landlet.name });
      if (!result || result.name === landlet.name) return;
      const next = result.name;
      myLandsStatusEl.textContent = '';
      myLandsStatusEl.classList.remove('error');
      renameBtn.disabled = true;
      try {
        // #1150: server enforces uniqueness across every landlet, not just
        // this builder's own — a collision surfaces here as the server's
        // own friendly message via requestJson's rejection.
        const updated = await renameLandlet(landlet.landletId, next);
        landlet.name = updated.name;
        renderWordmark(openName, { name: landlet.name, styleId: landlet.wordmarkStyle, colourId: landlet.wordmarkColors });
      } catch (err) {
        myLandsStatusEl.textContent = err.message || 'Couldn\'t rename this lándlet.';
        myLandsStatusEl.classList.add('error');
      } finally {
        renameBtn.disabled = false;
      }
    });
    actions.appendChild(renameBtn);
    // #3783: Wordmark sits beside Rename and is drawn only when there is something to choose (a control is not
    // drawn for a person it can only refuse): with the default alone on offer (shared/wordmark-set.js) it is absent.
    if (wordmarkChoiceAvailable()) {
      const wordmarkBtn = document.createElement('button');
      wordmarkBtn.className = 'version-action-btn';
      wordmarkBtn.type = 'button';
      wordmarkBtn.textContent = 'Wordmark';
      wordmarkBtn.addEventListener('click', async () => {
        await openWordmarkPicker({
          name: landlet.name,
          styleId: landlet.wordmarkStyle,
          colourId: landlet.wordmarkColors,
          save: async ({ styleId, colourId }) => {
            const updated = await setLandletWordmark(landlet.landletId, { wordmarkStyle: styleId, wordmarkColors: colourId });
            landlet.wordmarkStyle = updated.wordmarkStyle;
            landlet.wordmarkColors = updated.wordmarkColors;
          },
        });
        refreshAccountMenuPlace();
      });
      actions.appendChild(wordmarkBtn);
    }
    row.appendChild(actions);
    myLandsListEl.appendChild(row);
  }
}

myLandsBtn.addEventListener('click', () => {
  myLandsModalEl.classList.add('visible');
  openModalA11y(myLandsModalEl, closeMyLandsModal);
  renderMyLands();
});
function closeMyLandsModal() {
  myLandsModalEl.classList.remove('visible');
  closeModalA11y(myLandsModalEl);
}
myLandsCloseBtn.addEventListener('click', closeMyLandsModal);

// "My purchases" (#3197): the signed-in account's own receipts, newest first.
// Same load-token guard as the Notices panel so a response that lands after
// the panel was closed (or reopened) never paints into it.
const myPurchasesBtn = document.getElementById('my-purchases-btn');
const myPurchasesModalEl = document.getElementById('my-purchases-modal');
const myPurchasesCloseBtn = document.getElementById('my-purchases-close-btn');
const myPurchasesListEl = document.getElementById('my-purchases-list');
const myPurchasesEmptyEl = document.getElementById('my-purchases-empty');
const myPurchasesLoadMoreBtn = document.getElementById('my-purchases-load-more-btn');
let myPurchasesLoadToken = 0;
let myPurchasesNextCursor = null;

// A row updates itself from the API's own response (onChanged); anything the
// local copy can't be trusted for -- a delete, a 409 -- reloads the list.
// #4617: the lines of one basket payment sit under one heading, as one order; a later page that carries more lines of the
// same basket adds them to the same group.
const myPurchaseBasketGroups = new Map();
function basketGroupFor(purchase) {
  let group = myPurchaseBasketGroups.get(purchase.basketOrderId);
  if (!group) {
    const el = document.createElement('div');
    el.className = 'my-purchase-basket';
    const head = document.createElement('div');
    head.className = 'my-purchase-basket-head';
    el.appendChild(head);
    myPurchasesListEl.appendChild(el);
    group = { el, head, purchases: [] };
    myPurchaseBasketGroups.set(purchase.basketOrderId, group);
  }
  return group;
}
function appendMyPurchaseRow(purchase) {
  const row = createPurchaseRow(purchase, {
    onChanged: () => {},
    onReload: () => renderMyPurchases(),
    dispute: disputePurchase, // #3199
  });
  if (!purchase.basketOrderId) {
    myPurchasesListEl.appendChild(row);
    return;
  }
  const group = basketGroupFor(purchase);
  group.purchases.push(purchase);
  group.el.appendChild(row);
  group.head.textContent = basketHeadText(group.purchases);
}

function showMyPurchasesMessage(text) {
  myPurchasesEmptyEl.textContent = text;
  myPurchasesEmptyEl.hidden = false;
}

async function renderMyPurchases() {
  const myLoadToken = ++myPurchasesLoadToken;
  myPurchasesListEl.innerHTML = '';
  myPurchaseBasketGroups.clear();
  myPurchasesLoadMoreBtn.hidden = true;
  myPurchasesEmptyEl.hidden = true;
  myPurchasesNextCursor = null;
  let page;
  try {
    page = await fetchMyPurchases();
  } catch (err) {
    if (myLoadToken !== myPurchasesLoadToken) return;
    showMyPurchasesMessage(err.message || 'Couldn\'t load your purchases.');
    return;
  }
  if (myLoadToken !== myPurchasesLoadToken) return;
  // #5140: bank payments still on their way come first; an account with one has something to read, so it is not told it
  // has bought nothing.
  const waiting = page.bankPayments || [];
  // #5135: so does a tab still owed: what is on it is theirs already, and what they owe is said here.
  const tab = page.tab && Array.isArray(page.tab.lines) && page.tab.lines.length > 0 ? page.tab : null;
  if (page.purchases.length === 0 && waiting.length === 0 && !tab) showMyPurchasesMessage(EMPTY_COPY.purchases);
  if (tab) myPurchasesListEl.appendChild(createTabOwedRow(tab));
  for (const payment of waiting) myPurchasesListEl.appendChild(createBankPaymentRow(payment));
  for (const purchase of page.purchases) appendMyPurchaseRow(purchase);
  myPurchasesNextCursor = page.nextCursor;
  myPurchasesLoadMoreBtn.hidden = !myPurchasesNextCursor;
}

myPurchasesLoadMoreBtn.addEventListener('click', async () => {
  const myLoadToken = myPurchasesLoadToken;
  myPurchasesLoadMoreBtn.disabled = true;
  showInlineActionStatus(myPurchasesLoadMoreBtn.parentElement, '');
  try {
    const page = await fetchMyPurchases({ cursor: myPurchasesNextCursor });
    if (myLoadToken !== myPurchasesLoadToken) return;
    for (const purchase of page.purchases) appendMyPurchaseRow(purchase);
    myPurchasesNextCursor = page.nextCursor;
    myPurchasesLoadMoreBtn.hidden = !myPurchasesNextCursor;
  } catch (err) {
    console.warn('Could not load more purchases:', err);
    showInlineActionStatus(myPurchasesLoadMoreBtn.parentElement, err.message || 'Couldn\'t load more purchases. Try again.'); // #4562
  } finally {
    myPurchasesLoadMoreBtn.disabled = false;
  }
});

function closeMyPurchasesModal() {
  myPurchasesLoadToken += 1; // discard any response still in flight
  myPurchasesModalEl.classList.remove('visible');
  closeModalA11y(myPurchasesModalEl);
}
myPurchasesBtn.addEventListener('click', () => {
  myPurchasesModalEl.classList.add('visible');
  openModalA11y(myPurchasesModalEl, closeMyPurchasesModal);
  renderMyPurchases();
});
myPurchasesCloseBtn.addEventListener('click', closeMyPurchasesModal);

function closeFriendsModal() {
  friendsModalEl.classList.remove('visible');
  refreshFriendsBadge();
  // #1661: openDmModal is only reached from inside this panel, so this is
  // also a natural point to re-sync the DM badge for anyone who read a
  // thread and is now backing out to the top-level menu.
  refreshDmBadge();
  closeModalA11y(friendsModalEl);
}
friendsBtn.addEventListener('click', () => {
  friendsModalEl.classList.add('visible');
  openModalA11y(friendsModalEl, closeFriendsModal);
  friendsStatusEl.textContent = '';
  friendsStatusEl.classList.remove('error');
  renderFriends();
});
friendsCloseBtn.addEventListener('click', closeFriendsModal);
friendsRetryBtn.addEventListener('click', () => {
  friendsStatusEl.textContent = '';
  friendsStatusEl.classList.remove('error');
  renderFriends();
});
friendsAddBtn.addEventListener('click', async () => {
  // #3359: the shared in-app name modal instead of window.prompt() (a browser
  // that suppresses native dialogs made Add friend do nothing). The title keeps
  // the old prompt's one piece of guidance: the name has to match exactly. #4931: it sits on the field, not in a title
  // that wraps under the close button, and the button says what it does (it sends a request).
  const named = await promptBundleName({ title: 'Add a friend', fieldLabel: 'Their name, exactly', saveLabel: 'Send request' });
  if (!named) return;
  const label = named.name;
  friendsStatusEl.textContent = '';
  friendsStatusEl.classList.remove('error');
  friendsAddBtn.disabled = true;
  try {
    const trimmed = label.trim();
    const matches = await fetchBuilders({ label: trimmed });
    if (matches.length === 0) {
      friendsStatusEl.textContent = `No one named "${trimmed}" found.`;
      friendsStatusEl.classList.add('error');
      return;
    }
    // Builder labels have no uniqueness constraint (migrations/0054's own
    // comment: "a unique label was never even guaranteed") — docs/API.md's
    // "unmatched or ambiguous label surfaces as a status message rather
    // than a dead end" promise covers this case explicitly, so more than
    // one match must never silently resolve to whichever one happened to
    // sort first.
    if (matches.length > 1) {
      friendsStatusEl.textContent = `More than one person is named "${trimmed}" — ask them to rename to something unique before sending a request.`;
      friendsStatusEl.classList.add('error');
      return;
    }
    const match = matches[0];
    await sendFriendRequest(match.builderId);
    friendsStatusEl.textContent = `Friend request sent to ${match.label}.`;
    await renderFriends();
  } catch (err) {
    friendsStatusEl.textContent = err.message || 'Couldn\'t send friend request.';
    friendsStatusEl.classList.add('error');
  } finally {
    friendsAddBtn.disabled = false;
  }
});
