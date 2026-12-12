// #5285 (owner: "When I'm measuring in build mode, it should let me rotate the view without moving the measurement point(s)"):
// with two points set, turning the view never moves or drops them. A one-finger orbit that starts on empty ground leaves both
// where they were; a second finger landing lets go of a point the first had grabbed and its moves never drag it; and the click
// that can follow a two-finger gesture neither places a point nor starts the measurement over. A plain one-pointer tap still
// starts a fresh measurement (the tool's existing behaviour).
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Measure View Turn';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(800);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const points = () => page.evaluate(() => window.__testMeasurePoints());
const same = (p, q) => p && q && p.every((v, i) => Math.abs(v - q[i]) < 1e-9);
const markerAt = (which) => page.evaluate((w) => window.__testMeasureMarkerScreenPoint(w), which);

await page.click('#toggle-measure');
await page.waitForTimeout(300);
await page.mouse.click(150, 520);
await page.waitForTimeout(300);
await page.mouse.click(250, 520);
await page.waitForTimeout(400);
const set = await points();
check(set.a && set.b, `both points are set (${JSON.stringify(set)})`);

// 1. A one-pointer orbit from empty ground (well away from both markers) leaves both points where they were.
await page.mouse.move(195, 300);
await page.mouse.down();
await page.mouse.move(260, 300, { steps: 8 });
await page.mouse.move(300, 330, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
const afterOrbit = await points();
check(same(afterOrbit.a, set.a) && same(afterOrbit.b, set.b), `an orbit leaves both points where they were (${JSON.stringify(afterOrbit)})`);

// 2. Pointer events by id: finger 1 grabs marker A, finger 2 lands and moves. The grab is let go of; finger 2's moves never drag it.
const markerA = await markerAt('A');
check(markerA !== null, 'marker A is on screen');
const fire = (type, id, x, y, target = 'canvas') => page.evaluate(([t, pid, px, py, tg]) => {
  const el = tg === 'canvas' ? document.querySelector('canvas') : window;
  el.dispatchEvent(new PointerEvent(t, { pointerId: pid, pointerType: 'touch', isPrimary: pid === 1, clientX: px, clientY: py, bubbles: true, cancelable: true }));
}, [type, id, x, y, target]);
await fire('pointerdown', 1, markerA.x, markerA.y);
await fire('pointerdown', 2, 120, 600);
await fire('pointermove', 2, 220, 640);
await fire('pointermove', 1, markerA.x + 30, markerA.y + 30);
await fire('pointerup', 2, 220, 640);
await fire('pointerup', 1, markerA.x + 30, markerA.y + 30);
await page.waitForTimeout(300);
const afterTwoFingers = await points();
check(same(afterTwoFingers.a, set.a) && same(afterTwoFingers.b, set.b), `a second finger does not drag the grabbed point (${JSON.stringify(afterTwoFingers)})`);
check(await page.evaluate(() => window.__testControlsEnableRotate()), 'one-finger rotate is back after the gesture');

// 3. The click that follows a two-finger press neither places a point nor restarts the measurement.
await fire('pointerdown', 1, 150, 650);
await fire('pointerdown', 2, 250, 650);
await fire('pointerup', 2, 250, 650);
await fire('pointerup', 1, 150, 650);
await page.evaluate(() => {
  document.querySelector('canvas').dispatchEvent(new MouseEvent('click', { clientX: 150, clientY: 650, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(300);
const afterClick = await points();
check(same(afterClick.a, set.a) && same(afterClick.b, set.b), `a click after two fingers leaves the measurement alone (${JSON.stringify(afterClick)})`);

// 4. A plain one-pointer tap on the ground still starts a fresh measurement. The spot is chosen away from both markers on
// screen (their grab areas are wide, and where the view ended up differs a little from run to run): a tap ON a marker
// grabs it, which is the other thing a tap can mean.
await page.waitForTimeout(800);
const screenA = await markerAt('A');
const screenB = await markerAt('B');
const far = (candidate) => [screenA, screenB].every((m) => !m || Math.hypot(m.x - candidate[0], m.y - candidate[1]) > 140);
const candidates = [[190, 760], [100, 740], [300, 740], [190, 690], [60, 700], [330, 700], [190, 640], [120, 600], [280, 600]].filter(far);
check(candidates.length > 0, 'a spot clear of both markers exists to tap');
// A tap that lands on something that is not ground (a control over the world, or sky) changes nothing, so the next spot is tried;
// the first one that lands on ground restarts the measurement.
let afterTap = await points();
let tapSpot = null;
for (const spot of candidates.length ? candidates : [[190, 760]]) {
  tapSpot = spot;
  await page.mouse.click(...spot);
  await page.waitForTimeout(400);
  afterTap = await points();
  if (afterTap.a && !afterTap.b) break;
}
check(afterTap.a && !afterTap.b && !same(afterTap.a, set.a), `a single tap still starts a fresh measurement (${JSON.stringify(afterTap)})`);

// The view has been turned several times by now, so the measurement is set up again with two taps on whatever ground is in view.
await page.waitForTimeout(100);
for (const spot of [[100, 740], [300, 740], [190, 690], [60, 700], [330, 700], [190, 600]]) {
  if ((await points()).b) break;
  await page.mouse.click(...spot);
  await page.waitForTimeout(300);
}
check(Boolean((await points()).b), 'two points are set again before the real touches');

// 3b. Real touches (Chrome DevTools Protocol, so the browser itself sends the pointer and click events): a one-finger orbit that
// starts on empty ground, then a two-finger pinch/pan right across the markers, leave both points exactly where they were.
const cdp = await page.context().newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
const beforeTouch = await points();
await touch('touchStart', [{ id: 1, x: 195, y: 300 }]);
await touch('touchMove', [{ id: 1, x: 240, y: 300 }]);
await touch('touchMove', [{ id: 1, x: 290, y: 320 }]);
await touch('touchEnd', []);
await page.waitForTimeout(400);
const mA = (await markerAt('A')) || { x: 150, y: 520 };
const mB = (await markerAt('B')) || { x: 250, y: 520 };
await touch('touchStart', [{ id: 1, x: mA.x, y: mA.y }, { id: 2, x: mB.x, y: mB.y }]);
await touch('touchMove', [{ id: 1, x: mA.x - 20, y: mA.y + 10 }, { id: 2, x: mB.x + 20, y: mB.y - 10 }]);
await touch('touchMove', [{ id: 1, x: mA.x - 40, y: mA.y + 20 }, { id: 2, x: mB.x + 40, y: mB.y - 20 }]);
await touch('touchEnd', []);
await page.waitForTimeout(500);
const afterTouch = await points();
check(same(afterTouch.a, beforeTouch.a) && same(afterTouch.b, beforeTouch.b), `real touches (an orbit and a two-finger pinch over the markers) leave both points where they were (${JSON.stringify(afterTouch)})`);

await page.click('#toggle-measure');
// OrbitControls asks the browser to capture the made-up pointer ids of step 2 and 3, which have no real pointer behind them.
const realErrors = errors.filter((message) => !/(set|release)PointerCapture/.test(message));
await finish(browser, { pass: pass && realErrors.length === 0, label: '#5285: turning the view while measuring never moves or drops the points', errors: realErrors });
