// #5782 (other people drawn from far off): someone beyond the near ring (here 150 m away, three cells out) is not in the near list but is
// drawn from the far ring: the report asks for it, and one instanced mesh holds them. Someone out of reach (a kilometre away) is not drawn.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL_A = 'FarRingA';
const LABEL_B = 'FarRingB';
const LANDLET_ID = 'far-ring-suite-landlet';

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
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Far Ring Landlet', areaM2: 1000, status: 'claimed', ownerBuilderId: builderA.builderId }),
});
await chooseIdentity(pageB, { mode: 'build', label: LABEL_B, isNew: true });
const builderB = (await fetchJson(pageB, '/api/builders/me')).body.builder;

async function enterShopAndLand(page) {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => window.__testToggleShopFlight()); // stops the spawn orbit and lands
  await page.waitForTimeout(2500);
}
await enterShopAndLand(pageA);
await enterShopAndLand(pageB);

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


const nearSeen = (page, builderId) => page.evaluate((id) => (window.__shopOtherAvatars || []).some((a) => a.builderId === id), builderId);
const farCount = (page) => page.evaluate(() => (window.__shopFarPeopleCount ? window.__shopFarPeopleCount() : 0));
async function waitFar(want) {
  for (let i = 0; i < 80; i += 1) {
    await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
    // The far ring can show the mover a poll or two before the near list lets them go, so a pass needs both.
    if ((await farCount(pageA)) === want && (want === 0 || !(await nearSeen(pageA, builderB.builderId)))) return true;
    await pageA.waitForTimeout(500);
  }
  return false;
}
await pageA.evaluate(() => window.__testTeleportShopAvatar(24, -2));
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
const farDrawn = await waitFar(1);
const notNear = !(await nearSeen(pageA, builderB.builderId));
console.log('150 m away: drawn far', farDrawn, 'not in the near list', notNear);

async function waitGone() {
  for (let i = 0; i < 80; i += 1) {
    await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 1500));
    if ((await farCount(pageA)) === 0) return true;
    await pageA.waitForTimeout(500);
  }
  return false;
}
const farGone = await waitGone();
console.log('1.5 km away: no longer drawn', farGone);

const errors = [...sessionA.errors, ...sessionB.errors];
const pass = created.status === 201 && farDrawn && notNear && farGone && errors.length === 0;
await sessionB.browser.close();
await finish(sessionA.browser, { pass, label: '#5782: a person beyond the near ring is drawn from the far ring, and not once out of reach', errors });
