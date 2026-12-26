// #5756 (owner: "When I zoom in with an item selected in build mode, if either finger is touching the orbital controls, it does
// the move/rotate instead"): two fingers are the camera's gesture wherever they land. Real touches (Chrome DevTools Protocol):
// (a) the first finger lands on a movement arrow and the second on the ground a moment later; (b) the first lands on the ground and
// the second on the arrow. Either way the pinch changes the camera's distance, the product's position does not change, and no Undo
// step is left. One finger on an arrow is still the axis move. 390x844.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Pinch Handles Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const positions = () => page.evaluate(() => window.__testProductPositions());
const arrows = () => page.evaluate(() => window.__testAxisHandlePoints());
const distance = async () => {
  const { camera, target } = await page.evaluate(() => window.__testBuildCameraPose());
  return Math.hypot(camera.x - target.x, camera.y - target.y, camera.z - target.z);
};
const undoOn = () => page.evaluate(() => !document.getElementById('undo-btn').disabled);
const cdp = await page.context().newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p) => ({ x: p.x, y: p.y, id: p.id })) });

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(160, 400);
await page.waitForTimeout(800);

// A point on an arrow where no ring lies (a finger's own aim).
async function arrowAim(axis, sign) {
  const points = await arrows();
  const arrow = points.find((p) => p.axis === axis && p.sign === sign);
  if (!arrow) return null;
  const cx = points.reduce((a, p) => a + p.x, 0) / points.length;
  const cy = points.reduce((a, p) => a + p.y, 0) / points.length;
  const ox = arrow.x - cx; const oy = arrow.y - cy; const ol = Math.hypot(ox, oy) || 1;
  for (let k = -6; k <= 14; k++) {
    const x = Math.round(arrow.x + (ox / ol) * k * 2); const y = Math.round(arrow.y + (oy / ol) * k * 2);
    const hit = await page.evaluate(([a, b]) => window.__testHandleAt(a, b), [x, y]);
    if (hit.arrow === axis && !hit.ring) return { x, y };
  }
  return null;
}
const aim = await arrowAim('Y', 1);
check(Boolean(aim), 'an arrow to press is there');
const ground = { x: 330, y: 700 };

async function pinch(first, second, spread = 80) {
  await touch('touchStart', [{ ...first, id: 1 }]);
  await page.waitForTimeout(80);
  await touch('touchStart', [{ ...first, id: 1 }, { ...second, id: 2 }]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [{ x: first.x - (spread * i) / 8, y: first.y, id: 1 }, { x: second.x + (spread * i) / 8, y: second.y, id: 2 }]);
    await page.waitForTimeout(30);
  }
  await touch('touchEnd', []);
  await page.waitForTimeout(500);
}

if (aim) {
  // (a) first finger on the arrow, second on the ground.
  let beforePos = (await positions())[0]; let beforeDist = await distance(); const undoBefore = await undoOn();
  await pinch(aim, ground);
  let afterPos = (await positions())[0]; let afterDist = await distance();
  check(Math.hypot(afterPos.x - beforePos.x, afterPos.y - beforePos.y, afterPos.z - beforePos.z) < 0.003, `(a) the product did not move (${JSON.stringify(afterPos)} from ${JSON.stringify(beforePos)})`);
  check(Math.abs(afterDist - beforeDist) > 0.05, `(a) the pinch zoomed the camera (${beforeDist.toFixed(2)} to ${afterDist.toFixed(2)})`);
  check((await undoOn()) === undoBefore, '(a) no Undo step was left behind');

  // (b) first finger on the ground, second on the arrow.
  const aim2 = (await arrowAim('Y', 1)) ?? aim;
  beforePos = (await positions())[0]; beforeDist = await distance();
  await pinch(ground, aim2);
  afterPos = (await positions())[0]; afterDist = await distance();
  check(Math.hypot(afterPos.x - beforePos.x, afterPos.y - beforePos.y, afterPos.z - beforePos.z) < 0.003, '(b) the product did not move');
  check(Math.abs(afterDist - beforeDist) > 0.05, `(b) the pinch zoomed the camera (${beforeDist.toFixed(2)} to ${afterDist.toFixed(2)})`);
  check(!(await page.evaluate(() => window.__testHandlesOffForPinch())), 'the handles are given back when the fingers lift');

  // One finger on the arrow is still the axis move.
  const aim3 = (await arrowAim('Y', 1)) ?? aim;
  const before = (await positions())[0];
  await touch('touchStart', [{ ...aim3, id: 1 }]);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [{ x: aim3.x, y: aim3.y - i * 6, id: 1 }]); await page.waitForTimeout(30); }
  await touch('touchEnd', []);
  await page.waitForTimeout(500);
  const after = (await positions())[0];
  check(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) > 0.2, `one finger on an arrow still moves the product (${Math.hypot(after.x - before.x, after.y - before.y).toFixed(2)} m)`);
}

await finish(browser, { pass: pass && errors.length === 0, label: '#5756: two fingers pinch the camera even when one lands on a ring or an arrow', errors });
