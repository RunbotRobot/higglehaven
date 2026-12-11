// #5260 (continued): a touch that starts on a control belongs to the control in the cases #5271 did not walk: while FLYING with
// no finger down, and while a LOOK drag is held on the right half. The X of an open leaf is tapped with a real touch (CDP), the
// leaf must close, and the held look finger keeps turning the camera.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Touch Flying Looking';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });
await page.waitForSelector('body.shop-ready', { timeout: 20000 });
const cdp = await page.context().newCDPSession(page);
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
const wait = (ms) => page.waitForTimeout(ms);
const flying = () => page.evaluate(() => document.body.classList.contains('shop-flying'));

async function openHelp() {
  await openAccountMenu(page);
  await page.locator('#bud-petal-row-help:visible').first().click();
  await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
  await wait(700);
}
const closeCentre = () => page.evaluate(() => {
  const c = document.querySelector('#bud-leaf-help .bud-leaf-close').getBoundingClientRect();
  return { x: c.left + c.width / 2, y: c.top + c.height / 2 };
});
const leafGone = () => page.evaluate(() => !document.querySelector('#bud-leaf-help'));

// 1. Flying, no finger down: a single touch on the X closes the leaf.
if (!(await flying())) { await page.evaluate(() => window.__testToggleShopFlight()); await wait(1500); }
check(await flying(), 'the avatar is flying');
await openHelp();
let at = await closeCentre();
await touch('touchStart', [{ id: 1, x: at.x, y: at.y }]);
await wait(60);
await touch('touchEnd', []);
await wait(600);
check(await leafGone(), 'flying with no finger down: the touch on the X closed the leaf');

// 2. A look drag held on the right half, a second finger taps the X.
if (await flying()) { await page.evaluate(() => window.__testToggleShopFlight()); await wait(2600); }
await openHelp();
at = await closeCentre();
const look = { id: 1, x: 330, y: 700 };
await touch('touchStart', [look]);
await touch('touchMove', [{ ...look, x: look.x + 30 }]);
await wait(300);
const heldLook = { ...look, x: look.x + 30 };
const second = { id: 2, x: at.x, y: at.y };
await touch('touchStart', [heldLook, second]);
await wait(60);
await touch('touchEnd', [second]);
await wait(600);
check(await leafGone(), 'a look drag held on the right: the second finger closed the leaf');
await touch('touchEnd', []);
await wait(300);
await finish(browser, { pass: pass && errors.filter((e) => !/status of 401/.test(e)).length === 0, label: '#5260: a touch on a control closes a leaf while flying and while a look drag is held', errors });
