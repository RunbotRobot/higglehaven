// #5754: owner report -- "We want avatars to automatically climb up short rises. One example is the footpath in the AI
// sandbox. Currently, the avatar gets stuck trying to walk onto them." A real short product (0.2 m tall, a footpath's rise)
// is placed; the avatar walks at it along the ground with the real per-frame move and the real frames, and must end up
// standing on top of it (z about 0.2) over several frames, then walk off the far side and be back on the ground.
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const LABEL = 'Shop Landing Walk Tester';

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
  body: JSON.stringify({ templateId: 'e2e-footpath-step', name: 'Footpath Step', color: '#999999', dimensions: { width: 1.5, depth: 1.5, height: 0.2 }, priceCents: 0 }),
});
console.log('short template created:', create.status);

const { landlets } = (await fetchJson('/api/landlets?limit=100')).body;
const myLandlet = landlets.find((l) => l.ownerBuilderId);
const placed = await fetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: `e2e-footpath-${Date.now()}`, landletId: myLandlet.landletId, templateId: 'e2e-footpath-step', x: 0, y: 0 }),
});
console.log('placed the short product:', placed.status);
const step = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body.instances.find((i) => i.templateId === 'e2e-footpath-step');
const stepWorldX = myLandlet.center.x + step.x;
const stepWorldY = myLandlet.center.y + step.y;

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 10000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

// #1445: a brief real joystick deflection breaks Shop-mode's own
// hands-off spawn orbit, freeing shopAvatarPosition for the teleport hook
// below to actually drive.
const moveJoystickBox = await shopStickBox(page);
const moveCenterX = moveJoystickBox.x + moveJoystickBox.width / 2;
const moveCenterY = moveJoystickBox.y + moveJoystickBox.height / 2;
await page.mouse.move(moveCenterX, moveCenterY);
await page.mouse.down();
await page.mouse.move(moveCenterX + 25, moveCenterY, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

// Teleport onto the landlet's own center first (well within
// SHOP_LOAD_RADIUS_M) and force the load decision so the tree's own mesh
// is actually resolved into shopLandlets before landing exactly on it --
// placeholder-tree's synchronous fallback means no GLTF fetch to race,
// unlike the real-model case e2e/shop-landlet-instance-leak.test.mjs guards.
await page.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y);
  window.__testForceShopProximityCheck();
}, [myLandlet.center.x, myLandlet.center.y]);
await page.waitForTimeout(500);

await page.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y);
  window.__testForceShopProximityCheck();
}, [myLandlet.center.x, myLandlet.center.y]);
await page.waitForTimeout(500);
// Stand 2 m before the step on the ground, facing it, and walk +x into and across it.
await page.evaluate(([x, y]) => { window.__testTeleportShopAvatar(x, y, 0); }, [stepWorldX - 2, stepWorldY]);
await page.waitForTimeout(600);
const ground = await page.evaluate(() => window.__testShopAvatarPosition());
const samples = [];
for (let i = 0; i < 70; i++) {
  await page.evaluate(() => window.__testMoveShopAvatarWithCollision(0.08, 0));
  await page.waitForTimeout(40);
  samples.push(await page.evaluate(() => window.__testShopAvatarPosition()));
}
await page.waitForTimeout(700);
const end = await page.evaluate(() => window.__testShopAvatarPosition());
const zs = samples.map((p) => p.z - ground.z);
console.log('rise above the ground at each step:', zs.map((z) => z.toFixed(2)).join(' '));
console.log('start', ground, 'end', end, 'step at', { stepWorldX, stepWorldY });
const maxRise = Math.max(...zs);
const biggestJump = Math.max(...zs.slice(1).map((z, i) => Math.abs(z - zs[i])));
const crossedOver = end.x > stepWorldX + 0.75 + 0.1; // walked the whole way across: it did not stop against it
const pass =
  create.status === 201 &&
  crossedOver &&
  maxRise > 0.05 && maxRise < 0.25 && // stood on top of it (the short product's own top)
  biggestJump < 0.15 && // never in one jump
  Math.abs(end.z - ground.z) < 0.02 && // and back on the ground after the far edge
  errors.length === 0;
await finish(browser, { pass, label: '#5754: an avatar walks up a short rise and over it instead of stopping against it', errors });
