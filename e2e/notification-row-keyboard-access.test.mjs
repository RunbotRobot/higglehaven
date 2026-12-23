// #2329: appendNotificationRow (src/main.js) rendered each unread
// notification as a plain click-only <div> with no role, tabindex, or
// keydown handler -- the only such element in this file reachable by mouse
// but not by keyboard, unlike every other interactive control (including
// the adjacent "Mark all read" button), which are real <button>s. Fixed by
// adding role="button"/tabindex="0" plus an Enter/Space keydown handler
// that calls the same mark-read logic the click listener already uses.
//
// Two independent browser pages stand in for two different builders (same
// pattern e2e/notification-row-mark-read-listener.test.mjs already uses),
// since a real notification needs a real second party to trigger it.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, waitForText, finish, addFriendByName } from './helpers.mjs';

const ALICE = 'Notification Keyboard Suite Alice';
const BOB = 'Notification Keyboard Suite Bob';

const aliceSession = await launchPage({ promptAnswer: ALICE });
const bobSession = await launchPage({ promptAnswer: BOB });

const alicePage = aliceSession.page;
const bobPage = bobSession.page;

await chooseIdentity(alicePage, { mode: 'build', label: ALICE, isNew: true });
await claimLandlet(alicePage);
await chooseIdentity(bobPage, { mode: 'build', label: BOB, isNew: true });
await claimLandlet(bobPage);

// Alice sends Bob a friend request -- fires a real notification for Bob
// (same flow as e2e/friends.test.mjs / notification-row-mark-read-listener).
await openAccountMenu(alicePage);
await alicePage.click('#friends-btn');
await alicePage.waitForSelector('#friends-modal.visible', { timeout: 5000 });
await addFriendByName(alicePage, BOB);
await waitForText(alicePage, '#friends-status', BOB);
await alicePage.click('#friends-close-btn');

await openAccountMenu(bobPage);
await bobPage.click('#notifications-btn');
await bobPage.waitForSelector('#notifications-modal.visible', { timeout: 5000 });
// #2637 (sub-issue of #2635): waitForFunction's signature is (pageFunction,
// arg, options) -- a bare (fn, { timeout }) call puts the options object in
// the `arg` slot instead, so `options` stayed undefined and the real applied
// timeout was always Playwright's actual default (30000ms), never the
// smaller number written here. The explicit `null` arg reaches the options
// slot, and the timeout itself is widened to 60000ms for real headroom under
// CI load, same margin #2636's own sibling leaf used for its own 10000ms cases.
await bobPage.waitForFunction(
  () => document.querySelectorAll('#notifications-list .notification-row.unread').length > 0,
  null,
  { timeout: 60000 },
);

const notificationRow = () => bobPage.locator('#notifications-list .notification-row').filter({ hasText: ALICE });

const roleBeforeAttrs = await notificationRow().evaluate((el) => ({
  role: el.getAttribute('role'),
  tabindex: el.getAttribute('tabindex'),
  ariaLabel: el.getAttribute('aria-label'),
}));
console.log('unread row exposes role="button"/tabindex="0"/an aria-label before any interaction:', roleBeforeAttrs);

// #5595: unread is told from read by a solid edge bar and heavier text, not by a tint the see-through leaf changes under it.
const markOf = () => notificationRow().evaluate((el) => {
  const cs = getComputedStyle(el);
  return { boxShadow: cs.boxShadow, fontWeight: Number(cs.fontWeight) };
});
const unreadMark = await markOf();
console.log('unread row mark (an opaque edge bar and heavy text):', unreadMark);

// Focus the row directly (real Tab-order traversal through the whole
// notifications panel is brittle across unrelated DOM changes -- the same
// reasoning other keyboard-access tests in this suite use) and activate it
// with Enter, exactly as a keyboard-only user would once focused.
await notificationRow().focus();
const isFocused = await notificationRow().evaluate((el) => el === document.activeElement);
console.log('row is focusable via its tabindex (should be true):', isFocused);

await bobPage.keyboard.press('Enter');
await bobPage.waitForFunction(
  (name) => {
    const row = [...document.querySelectorAll('#notifications-list .notification-row')].find((r) => r.textContent.includes(name));
    return !!row && !row.classList.contains('unread');
  },
  ALICE,
  { timeout: 5000 },
);
console.log('row marked read via keyboard Enter alone, no click (should be true by now -- waited above)');

const readMark = await markOf();
console.log('read row mark (plain):', readMark);
const solidBar = (shadow) => /^rgb\(\d+, \d+, \d+\) 5px 0px 0px 0px inset$/.test(shadow); // no alpha: nothing of the world behind the leaf shows through it
const markPass = solidBar(unreadMark.boxShadow) && unreadMark.fontWeight >= 600 && readMark.boxShadow === 'none' && readMark.fontWeight < 600;

const roleAfterAttrs = await notificationRow().evaluate((el) => ({
  role: el.getAttribute('role'),
  tabindex: el.getAttribute('tabindex'),
}));
console.log('role/tabindex removed once read, matching the click path\'s own listener cleanup:', roleAfterAttrs);

// Assembled here, after every interaction has happened, rather than at
// launch time -- #2735: a spread copy taken right after launchPage() would
// freeze on the still-empty source arrays and never see a real error.
const errors = [...aliceSession.errors, ...bobSession.errors];
const unexpectedErrors = errors;
const pass = roleBeforeAttrs.role === 'button' &&
  roleBeforeAttrs.tabindex === '0' &&
  !!roleBeforeAttrs.ariaLabel &&
  isFocused === true &&
  roleAfterAttrs.role === null &&
  roleAfterAttrs.tabindex === null &&
  markPass &&
  unexpectedErrors.length === 0;
await bobSession.browser.close();
await finish(aliceSession.browser, {
  pass,
  label: '#2329: an unread notification row is keyboard-focusable and Enter marks it read, not mouse-only',
  errors,
});
