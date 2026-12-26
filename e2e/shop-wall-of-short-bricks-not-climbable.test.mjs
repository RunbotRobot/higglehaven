// #5766: owner report -- "an avatar walks straight up a brick wall". A walking avatar rose course by course up a wall of
// short bricks (each course under a step, so each looked like a rise). Two short bricks are stacked on one spot (the lower
// one with the other standing on it); the avatar is put against them on the ground and left standing for several seconds
// with the real frames, and its feet must stay on the ground: a stack is a wall, not stairs. (The footpath rise that IS a
// step is walked in shop-walk-up-short-rise.test.mjs; the stairs case is a unit test in src/shop/movementWorld.test.js.)
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const LABEL = 'Shop Wall Climb Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function fetchJson(path, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [path, options]);
}


const create = await fetchJson('/api/catalog', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ templateId: 'e2e-wall-brick', name: 'Wall Brick', color: '#aa5533', dimensions: { width: 1.5, depth: 1.5, height: 0.2 }, priceCents: 0 }),
});
console.log('brick template created:', create.status);

const { landlets } = (await fetchJson('/api/landlets?limit=100')).body;
const myLandlet = landlets.find((l) => l.ownerBuilderId);
const stamp = Date.now();
// Two bricks on one spot: the lower spans z 0..0.2, the upper stands on it (0.2..0.4).
const placedLow = await fetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: `e2e-wall-low-${stamp}`, landletId: myLandlet.landletId, templateId: 'e2e-wall-brick', x: 0, y: 0, z: 0.1 }),
});
const placedHigh = await fetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: `e2e-wall-high-${stamp}`, landletId: myLandlet.landletId, templateId: 'e2e-wall-brick', x: 0, y: 0, z: 0.3 }),
});
console.log('placed the stack:', placedLow.status, placedHigh.status);
const mine = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body.instances.filter((i) => i.templateId === 'e2e-wall-brick');
const stackWorldX = myLandlet.center.x + mine[0].x;
const stackWorldY = myLandlet.center.y + mine[0].y;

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

for (let i = 0; i < 2; i++) {
  await page.evaluate(([x, y]) => {
    window.__testTeleportShopAvatar(x, y);
    window.__testForceShopProximityCheck();
  }, [myLandlet.center.x, myLandlet.center.y]);
  await page.waitForTimeout(500);
}
// Stand 2 m away on the ground to read the ground height, then step against the stack's edge and stay there.
await page.evaluate(([x, y]) => { window.__testTeleportShopAvatar(x, y, 0); }, [stackWorldX - 2, stackWorldY]);
await page.waitForTimeout(600);
const ground = await page.evaluate(() => window.__testShopAvatarPosition());
// The ratchet needed an overlap (the toothed end of a wall, a corner, or standing in something): put the feet at ground
// level under the stack's footprint and stand there. Before the fix each frame saw the brick just above the feet as "a short
// rise" and climbed it, then the next course, to the top.
await page.evaluate(([x, y]) => { window.__testTeleportShopAvatar(x, y, 0); }, [stackWorldX, stackWorldY]);
const atWall = await page.evaluate(() => window.__testShopAvatarPosition());
const zs = [];
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(250);
  zs.push((await page.evaluate(() => window.__testShopAvatarPosition())).z - ground.z);
}
console.log('ground', ground, 'at the wall', atWall, 'stack at', { stackWorldX, stackWorldY });
console.log('feet above the ground over three seconds standing under the stack:', zs.map((z) => z.toFixed(2)).join(' '));
const pass =
  create.status === 201 && placedLow.status === 201 && placedHigh.status === 201 &&
  Math.max(...zs) < 0.05 && // the feet never left the ground
    errors.length === 0;
await finish(browser, { pass, label: '#5766: an avatar does not climb a stack of short bricks', errors });
