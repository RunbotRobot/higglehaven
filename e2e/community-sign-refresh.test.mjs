// #6047: someone standing at a sign sees a note another person writes there, without the lándlet loading again. The page reads the notes
// of the sign it is close to every ten seconds (src/shop/signRefresh.js); here a note is written server-side while the shopper stands at
// an empty sign, and the sign must show it within a few intervals.
//
// Setup (teleport next to a real community sign, force the real per-frame proximity logic) follows
// community-sign-stale-post-recovery.test.mjs.
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const LABEL = 'Sign Refresh Tester';
const NOTE_TEXT = 'A note that arrives while someone stands here.';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

async function fetchJson(p, options) {
  return page.evaluate(async ([pp, opts]) => {
    const res = await fetch(pp, opts);
    let body = null;
    try { body = await res.json(); } catch { /* DELETE may return an empty body */ }
    return { status: res.status, body };
  }, [p, options]);
}

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(210, 400);
await page.waitForTimeout(800);
await page.locator('#toggle-community-sign').click();
await page.waitForTimeout(500);

const { landlets } = (await fetchJson('/api/landlets?limit=100')).body;
const myLandlet = landlets.find((l) => l.ownerBuilderId);
const { instances } = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body;
const signInstance = instances.find((i) => i.templateId === 'placeholder-tree');
const signWorldX = myLandlet.center.x + signInstance.x;
const signWorldY = myLandlet.center.y + signInstance.y;
const postsUrl = `/api/instances/${signInstance.instanceId}/posts`;

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 10000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

const moveJoystickBox = await shopStickBox(page);
const moveCenterX = moveJoystickBox.x + moveJoystickBox.width / 2;
const moveCenterY = moveJoystickBox.y + moveJoystickBox.height / 2;
await page.mouse.move(moveCenterX, moveCenterY);
await page.mouse.down();
await page.mouse.move(moveCenterX + 25, moveCenterY, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

await page.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y);
  window.__testForceShopProximityCheck();
}, [myLandlet.center.x, myLandlet.center.y]);
await page.waitForTimeout(500);
await page.evaluate(([x, y, z]) => {
  window.__testTeleportShopAvatar(x, y, z);
  window.__testForceShopProximityCheck();
}, [signWorldX, signWorldY, 0]);
await page.waitForSelector('#shop-sign-hint.visible', { timeout: 5000 });
await page.evaluate(() => document.body.classList.remove('shop-flying'));
// #6047: a sign's notes are now read again every few seconds while someone stands at it; this test is about the stale snapshot a
// person holds when that has not happened yet, so the page is told not to.


const lines = () => page.evaluate(() => window.__lastSignSpriteDebug?.lines ?? 0);
const before = await lines();
// The note is written after the sign loaded (empty), the way another person's note arrives.
await fetchJson(postsUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: NOTE_TEXT }),
});
// No reload, no walk away and back: the sign is read again by itself within a few intervals (10 s each).
let shown = false;
for (let i = 0; i < 30 && !shown; i += 1) {
  await page.waitForTimeout(1000);
  shown = (await lines()) > 0;
}
console.log('lines on the sign before / after another note arrived:', before, '/', await lines());
await finish(browser, { pass: before === 0 && shown && errors.length === 0, label: '#6047: a note written at a sign appears for someone standing there without the lándlet loading again', errors });
