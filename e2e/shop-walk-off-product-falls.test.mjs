// #5754: owner report -- "When an avatar lands on a product after flying, it properly lands on top of it rather than passing
// through it. But when they walk off of the product, the avatar 'walks' in the air at the same height he was at when he
// landed. We want them to fall in accordance with gravity." Same set-up as e2e/shop-walk-after-landing-on-object.test.mjs
// (a real placed tree, the avatar put on its top): the avatar then walks off its edge with the real per-frame move and the
// real frames run, and its height must fall to the ground over several frames, speeding up, and never jump.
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

// Place a Tree (placeholder-tree, migrations/0001_initial.sql) -- no
// modelUrl, so createMeshForInstance resolves synchronously via the plain-
// box fallback, same reasoning e2e/community-sign-mount-offset.test.mjs's
// own header comment gives for picking this exact template.
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(210, 400);
await page.waitForTimeout(800);

const { landlets } = (await fetchJson('/api/landlets?limit=100')).body;
const myLandlet = landlets.find((l) => l.ownerBuilderId);
const { instances } = (await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`)).body;
const treeInstance = instances.find((i) => i.templateId === 'placeholder-tree');
const { template: treeTemplate } = (await fetchJson('/api/catalog/placeholder-tree')).body;

// mesh.position.x/y are landlet-local (createMeshForInstance sets them
// straight from instance.x/y); worldX/worldY add the landlet's own world
// center, same as shopPositionBlocked's own worldX/worldY computation.
const treeWorldX = myLandlet.center.x + treeInstance.x;
const treeWorldY = myLandlet.center.y + treeInstance.y;
// A freshly placed instance with no explicit z rests at height/2
// (ground-rest convention, per #1594's own comment) -- its top surface
// (itemZMax) is that same value plus another height/2, i.e. the full
// height.
const treeTopZ = treeTemplate.dimensions.height;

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

// Now land exactly on the tree's own top surface -- the precise boundary
// condition the bug is about.
await page.evaluate(([x, y, z]) => {
  window.__testTeleportShopAvatar(x, y, z);
  window.__testForceShopProximityCheck();
}, [treeWorldX, treeWorldY, treeTopZ]);

const positionBeforeMove = await page.evaluate(() => window.__testShopAvatarPosition());


// Walk off the +x edge: the tree is 1.5 m square, so a few metres of steps clear it.
const heights = [];
for (let i = 0; i < 60; i++) {
  await page.evaluate(() => window.__testMoveShopAvatarWithCollision(0.1, 0));
  await page.waitForTimeout(40);
  heights.push((await page.evaluate(() => window.__testShopAvatarPosition())).z);
}
await page.waitForTimeout(800);
const finalPos = await page.evaluate(() => window.__testShopAvatarPosition());
heights.push(finalPos.z);
const drops = heights.slice(1).map((h, i) => heights[i] - h);
const biggestDrop = Math.max(...drops);
const fellInFrames = heights.filter((h) => h < treeTopZ - 0.05 && h > finalPos.z + 0.05).length;
console.log('heights:', heights.map((h) => h.toFixed(2)).join(' '));
console.log('tree top z:', treeTopZ, 'final z:', finalPos.z, 'largest single-sample drop:', biggestDrop, 'samples in mid-air below the top:', fellInFrames);

const pass =
  Math.abs(positionBeforeMove.z - treeTopZ) < 0.001 &&
  finalPos.z < treeTopZ * 0.3 && // fell most of the way down, to the ground
  Math.abs(heights[heights.length - 1] - heights[heights.length - 2]) < 1e-3 && // and came to rest
  fellInFrames >= 1 &&
  heights.every((h) => h <= treeTopZ + 0.001) &&
  errors.length === 0;
await finish(browser, {
  pass,
  label: '#5754: walking off a product falls to the ground under gravity, not in the air at the landing height',
  errors,
});
