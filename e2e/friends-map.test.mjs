// #1205 (owner idea, via Control Room, same conversation that resolved
// #1195): a single map plotting every accepted friend at once (#5957: where their avatar is, not their lándlet),
// on top of the existing per-friend inline location text. Two independent
// browser pages stand in for two different builders, the same pattern
// e2e/friends.test.mjs already uses for a friend request.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, waitForText, finish, addFriendByName } from './helpers.mjs';

const ALICE = 'Friends map Alice';
const BOB = 'Friends map Bob';

const aliceSession = await launchPage({ promptAnswer: ALICE });
const bobSession = await launchPage({ promptAnswer: BOB });

const alicePage = aliceSession.page;
const bobPage = bobSession.page;

await chooseIdentity(alicePage, { mode: 'build', label: ALICE, isNew: true });
await claimLandlet(alicePage);
await chooseIdentity(bobPage, { mode: 'build', label: BOB, isNew: true });
await claimLandlet(bobPage);

async function fetchJson(page, path, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [path, options]);
}

const bobBuilder = (await fetchJson(bobPage, '/api/builders/me')).body.builder;

// Alice sends Bob a request and he accepts — same flow as
// e2e/friends.test.mjs's own first scenario, trimmed to just what this
// file needs (getting to "accepted" on both sides).
await openAccountMenu(alicePage);
await alicePage.click('#friends-btn');
await alicePage.waitForSelector('#friends-modal.visible', { timeout: 5000 });
await addFriendByName(alicePage, BOB);
await waitForText(alicePage, '#friends-status', BOB);
// #2637 (sub-issue of #2635): waitForFunction's signature is (pageFunction,
// arg, options) -- a bare (fn, { timeout }) call puts the options object in
// the `arg` slot instead, so `options` stayed undefined and the real applied
// timeout was always Playwright's actual default (30000ms), never the
// smaller number written here. The explicit `null` arg reaches the options
// slot, and the timeout itself is widened to 30000ms for real headroom under
// CI load (this is a two-concurrent-page Alice/Bob test, same reasoning
// #2636's own sibling leaf used for single-page admin panels).
await alicePage.waitForFunction(() => document.querySelectorAll('#friends-outgoing-list .friend-row').length === 1, null, { timeout: 30000 });
await alicePage.click('#friends-close-btn');

await openAccountMenu(bobPage);
await bobPage.click('#friends-btn');
await bobPage.waitForFunction(() => document.querySelectorAll('#friends-incoming-list .friend-row').length > 0, null, { timeout: 30000 });
await bobPage.locator('#friends-incoming-list .friend-row').filter({ hasText: ALICE }).locator('button', { hasText: 'Accept' }).click();
await bobPage.waitForFunction(() => document.querySelectorAll('#friends-accepted-list .friend-row').length > 0, null, { timeout: 30000 });
await bobPage.click('#friends-close-btn');

// Alice reopens Friends (no live polling while already open, same as
// friends.test.mjs's own comment) and now sees Bob as an accepted friend.
await openAccountMenu(alicePage);
await alicePage.click('#friends-btn');
await alicePage.waitForFunction(() => document.querySelectorAll('#friends-accepted-list .friend-row').length > 0, null, { timeout: 30000 });

// #5957: the map plots where a friend's AVATAR is, from the presence row Bob's client would be writing in Shop mode (fresh for ten seconds),
// so Bob reports a place right before Alice opens the map; their lándlets are not on it.
const bobReport = await fetchJson(bobPage, '/api/presence', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 30, y: 40, z: 0, heading: 0, landletId: null }),
});
console.log('Bob reported a place so he is in the world (status should be 200):', bobReport.status);

// The map button opens a separate modal in place of the list one (see
// index.html's own comment on why it's a swap, not a stacked modal).
await alicePage.click('#friends-map-btn');
await alicePage.waitForSelector('#friends-map-modal.visible', { timeout: 5000 });
const friendsModalHiddenWhileMapOpen = !(await alicePage.locator('#friends-modal.visible').count());
console.log('friends list modal hidden while the map is open (should be true):', friendsModalHiddenWhileMapOpen);

await alicePage.waitForFunction(() => Array.isArray(window.__friendsMapPoints) && window.__friendsMapPoints.length > 0, null, { timeout: 30000 });
const points = await alicePage.evaluate(() => window.__friendsMapPoints);
console.log('points plotted on Alice\'s friends map (should include Bob, exactly once):', points);
const emptyMessageHidden = await alicePage.locator('#friends-map-empty').isHidden();
console.log('"no friends located" message hidden once a point exists (should be true):', emptyMessageHidden);

const bobPoints = points.filter((p) => p.builderId === bobBuilder.builderId);
// #4794: the person's own mark is on the map, and a screen reader hears each friend with how far they are (the dot itself is a
// picture): "Friends map. <name>: 12 m, ahead".
const me = await alicePage.evaluate(() => window.__friendsMapMe);
console.log('Alice\'s own mark is on the map (should be numbers):', me);
const mapLabel = await alicePage.getAttribute('#friends-map-canvas', 'aria-label');
console.log('the map is described in words with a distance (should name Bob and read "<n> m" or "Here"):', mapLabel);

await alicePage.click('#friends-map-close-btn');
await alicePage.waitForSelector('#friends-modal.visible', { timeout: 5000 });
const mapHiddenAfterClose = !(await alicePage.locator('#friends-map-modal.visible').count());
console.log('map modal hidden, friends list reshown after closing the map (should be true):', mapHiddenAfterClose);

// #1252: removing the one located friend takes Alice from "has located
// friends" back to zero -- reopening the map after that must clear the
// previous render (stale dots/points), not leave it showing underneath
// the now-shown "no friends located" message.
const { friendships: aliceFriendships } = (await fetchJson(alicePage, '/api/friendships')).body;
const friendshipWithBob = aliceFriendships.find((f) => f.otherBuilderId === bobBuilder.builderId);
const removed = await fetchJson(alicePage, `/api/friendships/${friendshipWithBob.friendshipId}`, { method: 'DELETE' });
console.log('removed the Alice/Bob friendship (status should be 200/204):', removed.status);

await alicePage.click('#friends-close-btn');
await openAccountMenu(alicePage);
await alicePage.click('#friends-btn');
await alicePage.waitForSelector('#friends-modal.visible', { timeout: 5000 });
await alicePage.click('#friends-map-btn');
await alicePage.waitForSelector('#friends-map-modal.visible', { timeout: 5000 });
await alicePage.waitForFunction(() => Array.isArray(window.__friendsMapPoints) && window.__friendsMapPoints.length === 0, null, { timeout: 30000 });
const pointsAfterRemoval = await alicePage.evaluate(() => window.__friendsMapPoints);
console.log('points after going back to zero located friends (should be empty):', pointsAfterRemoval);
const emptyMessageShownAfterRemoval = await alicePage.locator('#friends-map-empty').isVisible();
console.log('"no friends located" message shown again (should be true):', emptyMessageShownAfterRemoval);

// Directly confirms the canvas pixel at Bob's old plotted position is
// actually cleared (transparent), not just that the diagnostic array
// happens to be empty -- the bug was specifically that clearRect never
// ran on this path.
const bobOldPixelCleared = await alicePage.evaluate(({ x, y }) => {
  const canvas = document.getElementById('friends-map-canvas');
  const ctx = canvas.getContext('2d');
  const [, , , alpha] = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
  return alpha === 0;
}, { x: bobPoints[0].x, y: bobPoints[0].y });
console.log('Bob\'s old plotted pixel is actually cleared (should be true):', bobOldPixelCleared);

// Assembled here, after every interaction has happened, rather than at
// launch time -- #2735: a spread copy taken right after launchPage() would
// freeze on the still-empty source arrays and never see a real error.
const errors = [...aliceSession.errors, ...bobSession.errors];
const pass =
  bobReport.status === 200 &&
  friendsModalHiddenWhileMapOpen &&
  points.length === 1 &&
  bobPoints.length === 1 &&
  bobPoints[0].label === BOB &&
  typeof bobPoints[0].x === 'number' && typeof bobPoints[0].y === 'number' &&
  emptyMessageHidden &&
  me && typeof me.x === 'number' && typeof me.y === 'number' &&
  typeof mapLabel === 'string' && mapLabel.includes(BOB) && /(\d+(\.\d)? (m|km)|Here)/.test(mapLabel) &&
  mapHiddenAfterClose &&
  (removed.status === 200 || removed.status === 204) &&
  pointsAfterRemoval.length === 0 &&
  (await alicePage.evaluate(() => window.__friendsMapMe)) === null &&
  emptyMessageShownAfterRemoval &&
  bobOldPixelCleared &&
  errors.length === 0;
await bobSession.browser.close();
await finish(aliceSession.browser, { pass, label: 'Friends map: plots every accepted friend who is in the world at once (#1205, #5957), clears stale render on going back to zero (#1252)', errors });
