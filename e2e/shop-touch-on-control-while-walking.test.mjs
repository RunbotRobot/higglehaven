// #5260: a touch that starts on a control belongs to the control. With one thumb held on the world
// (walking), a second finger tapping the X of an open leaf closes it, and the walking finger keeps walking.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Touch On Control';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });
await page.waitForSelector('body.shop-ready', { timeout: 20000 });
const cdp = await page.context().newCDPSession(page);
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
const wait = (ms) => page.waitForTimeout(ms);
const pos = () => page.evaluate(() => window.__testShopAvatarPosition());
if (await page.evaluate(() => document.body.classList.contains('shop-flying'))) {
  await page.evaluate(() => window.__testToggleShopFlight());
  await wait(2600);
}
async function openHelp() {
  await openAccountMenu(page);
  await page.locator('#bud-petal-row-help:visible').first().click();
  await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
  await wait(700);
}
await openHelp();
const rect = await page.evaluate(() => {
  const r = document.querySelector('#bud-leaf-help').getBoundingClientRect();
  const c = document.querySelector('#bud-leaf-help .bud-leaf-close').getBoundingClientRect();
  return { leaf: [r.left, r.top, r.right, r.bottom], close: [c.left + c.width / 2, c.top + c.height / 2] };
});
console.log('rects', JSON.stringify(rect));
// Walking thumb on the left half, below the leaf if it leaves room, else wherever the world is free.
const held = { id: 1, x: 60, y: Math.min(820, rect.leaf[3] + 20) };
await touch('touchStart', [{ id: 1, x: held.x, y: held.y }]);
await touch('touchMove', [{ id: 1, x: held.x, y: held.y - 40 }]);
const heldNow = { id: 1, x: held.x, y: held.y - 40 };
await touch('touchMove', [heldNow]);
await wait(400);
const before = await pos();
const closeAt = { id: 2, x: rect.close[0], y: rect.close[1] };
await touch('touchStart', [heldNow, closeAt]);
await touch('touchEnd', [closeAt]);
await wait(600);
check(await page.evaluate(() => !document.querySelector('#bud-leaf-help')), 'the second finger closed the leaf');
const mid = await pos();
await wait(600);
const after = await pos();
check(Math.hypot(after.x - mid.x, after.y - mid.y) > 0.3, 'the walking finger keeps walking');
await touch('touchEnd', []);
await wait(300);

// While flying with no finger down, one finger taps the X.
await page.evaluate(() => window.__testToggleShopFlight());
await wait(1500);
check(await page.evaluate(() => document.body.classList.contains('shop-flying')), 'flying for the next case');
await openHelp();
const closeFly = await page.evaluate(() => { const c = document.querySelector('#bud-leaf-help .bud-leaf-close').getBoundingClientRect(); return { id: 1, x: c.left + c.width / 2, y: c.top + c.height / 2 }; });
await touch('touchStart', [closeFly]);
await touch('touchEnd', []);
await wait(600);
check(await page.evaluate(() => !document.querySelector('#bud-leaf-help')), 'flying, no other finger: the X closes the leaf');

// A look drag held on the right half; a second finger taps the X: it closes, and the camera is not turned by that tap.
await openHelp();
const heldLook = { id: 1, x: 300, y: 700 };
await touch('touchStart', [heldLook]);
await touch('touchMove', [{ id: 1, x: 300, y: 700 }]);
await wait(300);
const viewBefore = JSON.stringify(await page.evaluate(() => window.__testShopCameraView()));
const closeLook = await page.evaluate(() => { const c = document.querySelector('#bud-leaf-help .bud-leaf-close').getBoundingClientRect(); return { id: 2, x: c.left + c.width / 2, y: c.top + c.height / 2 }; });
await touch('touchStart', [heldLook, closeLook]);
await touch('touchEnd', [closeLook]);
await wait(600);
check(await page.evaluate(() => !document.querySelector('#bud-leaf-help')), 'a held look finger: the second finger closed the leaf');
check(JSON.stringify(await page.evaluate(() => window.__testShopCameraView())) === viewBefore, 'the tap on the X did not turn the camera');
await touch('touchEnd', []);
await wait(300);

// The flower's own head is a control too: with a thumb held walking, a second finger on the head opens the flower, and the walk goes on.
const headRect = await page.evaluate(() => { const r = document.getElementById('account-menu-toggle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
check(await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded') !== true), 'the flower is folded before the head case');
const walkHeld = { id: 1, x: 60, y: 760 };
await touch('touchStart', [walkHeld]);
await touch('touchMove', [{ id: 1, x: 60, y: 720 }]);
const walkNow = { id: 1, x: 60, y: 720 };
await touch('touchMove', [walkNow]);
await wait(400);
const headMid = await pos();
const headTap = { id: 2, x: headRect.x, y: headRect.y };
await touch('touchStart', [walkNow, headTap]);
await touch('touchEnd', [headTap]);
await wait(700);
check(await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded') === true), 'a second finger on the flower head opens the flower while a thumb walks');
await wait(500);
const headAfter = await pos();
check(Math.hypot(headAfter.x - headMid.x, headAfter.y - headMid.y) > 0.3, 'the walking finger keeps walking while the flower opens');
await touch('touchEnd', []);
await wait(300);
await finish(browser, { pass: pass && errors.length === 0, label: '#5260: a touch that starts on a control belongs to the control while another thumb walks', errors });
