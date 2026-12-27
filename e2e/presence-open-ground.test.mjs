// #5500 (people see each other everywhere in the world): two people standing on open ground, off every lándlet, either side of a
// cell edge, see each other; two cells further apart they do not. The client names where a person is as a lándlet or, off every
// lándlet, a 64 m cell of the ground (`cell:<column>:<row>`, shared/presence-area.js); the server reads the caller's own cell and
// the eight around it (#5518). One small lándlet at the world's centre is created so the world has lándlets at all (the client
// names no cell until they have loaded), and both avatars are put just outside it with the test teleport hook.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL_A = 'Open Ground A';
const LABEL_B = 'Open Ground B';
const LANDLET_ID = 'open-ground-suite-landlet';

const sessionA = await launchPage({ promptAnswer: LABEL_A });
const sessionB = await launchPage({ promptAnswer: LABEL_B });
const pageA = sessionA.page;
const pageB = sessionB.page;

async function fetchJson(page, path, options) {
  return page.evaluate(async ([p, opts]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(p, opts);
        return { status: res.status, body: await res.json() };
      } catch (err) {
        if (attempt > 0) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }, [path, options]);
}

await chooseIdentity(pageA, { mode: 'build', label: LABEL_A, isNew: true });
const builderA = (await fetchJson(pageA, '/api/builders/me')).body.builder;
const created = await fetchJson(pageA, '/api/landlets', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Open Ground Landlet', areaM2: 1000, status: 'claimed', ownerBuilderId: builderA.builderId }),
});
await chooseIdentity(pageB, { mode: 'build', label: LABEL_B, isNew: true });
const builderB = (await fetchJson(pageB, '/api/builders/me')).body.builder;

// A flying person is shown to nobody (GET /api/presence withholds the row), so each avatar has to be really on the ground before the
// other can see it. The landing is driven by frames, not by the clock: on a slow CI machine the fixed 2.5 s this test used to wait was
// not always enough, and a tap that lands before the arrival's own flight has begun is a take-off instead (the sibling failure of
// e2e/multiplayer-presence.test.mjs, #5871). So the state is read, not assumed: a tap only while the avatar is flying, then wait
// until it says it is grounded.
const flightState = (page) => page.evaluate(() => window.__testShopFlightState?.() ?? null);
async function land(page) {
  for (let i = 0; i < 120; i += 1) {
    const state = await flightState(page);
    if (state === 'grounded') return true;
    if (state === 'flying') await page.evaluate(() => window.__testToggleShopFlight()); // stops the spawn orbit and starts the landing
    await page.waitForTimeout(500);
  }
  return false;
}
async function enterShopAndLand(page) {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  await page.waitForFunction(() => window.__testShopFlightState?.() === 'flying', null, { timeout: 15000 }).catch(() => {}); // every arrival starts in flight
  return land(page);
}
const landedA = await enterShopAndLand(pageA);
const landedB = await enterShopAndLand(pageB);
console.log('landed after arriving: A', landedA, 'B', landedB);

// Just outside the lándlet (about 16 m a side), 4 m apart, either side of the cell edge at y = 0: cell 0:-1 and cell 0:0.
await pageA.evaluate(() => window.__testTeleportShopAvatar(24, -2));
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 2));

const seen = (page, builderId) => page.evaluate((id) => (window.__shopOtherAvatars || []).some((a) => a.builderId === id), builderId);
async function waitSeen(page, builderId, want) {
  for (let i = 0; i < 120; i += 1) {
    if ((await seen(page, builderId)) === want) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

// Wait until each page has reported its new area (the report loop runs every second or two), so what is seen below is the open-ground
// read and not the lándlet both avatars stood in a moment ago.
// The avatar is put back at its spot on every try: under a loaded CI machine the spawn orbit or a late landing can carry it back into the
// lándlet after the first teleport (the area then reads as the lándlet, not a cell), and a teleport is harmless to repeat.
async function waitCell(page, x, y) {
  for (let i = 0; i < 120; i += 1) {
    await page.evaluate(([px, py]) => window.__testTeleportShopAvatar(px, py), [x, y]);
    const area = (await fetchJson(page, '/api/presence/me')).body.presence?.landletId;
    if (/^cell:-?\d+:-?\d+$/.test(area || '')) return area;
    await page.waitForTimeout(500);
  }
  return null;
}
const areaA = await waitCell(pageA, 24, -2);
const areaB = await waitCell(pageB, 24, 2);
console.log('areas reported:', areaA, areaB);
// The teleports above must not have left either avatar in the air (it would then be withheld from the other for good).
const stillLandedA = await land(pageA);
const stillLandedB = await land(pageB);
const aSeesB = await waitSeen(pageA, builderB.builderId, true);
const bSeesA = await waitSeen(pageB, builderA.builderId, true);
console.log('across the cell edge: A sees B', aSeesB, 'B sees A', bSeesA);
// What each side is, as the page and the server have it, so a failure here says why: an avatar in the air, or back on the lándlet
// (its area is then the lándlet, not a cell), is not shown to someone on open ground.
const own = async (page) => ({ flight: await flightState(page), row: (({ landletId, flying, x, y }) => ({ landletId, flying, x, y }))((await fetchJson(page, '/api/presence/me')).body.presence || {}) });
if (!aSeesB || !bSeesA) console.log('A is', JSON.stringify(await own(pageA)), 'B is', JSON.stringify(await own(pageB)));

// Three cells further on, outside A's nine: B is no longer shown to A (nor A to B).
async function waitUnseen(page, builderId, mover, x, y) {
  for (let i = 0; i < 120; i += 1) {
    await mover.evaluate(([px, py]) => window.__testTeleportShopAvatar(px, py), [x, y]);
    if (!(await seen(page, builderId))) return true;
    await page.waitForTimeout(500);
  }
  return false;
}
const aLosesB = await waitUnseen(pageA, builderB.builderId, pageB, 24, 150);
const bLosesA = await waitUnseen(pageB, builderA.builderId, pageB, 24, 150);
console.log('two cells apart: A no longer sees B', aLosesB, 'B no longer sees A', bLosesA);

const errors = [...sessionA.errors, ...sessionB.errors];
const pass = created.status === 201
  && /^cell:-?\d+:-?\d+$/.test(areaA || '') && /^cell:-?\d+:-?\d+$/.test(areaB || '') && areaA !== areaB
  && landedA && landedB && stillLandedA && stillLandedB
  && aSeesB && bSeesA && aLosesB && bLosesA && errors.length === 0;
await sessionB.browser.close();
await finish(sessionA.browser, { pass, label: '#5500: people either side of a cell edge on open ground see each other; two cells apart they do not', errors });
