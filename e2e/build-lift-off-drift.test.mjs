// #5741 (second part): as a touch lifts, its last move event can sit a few pixels from where the finger had rested, and a
// drag that places something used to take that last sample as the place ("it's like it reads my touch as a quarter inch to
// the side"). With a real touch (CDP touch events, so the page sees pointerType "touch"): drag an axis arrow, hold the
// finger still, then let the last event drift 8 px as the finger lifts. The product must end where the finger rested. A finger
// that was still moving when it lifted is left alone (it ends past where it was a moment before). A mouse is left alone too.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'LiftOffTester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const positions = () => page.evaluate(() => window.__testProductPositions());
const arrows = () => page.evaluate(() => window.__testAxisHandlePoints());
const cdp = await page.context().newCDPSession(page);
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(160, 400);
await page.waitForTimeout(800);

// A point on one of the four level arrows where no ring lies, as a finger would press it, and the way that arrow points on screen.
// #5897: this used to be the +X arrow always. With the tree where this walk places it that arrow sits 49 px from the left edge, and a
// drag along it rests inside the band where Build pans the view under a held finger (EDGE_PAN_ZONE_PX, 60 px, src/build/scene.js). So
// the view panned by an amount that depended on timing, and now and then left the arrow off the page for the mouse part: its press
// landed on nothing and the product did not move ("0.000 m", with nothing under the pointer in the failing run on main). The arrow
// used is now the one whose whole drag (PATH_PX along its own way) stays clearest of every edge, and one that cannot stay out of
// the band is not used at all.
const EDGE_PAN_ZONE_PX = 60;
const PATH_PX = 72; // the longest reach of a drag here: 40 px, then the lift's sample 24 px further on, and a little over
const viewport = page.viewportSize();
const clearance = (x, y) => Math.min(x, y, viewport.width - x, viewport.height - y);
async function aimAtArrow() {
  const points = await arrows();
  const cx = points.reduce((a, p) => a + p.x, 0) / points.length;
  const cy = points.reduce((a, p) => a + p.y, 0) / points.length;
  let best = null;
  for (const arrow of points.filter((p) => p.axis !== 'Z')) {
    const ox = arrow.x - cx; const oy = arrow.y - cy; const ol = Math.hypot(ox, oy) || 1;
    for (let k = -6; k <= 14; k++) {
      const x = Math.round(arrow.x + (ox / ol) * k * 2); const y = Math.round(arrow.y + (oy / ol) * k * 2);
      const hit = await page.evaluate(([a, b]) => window.__testHandleAt(a, b), [x, y]);
      if (hit.arrow !== arrow.axis || hit.ring) continue;
      const clear = Math.min(clearance(x, y), clearance(x + (ox / ol) * PATH_PX, y + (oy / ol) * PATH_PX));
      if (!best || clear > best.clear) best = { x, y, dir: { x: ox / ol, y: oy / ol }, axis: arrow.axis, sign: arrow.sign, clear };
      break;
    }
  }
  return best && best.clear > EDGE_PAN_ZONE_PX + 4 ? best : null;
}
let aim = await aimAtArrow();
check(Boolean(aim), 'an arrow to press is there, with room for a drag along it that stays out of the band where the view pans');
if (aim) console.log(`arrow used: ${aim.sign > 0 ? '+' : '-'}${aim.axis} at ${aim.x}, ${aim.y}, ${Math.round(aim.clear)} px clear of the nearest edge over the whole drag`);
const moved = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

if (aim) {
  // Drag the arrow 40 px along its own way in small steps, rest 250 ms, then the lift's last sample drifts 8 px further on.
  let along = null;
  const start0 = (await positions())[0];
  // #5897: where the handles sit on the page before any drag, to show at the end that the view was not panned under them.
  const centreOf = (points) => ({ x: points.reduce((a, p) => a + p.x, 0) / points.length, y: points.reduce((a, p) => a + p.y, 0) / points.length });
  const centre0 = centreOf(await arrows());
  async function dragAndLift({ drift, restMs }) {
    aim = await aimAtArrow(); // the arrow moves with the product, so it is found again for each drag
    if (!aim) throw new Error('no arrow with room for a drag was found for this drag');
    along = (d) => ({ x: Math.round(aim.x + aim.dir.x * d), y: Math.round(aim.y + aim.dir.y * d), id: 1 });
    const start = (await positions())[0];
    await touch('touchStart', [along(0)]);
    for (let d = 4; d <= 40; d += 4) { await touch('touchMove', [along(d)]); await page.waitForTimeout(16); }
    if (restMs) await page.waitForTimeout(restMs);
    const atRest = (await positions())[0];
    // #5897: the drift is the lift's own last sample, so the two are sent together, the second not waiting for the first's answer. Build
    // counts a drift only when it arrives within 60 ms of the lift (LIFT_FINAL_MS, src/build/liftOff.js); sent one after the other's
    // answer, a slow machine put more than that between them and the drift was read as a place the finger had moved to (1.8 m from the
    // rest on one of three runs in CI).
    if (drift) await Promise.all([touch('touchMove', [along(40 + drift)]), touch('touchEnd', [])]);
    else await touch('touchEnd', []);
    await page.waitForTimeout(700);
    const end = (await positions())[0];
    return { start, atRest, end };
  }
  // A still finger whose last sample drifts 24 px further along the arrow as it lifts: the product ends where it stood while the
  // finger rested.
  const drifted = await dragAndLift({ drift: 24, restMs: 250 });
  check(moved(drifted.start, drifted.atRest) > 0.3, `the drag moved the product while it was held (${moved(drifted.start, drifted.atRest).toFixed(3)} m)`);
  check(moved(drifted.atRest, drifted.end) < 0.02, `a still finger whose last sample drifts ends where it rested (${moved(drifted.atRest, drifted.end).toFixed(4)} m from the rest)`);

  // A touch with no drift ends where it rested too (nothing is put back).
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(700);
  const plain = await dragAndLift({ drift: 0, restMs: 250 });
  check(moved(plain.atRest, plain.end) < 0.02, `a lift with no drift ends where it rested (${moved(plain.atRest, plain.end).toFixed(4)} m)`);

  // A mouse is left alone: the same drag and drift with the mouse ends at the drift (a mouse's last sample is where it is let go).
  // #5897: this part failed now and then with 0.000 m (the product ended where it was read 250 ms into the hold), and the test could not
  // say whether the press never took hold or the last sample was dropped. So the product's place is read before the press and while it
  // is held, the press is made only once the arrow is under the pointer (the undo above puts the product back and the arrow moves
  // with it), and both distances are printed, so a failure names which half it is.
  await page.keyboard.press('Control+z');
  const origin = start0;
  let ready = null;
  for (let i = 0; i < 40 && !ready; i++) {
    await page.waitForTimeout(150);
    const now = (await positions())[0];
    if (moved(now, origin) > 0.02) continue; // the undo has not put the product back yet
    const found = await aimAtArrow();
    if (!found) continue;
    await page.mouse.move(found.x, found.y);
    const hit = await page.evaluate(([a, b]) => window.__testHandleAt(a, b), [found.x, found.y]);
    if (hit.arrow === found.axis && !hit.ring) ready = found;
  }
  check(Boolean(ready), 'the product is back where it began and its arrow is under the pointer before the mouse drag');
  const centre1 = centreOf(await arrows());
  const panned = Math.hypot(centre1.x - centre0.x, centre1.y - centre0.y);
  check(panned < 6, `the two touch drags did not pan the view (the handles are ${panned.toFixed(1)} px from where they began)`);
  if (ready) {
    aim = ready;
    const at = (d) => ({ x: Math.round(aim.x + aim.dir.x * d), y: Math.round(aim.y + aim.dir.y * d) });
    const beforeMouse = (await positions())[0];
    await page.mouse.move(at(0).x, at(0).y);
    // #5897: a mouse grabs the arrow the gizmo last saw hovered (touch picks at the press). After the undo the gizmo can still hold no
    // hover for a moment, so a press then grabs nothing (axis null in the failing run). Nudge the pointer on the arrow until it is hovered.
    let hovered = false;
    for (let i = 0; i < 30 && !hovered; i++) {
      await page.mouse.move(at(0).x + (i % 2), at(0).y);
      await page.waitForTimeout(60);
      hovered = (await page.evaluate(() => window.__testHandleState())).axis === aim.axis;
    }
    check(hovered, 'the gizmo has the arrow hovered before the mouse presses it');
    await page.mouse.move(at(0).x, at(0).y);
    await page.waitForTimeout(60);
    const stateBefore = await page.evaluate(() => window.__testHandleState());
    await page.mouse.down();
    const stateDown = await page.evaluate(() => window.__testHandleState());
    for (let d = 4; d <= 40; d += 4) { await page.mouse.move(at(d).x, at(d).y); await page.waitForTimeout(16); }
    await page.waitForTimeout(250);
    const mouseRest = (await positions())[0];
    if (moved(beforeMouse, mouseRest) <= 0.3) console.log('DIAG', JSON.stringify({ under: await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}#${e.id}.${String(e.className).slice(0, 60)}` : null; }, [at(0).x, at(0).y]), stateBefore, stateDown, now: await page.evaluate(() => window.__testHandleState()) }));
    check(moved(beforeMouse, mouseRest) > 0.3, `the mouse drag moved the product while it was held (${moved(beforeMouse, mouseRest).toFixed(3)} m)`);
    await page.mouse.move(at(64).x, at(64).y);
    await page.mouse.up();
    await page.waitForTimeout(700);
    const byMouse = (await positions())[0];
    check(moved(mouseRest, byMouse) > 0.2, `a mouse is not corrected (${moved(mouseRest, byMouse).toFixed(3)} m past where it rested; held ${moved(beforeMouse, mouseRest).toFixed(3)} m from its start)`);
  }
}

await finish(browser, { pass: pass && errors.length === 0, label: '#5741: a drag ends where a still finger rested, not at the drift of the lift; a moving finger is left alone', errors });
