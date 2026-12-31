// #5754 ("One event in the world looks the same to everyone who sees it"): a person who walks off the edge of a product
// falls from the edge under gravity. To someone watching, their avatar used to be drawn on a straight line between two
// reports of where they stood (one a second), so it sank through the product while it was still over it. Now the avatar
// a watcher sees stands on what is under the spot it is drawn at.
//
// Two real sessions, the set-up of e2e/shop-walk-off-product-falls.test.mjs for the walker (a real placed tree, the
// avatar put on its top, walked off with the real per-frame move) and of e2e/shop-avatar-crowding-barrier.test.mjs for
// the second person. The watcher records, every frame, where it draws the walker.
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const WALKER = 'Falling Walker';
const WATCHER = 'Falling Watcher';

const walkerSession = await launchPage({ promptAnswer: WALKER });
const watcherSession = await launchPage({ promptAnswer: WATCHER });
const walker = walkerSession.page;
const watcher = watcherSession.page;

async function fetchJson(page, path, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [path, options]);
}

// The walker claims a lándlet and places a Tree on it (placeholder-tree: no model file, so it is a plain box at once).
await chooseIdentity(walker, { mode: 'build', label: WALKER, isNew: true });
await claimLandlet(walker);
const walkerBuilder = (await fetchJson(walker, '/api/builders/me')).body.builder;
await walker.click('#add-item-btn');
await walker.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await walker.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await walker.waitForTimeout(300);
await walker.mouse.click(210, 400);
await walker.waitForTimeout(800);

const { landlets } = (await fetchJson(walker, '/api/landlets?limit=100')).body;
const landlet = landlets.find((l) => l.ownerBuilderId);
const { instances } = (await fetchJson(walker, `/api/instances?landletId=${landlet.landletId}`)).body;
const tree = instances.find((i) => i.templateId === 'placeholder-tree');
const { template: treeTemplate } = (await fetchJson(walker, '/api/catalog/placeholder-tree')).body;
const treeX = landlet.center.x + tree.x;
const treeY = landlet.center.y + tree.y;
const treeTopZ = treeTemplate.dimensions.height;
const treeHalf = Math.min(treeTemplate.dimensions.width, treeTemplate.dimensions.depth) / 2;
console.log('tree at', treeX, treeY, 'top', treeTopZ, 'half-width', treeHalf);

// The watcher: a second account, landed, standing on the ground a few metres to the side of where the walker will go.
await chooseIdentity(watcher, { mode: 'build', label: WATCHER, isNew: true });
await watcher.reload({ waitUntil: 'networkidle' });
await watcher.waitForSelector('body.shop-ready', { timeout: 15000 });
await watcher.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
await watcher.evaluate(() => window.__testToggleShopFlight());
await watcher.waitForTimeout(2500); // past the landing: now on the ground
await watcher.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y);
  window.__testForceShopProximityCheck();
}, [treeX + 3, treeY + 5]);

// The walker, in Shop, put on the tree's top.
await chooseIdentity(walker, { mode: 'shop', label: WALKER, isNew: false });
await walker.waitForSelector('body.shop-ready', { timeout: 10000 });
await walker.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
const stick = await shopStickBox(walker);
const stickX = stick.x + stick.width / 2;
const stickY = stick.y + stick.height / 2;
await walker.mouse.move(stickX, stickY);
await walker.mouse.down();
await walker.mouse.move(stickX + 25, stickY, { steps: 5 });
await walker.waitForTimeout(100);
await walker.mouse.up();
await walker.waitForTimeout(100);
await walker.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y);
  window.__testForceShopProximityCheck();
}, [landlet.center.x, landlet.center.y]);
await walker.waitForTimeout(500);
await walker.evaluate(([x, y, z]) => {
  window.__testTeleportShopAvatar(x, y, z);
  window.__testForceShopProximityCheck();
}, [treeX, treeY, treeTopZ]);
const onTop = await walker.evaluate(() => window.__testShopAvatarPosition());

// The watcher sees the walker standing on the tree's top (the tree is loaded for the watcher too: it stands 6 m away).
await watcher.evaluate(() => window.__testForceShopProximityCheck());
const seenOnTop = await watcher.waitForFunction(([id, top]) => {
  const drawn = window.__testShopOtherAvatarDrawn?.(id);
  return drawn && Math.abs(drawn.z - top) < 0.02 && Math.abs(drawn.reportedZ - top) < 0.02;
}, [walkerBuilder.builderId, onTop.z], { timeout: 30000 }).then(() => true).catch(() => false);
console.log('the watcher draws the walker on the tree top:', seenOnTop, await watcher.evaluate((id) => window.__testShopOtherAvatarDrawn?.(id), walkerBuilder.builderId));

// From here the watcher records where it draws the walker, every frame.
await watcher.evaluate((id) => {
  window.__seen = [];
  const tick = () => {
    const drawn = window.__testShopOtherAvatarDrawn(id);
    if (drawn) window.__seen.push({ ms: performance.now(), ...drawn });
    window.__seenFrame = requestAnimationFrame(tick);
  };
  tick();
}, walkerBuilder.builderId);

// The walker walks off the +x edge and well clear of it, with the real per-frame move, and comes to rest on the ground.
for (let i = 0; i < 50; i++) {
  await walker.evaluate(() => window.__testMoveShopAvatarWithCollision(0.1, 0));
  await walker.waitForTimeout(40);
}
await walker.waitForTimeout(1000);
const atRest = await walker.evaluate(() => window.__testShopAvatarPosition());
console.log('the walker came to rest at', atRest);

// The watcher catches up: it draws a person about a second behind where they are.
await watcher.waitForFunction(([id, z]) => {
  const drawn = window.__testShopOtherAvatarDrawn?.(id);
  return drawn && Math.abs(drawn.z - z) < 0.02;
}, [walkerBuilder.builderId, atRest.z], { timeout: 15000 }).catch(() => {});
await watcher.waitForTimeout(500);
const seen = await watcher.evaluate(() => { cancelAnimationFrame(window.__seenFrame); return window.__seen; });

// Read what was drawn.
const overTheTop = seen.filter((s) => Math.abs(s.x - treeX) < treeHalf - 0.1 && Math.abs(s.y - treeY) < treeHalf - 0.1);
const lowestOverTheTop = Math.min(...overTheTop.map((s) => s.z));
const firstBelow = seen.findIndex((s) => s.z < onTop.z - 0.05);
const fall = firstBelow < 0 ? [] : seen.slice(firstBelow);
const rises = fall.slice(1).map((s, i) => s.z - fall[i].z);
const biggestRise = rises.length ? Math.max(...rises) : 0;
const lowest = Math.min(...seen.map((s) => s.z));
const last = seen[seen.length - 1];
const fallMs = (() => {
  const landed = fall.findIndex((s) => s.z < atRest.z + 0.05);
  return landed < 0 ? null : fall[landed].ms - fall[0].ms;
})();
console.log(`NOTE: frames recorded ${seen.length}; drawn over the tree's top in ${overTheTop.length} of them, lowest there ${lowestOverTheTop.toFixed(3)} (top ${onTop.z.toFixed(3)}); the fall as drawn took ${fallMs === null ? 'no landing seen' : `${Math.round(fallMs)} ms`}; lowest drawn ${lowest.toFixed(3)}, at rest ${last?.z.toFixed(3)} (the walker's own ${atRest.z.toFixed(3)}); largest rise during the fall ${biggestRise.toFixed(4)}`);

// The heights drawn from just before the fall, one every tenth of a second, with the height last reported beside each.
const series = [];
if (fall.length) {
  const t0 = fall[0].ms - 300;
  let next = t0;
  for (const s of seen) {
    if (s.ms < next) continue;
    series.push(`${((s.ms - t0) / 1000).toFixed(1)}s ${s.z.toFixed(2)} (${s.reportedZ.toFixed(2)})`);
    next = s.ms + 100;
  }
}
console.log(`NOTE: drawn height each tenth of a second (reported): ${series.slice(0, 40).join(' | ')}`);

const errors = [...walkerSession.errors, ...watcherSession.errors];
const pass =
  seenOnTop &&
  Math.abs(onTop.z - treeTopZ) < 0.5 && // the walker really stood on the top (its z carries the ground's own height)
  atRest.z < onTop.z - treeTopZ * 0.7 && // and really fell to the ground
  overTheTop.length >= 3 && // the watcher drew it over the top for some frames after the walk began
  lowestOverTheTop >= onTop.z - 0.02 && // and never sinking into the tree while over it (a straight line sank a quarter of a metre)
  fall.length >= 3 && // the fall was drawn over several frames, not as one jump
  fallMs !== null && fallMs < 1500 && // in about the time a fall takes (0.9 s from 4 m), not hanging in the air half way until the next report
  biggestRise <= 0.001 && // it never went back up on the way down
  lowest >= atRest.z - 0.02 && // nor through the ground
  !!last && Math.abs(last.z - atRest.z) < 0.02 && // and ended where the walker is
  errors.length === 0;

await watcherSession.browser.close();
await finish(walkerSession.browser, {
  pass,
  label: '#5754: a watcher sees a person who walks off a product stay on its top to the edge, then fall to the ground',
  errors,
});
