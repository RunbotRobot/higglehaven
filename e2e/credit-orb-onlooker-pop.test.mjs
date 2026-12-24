// #4387 (owner, 2026-11-26): "I think we should display the same pop for consistency of world." An orb that
// someone else collects while I can see it pops for me exactly as it popped for them; fog is only for an orb
// coming into or leaving range. The server's list for the lándlet names the orbs collected a moment ago
// (worker/credit-orbs.test.js covers that side); here the list is answered by hand so the page's reading of it
// can be checked in a real browser:
//   - an orb named in collectedOrbIds pops (the same pop effect the collector sees), is gone, and no fog runs;
//   - an orb that is simply absent from the list (claimed, removed) dissolves through fog instead;
//   - an orb still in the list stays.
import { launchPage, chooseIdentity, createGreenbeltLandletAsAdmin, seedCreditOrbAsAdmin, finish, shopStickBox } from './helpers.mjs';

const LABEL = 'Orb Onlooker Tester';
const LANDLET_ID = `credit-orb-onlooker-e2e-${Date.now()}`;
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.setViewportSize({ width: 390, height: 844 });
await createGreenbeltLandletAsAdmin(LANDLET_ID, { areaM2: 1000 });
const popped = await seedCreditOrbAsAdmin(LANDLET_ID, { x: 6, y: 6 });
const removed = await seedCreditOrbAsAdmin(LANDLET_ID, { x: -6, y: 6 });
const staying = await seedCreditOrbAsAdmin(LANDLET_ID, { x: 6, y: -6 });

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 10000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
const { landlets } = await page.evaluate(async () => (await fetch('/api/landlets?limit=100')).json());
const mine = landlets.find((l) => l.landletId === LANDLET_ID);

const joystick = await shopStickBox(page);
const cx = joystick.x + joystick.width / 2;
const cy = joystick.y + joystick.height / 2;
await page.mouse.move(cx, cy); await page.mouse.down();
await page.mouse.move(cx + 25, cy, { steps: 5 });
await page.waitForTimeout(100); await page.mouse.up(); await page.waitForTimeout(100);
await page.evaluate(([x, y]) => { window.__testTeleportShopAvatar(x, y, 0); window.__testForceShopProximityCheck(); }, [mine.center.x, mine.center.y]);
await page.waitForFunction((ids) => ids.every((id) => window.__testActiveCreditOrbIds().includes(id)), [popped, removed, staying], { timeout: 15000 });

// From now on the lándlet's list says: `popped` was collected, `removed` is just gone, `staying` is still there.
// #5658: the refresh is one request naming every lándlet whose orbs are loaded (`landletIds=a,b,c`), never one request each.
const refreshRequests = [];
await page.route('**/api/credit-orbs?landletIds=*', async (route) => {
  const asked = new URL(route.request().url()).searchParams.get('landletIds').split(',');
  // #5672: most refreshes ask only which orbs were collected (`collectedOnly=1`, no list of standing orbs); about once a minute
  // one asks for the whole list, which is what tells the page that an orb is gone for another reason.
  const collectedOnly = new URL(route.request().url()).searchParams.get('collectedOnly') === '1';
  refreshRequests.push({ at: Date.now(), asked, collectedOnly });
  const real = await (await route.fetch()).json();
  await route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      ...(collectedOnly ? {} : { orbs: real.orbs.filter((o) => o.landletId !== LANDLET_ID || o.orbId === staying) }),
      collectedOrbIds: [...(real.collectedOrbIds ?? []), popped],
    }),
  });
});
const singleRefreshes = [];
page.on('request', (request) => { if (/\/api\/credit-orbs\?landletId=/.test(request.url())) singleRefreshes.push(request.url()); });

const deadline = Date.now() + 90000; // #5672: the orb that is simply gone leaves at the next whole-list refresh, up to a minute on
while (Date.now() < deadline) {
  const ids = await page.evaluate(() => window.__testActiveCreditOrbIds());
  if (!ids.includes(popped) && !ids.includes(removed)) break;
  await page.waitForTimeout(100);
}
// The pop effect lives under half a second, so on a slow shard a sampler can miss it (#4427): count the pops spawned.
const popsSpawned = await page.evaluate(() => window.__testCreditOrbPopsSpawned());
const sawPop = popsSpawned === 1; // the collected orb only; the one gone for another reason dissolves, it does not pop
const ids = await page.evaluate(() => window.__testActiveCreditOrbIds());
check(!ids.includes(popped), 'the orb another person collected is gone');
check(!ids.includes(removed), 'an orb absent from the list for another reason is gone');
check(ids.includes(staying), 'an orb still in the list stays');
check(sawPop, `the collected orb popped with the same effect the collector sees, once (pops spawned: ${popsSpawned})`);
check(refreshRequests.length > 0 && refreshRequests.every((r) => r.asked.includes(LANDLET_ID)), `the refresh names this lándlet among those asked about (${refreshRequests.length} requests)`);
// One request per refresh (every 4 s), however many lándlets are in range: never two inside the same second.
const tooClose = refreshRequests.filter((r, i) => i > 0 && r.at - refreshRequests[i - 1].at < 1000).length;
check(tooClose === 0, `the refresh is one request for all loaded lándlets (${tooClose} came within a second of another)`);
const wholeLists = refreshRequests.filter((r) => !r.collectedOnly).length;
check(wholeLists >= 1 && wholeLists <= Math.ceil(refreshRequests.length / 10), `most refreshes ask only what was collected (${wholeLists} whole lists in ${refreshRequests.length} refreshes)`);
check(singleRefreshes.length === 0, `no lándlet is asked about by itself once its orbs are loaded (${singleRefreshes.length} such requests)`);
check(await page.evaluate(() => document.getElementById('bud-note')?.textContent.trim() ?? '') !== 'Orb collected', 'no collector text (balance, note) is shown to the onlooker');

await finish(browser, { pass, label: 'Orb onlooker: an orb another person collects pops the same for me; one gone for another reason dissolves', errors });
