// #1176 (sub-issue of #1174, spawn flow): the "Go to last location" button
// shown during #1175's spawn orbit, offering to fly the shopper straight to
// their own last-reported avatar_presence position instead of waiting out
// the hands-off rotation. Three behaviors, each needing a real browser
// (DOM classList/opacity, the actual click, and the frontend's own
// report/poll loop actually writing the position back out):
//   1. no button at all on a genuinely fresh account (no row to offer)
//   2. the button fades out 5s after the shopper navigates on their own
//      instead of clicking it
//   3. clicking it fades the avatar out, teleports it above the seeded
//      last location, fades back in, and auto-lands there — confirmed by
//      reading the position back from the server once the client's own
//      report loop has had a chance to send it, not by guessing from the
//      client alone.
import { launchPage, chooseIdentity, finish, shopStickBox } from './helpers.mjs';

const LABEL = 'Last Location Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 10000 });
// #688/#1175: see e2e/flight.test.mjs's own identical comment — the spawn
// state (including whether a last location exists to show this button for)
// isn't settled until enterShopMode's post-fetch tail finishes.
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

const lastLocationVisible = () => page.locator('#shop-last-location-btn.visible').count().then((n) => n > 0);

// 1. A genuinely fresh account has no avatar_presence row yet — no button.
const noButtonOnFreshAccount = !(await lastLocationVisible());

// The page reports its own place too (a heartbeat every few seconds while it flies), and a report that lands after the seed
// and before the reload replaces the seed: the walk then flies to wherever the orbit happened to be and fails on the position
// alone (seen in CI on #5967, twice in one job; forced locally by waiting one heartbeat between the seed and the reload). So the
// page's own reports are stopped first, anything already on its way is given a moment to land, and only then is the seed
// written. The reload that follows every seed brings a fresh page with its reports whole.
async function seedPresence(x, y, heading) {
  await page.evaluate(() => {
    if (window.__realFetchForSeed) return;
    const real = window.fetch.bind(window);
    window.__realFetchForSeed = real;
    window.fetch = (input, init) => (String(input?.url ?? input).endsWith('/api/presence') && init?.method === 'POST'
      ? new Promise(() => {})
      : real(input, init));
  });
  await page.waitForTimeout(500);
  return page.evaluate(async ([px, py, pheading]) => {
    const res = await window.__realFetchForSeed('/api/presence', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x: px, y: py, z: 0, heading: pheading }),
    });
    return res.status;
  }, [x, y, heading]);
}

async function reenterShop() {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.waitForSelector('body.shop-ready', { timeout: 10000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
}

// --- Phase 2: auto-hide 5s after navigating on its own ---
const seedStatusA = await seedPresence(12, -7, 0.3);
await reenterShop();
const visibleAfterSeedA = await lastLocationVisible();

// Simulate real navigation input via the on-screen move joystick (the
// same pointerdown/pointermove/pointerup gesture bindShopJoystick itself
// listens for) — a brief deflection and release is enough:
// stopShopSpawnRotationForNavigation fires once on the first nonzero
// reading, regardless of how long the deflection is held afterward.
const moveJoystickBox = await shopStickBox(page);
const moveCenterX = moveJoystickBox.x + moveJoystickBox.width / 2;
const moveCenterY = moveJoystickBox.y + moveJoystickBox.height / 2;
await page.mouse.move(moveCenterX, moveCenterY);
await page.mouse.down();
await page.mouse.move(moveCenterX + 25, moveCenterY, { steps: 5 });
await page.waitForTimeout(200);
await page.mouse.up();

await page.waitForTimeout(1000);
const stillVisibleUnder5s = await lastLocationVisible();
// #1436: a flat sleep "well past" SHOP_LAST_LOCATION_BUTTON_HIDE_DELAY_S
// (5s) left only ~500ms of margin on top of the 1s wait just above, which
// a loaded CI runner can eat into (the fade-out is the button's own
// setTimeout, delayed by however busy the page's JS thread is, not just
// wall-clock time). Polling up to a much longer ceiling instead still
// fails if it's never hidden, but no longer races a tight fixed delay.
await page.waitForFunction(
  () => !document.querySelector('#shop-last-location-btn')?.classList.contains('visible'),
  null,
  { timeout: 15000, polling: 150 },
).catch(() => {});
const hiddenAfter5s = !(await lastLocationVisible());

// --- Phase 3: clicking it fades, teleports, lands at the seeded spot ---
// #2080: landing now clamps to the world boundary (shopAvatarMaxRadiusM) --
// correctly, since this same fade/teleport/land sequence hands off to the
// ordinary 'landing' flight state (see updateGoToLastLocation's own
// comment), the exact code path that clamp lives in. A fresh account's
// only landlet is the single starter-landlet (1000 m², migrations/
// 0001_initial.sql), giving a real avatarMaxRadiusM of roughly 13.7m here --
// (31, -18) (radius ~35.8) sat outside that boundary all along and only
// ever "worked" because landing didn't enforce the boundary yet (the exact
// gap #2080 closed). A safely in-bounds target keeps this test's actual
// subject -- landing exactly at the seeded last-reported position --
// meaningful instead of exercising the boundary clamp by accident.
const targetX = 8;
const targetY = -5;
const seedStatusB = await seedPresence(targetX, targetY, 1.1);
await reenterShop();
const visibleAfterSeedB = await lastLocationVisible();

// #3570: the account menu opens over this button; the button steps aside
// while the menu is open (so two surfaces never overlap) and returns after.
await page.click('#account-menu-toggle');
await page.waitForFunction(
  () => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) < 0.05,
  null,
  { timeout: 5000 },
).catch(() => {}); // the fade takes 0.4s; read the settled value below
const buttonStyleWithMenuOpen = await page.evaluate(() => {
  const style = getComputedStyle(document.getElementById('shop-last-location-btn'));
  return { opacity: Number(style.opacity), pointerEvents: style.pointerEvents };
});
await page.click('#account-menu-toggle');
await page.waitForFunction(
  () => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) > 0.99,
  null,
  { timeout: 5000 },
).catch(() => {});
const buttonBackAfterMenuClosed = await lastLocationVisible()
  && Number(await page.evaluate(() => getComputedStyle(document.getElementById('shop-last-location-btn')).opacity)) > 0.99;

// #3762: a leaf (here Help) opens after the menu has folded; the button steps aside for it too
// rather than showing through its top edge, and comes back when the leaf closes.
await page.click('#account-menu-toggle');
await page.click('#bud-petal-row-help');
await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
await page.waitForFunction(
  () => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) < 0.05,
  null,
  { timeout: 5000 },
).catch(() => {});
const buttonHiddenWhileLeafOpen = Number(await page.evaluate(() => getComputedStyle(document.getElementById('shop-last-location-btn')).opacity)) < 0.05;
await page.click('#bud-leaf-help .bud-leaf-close');
await page.waitForFunction(
  () => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) > 0.99,
  null,
  { timeout: 5000 },
).catch(() => {});
const buttonBackAfterLeafClosed = Number(await page.evaluate(() => getComputedStyle(document.getElementById('shop-last-location-btn')).opacity)) > 0.99;

// #5566: an open product card (any .world-card not hidden) has the pill step aside, and it returns on close.
const opacityOf = () => page.evaluate(() => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity));
await page.evaluate(() => { document.getElementById('product-card').hidden = false; });
await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) < 0.05, null, { timeout: 5000 }).catch(() => {});
const buttonHiddenWhileCardOpen = (await opacityOf()) < 0.05;
await page.evaluate(() => { document.getElementById('product-card').hidden = true; });
await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('shop-last-location-btn')).opacity) > 0.99, null, { timeout: 5000 }).catch(() => {});
const buttonBackAfterCardClosed = (await opacityOf()) > 0.99;
console.log('button steps aside while a product card is open, returns on close (should be true, true):', buttonHiddenWhileCardOpen, buttonBackAfterCardClosed);

// #4193: a line in the status pill (here the flight-limit sentence) and this button never overlap.
const statusAndButtonClear = await page.evaluate(async () => {
  const status = document.getElementById('shop-status');
  status.textContent = 'You are at the top of the sky.';
  status.classList.add('visible');
  await new Promise((r) => setTimeout(r, 700)); // the button's top eases over --motion-fade
  const a = status.getBoundingClientRect();
  const b = document.getElementById('shop-last-location-btn').getBoundingClientRect();
  const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  status.classList.remove('visible');
  status.textContent = '';
  return !overlap;
});
console.log('status pill and Go to last location do not overlap (should be true):', statusAndButtonClear);

await page.click('#shop-last-location-btn');
const hiddenImmediatelyAfterClick = !(await lastLocationVisible());

// SHOP_LAST_LOCATION_AVATAR_FADE_S (0.6s) fade-out + 0.6s fade-in +
// SHOP_FLIGHT_LANDING_DURATION_S (2s) landing = 3.2s, plus a generous
// buffer. #1436: tried polling for `!shop-flying` here instead of a flat
// sleep, but that class is removed earlier than the avatar's position
// actually finishes settling (confirmed locally: polling exited early
// and the subsequent presence read then caught the avatar still
// mid-sequence, at flight altitude, nowhere near the target — a
// consistent, reproducible failure, not a rare one) — so unlike the
// button-visibility wait above, this one keeps the original flat-sleep
// shape and is just widened for load margin instead.
await page.waitForTimeout(6000);
const groundedAfterSequence = await page.evaluate(() => !document.body.classList.contains('shop-flying'));
// #1495: setShopAvatarOpacity (used by the fade-out/fade-in above) used to
// leave every material's `transparent` flag stuck true forever once the
// sequence finished, even back at full opacity -- see that function's own
// comment for why that's a real (if subtle) rendering bug, not cosmetic.
const transparentStuckAfterSequence = await page.evaluate(() => window.__testShopAvatarHasTransparentMaterial());

// SHOP_PRESENCE_REPORT_INTERVAL_MS (1500ms) — give the client's own report
// loop a cycle to actually write the post-teleport position back out, the
// same "read the real server state back, don't trust the client alone"
// approach e2e/multiplayer-presence.test.mjs uses. #1436: widened from
// 2000ms for load margin, same reasoning as the wait just above (kept as
// a flat sleep rather than polling-to-convergence, which risks reading a
// transient non-final position if the predicate happens to match before
// the avatar has actually finished settling).
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1;
await page.waitForTimeout(3500);
const finalPresence = await page.evaluate(async () => {
  const res = await fetch('/api/presence/me');
  return (await res.json()).presence;
});
console.log(`presence after the Go to last location sequence (should be near x:${targetX} y:${targetY}):`, finalPresence);

console.log('no button on a genuinely fresh account (should be true):', noButtonOnFreshAccount);
console.log('seed presence A status (should be 200):', seedStatusA);
console.log('button visible after seeding + reentering (phase 2, should be true):', visibleAfterSeedA);
console.log('button still visible under 5s after navigating (should be true):', stillVisibleUnder5s);
console.log('button hidden 5s+ after navigating, via fade (should be true):', hiddenAfter5s);
console.log('seed presence B status (should be 200):', seedStatusB);
console.log('button visible after seeding + reentering (phase 3, should be true):', visibleAfterSeedB);
console.log('button steps aside while the account menu is open (should be opacity 0, pointer-events none):', buttonStyleWithMenuOpen);
console.log('button returns once the account menu closes (should be true):', buttonBackAfterMenuClosed);
console.log('button steps aside while a leaf is open, and returns when it closes (should be true, true):', buttonHiddenWhileLeafOpen, buttonBackAfterLeafClosed);
console.log('button hidden immediately on click, no countdown (should be true):', hiddenImmediatelyAfterClick);
console.log('grounded again once the fade/teleport/fade/land sequence finishes (should be true):', groundedAfterSequence);
console.log('a material is still stuck transparent after the sequence completes (should be false, i.e. NOT stuck):', transparentStuckAfterSequence);

const pass =
  statusAndButtonClear &&
  noButtonOnFreshAccount &&
  seedStatusA === 200 &&
  visibleAfterSeedA &&
  stillVisibleUnder5s &&
  hiddenAfter5s &&
  seedStatusB === 200 &&
  visibleAfterSeedB &&
  buttonStyleWithMenuOpen.opacity < 0.05 && buttonStyleWithMenuOpen.pointerEvents === 'none' &&
  buttonBackAfterMenuClosed &&
  buttonHiddenWhileLeafOpen &&
  buttonBackAfterLeafClosed &&
  buttonHiddenWhileCardOpen &&
  buttonBackAfterCardClosed &&
  hiddenImmediatelyAfterClick &&
  groundedAfterSequence &&
  !transparentStuckAfterSequence &&
  !!finalPresence && near(finalPresence.x, targetX) && near(finalPresence.y, targetY) &&
  errors.length === 0;

await finish(browser, { pass, label: 'Go to last location (#1176)', errors });
