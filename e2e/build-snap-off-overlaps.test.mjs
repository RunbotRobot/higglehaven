// #5556 (owner, 2026-12-23): "I can no longer intersect bricks with each other even with the Snap mode off." With Snap off nothing moves a product
// but the finger and the lándlet's own limits: no collision step, no alignment pull. Two products are placed side by side, Snap is turned off,
// and one is dragged by its body onto the other; it must rest where it was let go, on top of the other, and stay there after the drag.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Snap Off Overlap Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const state = () => page.evaluate(() => window.__testSelectedItemState());
const screens = () => page.evaluate(() => window.__testProductScreenPositions());

async function placeTreeAt(x, y) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(900);
}

await placeTreeAt(90, 380);
const a = await state();
await placeTreeAt(300, 380);
const b = await state(); // the second one is selected after it is placed
check(a && b && Math.hypot(a.x - b.x, a.y - b.y) > 0.5, `two products stand apart to begin with (${JSON.stringify([a, b])})`);

// Select the first again, open More and turn Snap off.
const spots = await screens();
const first = spots.reduce((best, p) => (p && (!best || p.x < best.x) ? p : best), null);
const second = spots.reduce((best, p) => (p && (!best || p.x > best.x) ? p : best), null);
// (The two are placed far enough apart that the second one's selection handles do not reach the first.)
await page.mouse.click(first.x, first.y);
await page.waitForTimeout(700);
await page.click('#item-card-more-btn');
await page.waitForSelector('#toggle-snap', { state: 'visible', timeout: 10000 });
if ((await page.getAttribute('#toggle-snap', 'aria-pressed')) === 'true') await page.click('#toggle-snap');
check((await page.getAttribute('#toggle-snap', 'aria-pressed')) === 'false', 'Snap is off');

// Drag the first by its body onto the second, in small steps, and let go.
const s0 = await state();
check(s0 && Math.hypot(s0.x - a.x, s0.y - a.y) < 0.02, `the first product is the one selected (${JSON.stringify(s0)} vs ${JSON.stringify(a)})`);
await page.mouse.move(first.x, first.y);
await page.mouse.down();
await page.mouse.move((first.x + second.x) / 2, (first.y + second.y) / 2, { steps: 8 });
await page.mouse.move(second.x, second.y, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(700);
const s1 = await state();
const moved = Math.hypot(s1.x - s0.x, s1.y - s0.y);
const gapToSecond = Math.hypot(s1.x - b.x, s1.y - b.y);
console.log('moved (m):', moved.toFixed(2), '; left to the other product (m):', gapToSecond.toFixed(2));
check(moved > 0.3, `the product followed the finger (${moved.toFixed(2)} m)`);
check(gapToSecond < 0.5, `with Snap off it rests on top of the other one, not pushed apart or pulled to an edge (${gapToSecond.toFixed(2)} m away)`);
await page.waitForTimeout(800);
const s2 = await state();
check(Math.hypot(s2.x - s1.x, s2.y - s1.y) < 0.02, 'and it stays there after the release');

await finish(browser, { pass: pass && errors.length === 0, label: '#5556: with Snap off a product rests overlapping another', errors });
