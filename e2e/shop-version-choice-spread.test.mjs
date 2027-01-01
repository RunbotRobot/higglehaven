// #6063 (leaf 3): the version choice reads every placement and then budgets them. On a big lándlet the reading is spread
// over several frames (a piece a frame) so that the 0.4 s tick is not one long frame; a pass that fits in one piece runs
// as it always did. This walks the spread path, which a test world never reaches by size alone: with each piece given no
// time at all (window.__testSetShopLodSliceMs(0)) a wall of 600 placements takes several frames a pass.
//
// It checks that passes spread over frames end at the same versions, placement by placement, as a pass run whole in one
// go from the same spot; that such a pass runs its budgets and its changes each in a frame of their own (#6081); that they do make changes (walking away, everything steps down); and that walking out of range
// while a pass is in flight throws nothing.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { launchPage, chooseIdentity, claimLandlet, ensureAdminSession, finish, shopStickBox } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const LABEL = 'Spread Pass Tester';
const COUNT = 600;

// Node has no FileReader: GLTFExporter's binary path uses it.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((buf) => { this.result = buf; this.onloadend?.(); });
  }
};
const denseScene = new THREE.Scene();
denseScene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 24, 24), new THREE.MeshStandardMaterial({ color: '#c0392b' })));
const denseBuffer = Buffer.from(await new GLTFExporter().parseAsync(denseScene, { binary: true }));

async function adminFetch(pathAndQuery, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${pathAndQuery}`, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...options.headers },
  });
  return { response, body: await response.json() };
}

// Shop mode clamps its camera to the world's size: the world must be big enough to stand 30 m from the wall.
const adminCookie = await ensureAdminSession();
const worldPatch = await adminFetch('/world', adminCookie, { method: 'PATCH', body: JSON.stringify({ radiusM: 200 }) });
if (worldPatch.response.status !== 200) throw new Error(`world radius patch failed: ${JSON.stringify(worldPatch.body)}`);
const filler = await adminFetch('/landlets', adminCookie, {
  method: 'POST',
  body: JSON.stringify({ landletId: `e2e-spread-pass-filler-${crypto.randomUUID()}`, name: 'Spread Pass Coverage Filler', areaM2: 300 * 300, centerX: 0, centerY: 0, status: 'generating' }),
});
if (filler.response.status !== 201) throw new Error(`filler landlet create failed: ${JSON.stringify(filler.body)}`);

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

async function pageFetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }, [pathAndQuery, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: sellerMeBody } = await pageFetchJson('/api/sellers/me');
const modelForm = new FormData();
modelForm.append('file', new Blob([denseBuffer], { type: 'model/gltf-binary' }), 'spread-pass-sphere.glb');
const modelUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: modelForm });
const modelUpload = await modelUploadRes.json();
if (modelUploadRes.status !== 200 && modelUploadRes.status !== 201) throw new Error(`model upload failed (${modelUploadRes.status}): ${JSON.stringify(modelUpload)}`);
const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'hh_session');
const templateRes = await fetch(`${BASE_URL}/api/catalog`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: sessionCookie ? `hh_session=${sessionCookie.value}` : '' },
  body: JSON.stringify({
    name: 'Spread Pass Sphere', category: 'placeholder', color: '#8899aa',
    dimensions: { width: 0.4, depth: 0.4, height: 0.4 },
    sellerId: sellerMeBody.seller.sellerId, modelUrl: modelUpload.modelUrl, modelSizeBytes: modelUpload.sizeBytes, priceCents: 500,
  }),
});
const templateBody = await templateRes.json();
if (templateRes.status !== 200 && templateRes.status !== 201) throw new Error(`catalog template create failed (${templateRes.status}): ${JSON.stringify(templateBody)}`);
const templateId = templateBody.template.templateId;

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];

// A wall 30 wide and 20 deep of 0.4 m spheres, 0.5 m apart, centred on the landlet.
const instances = Array.from({ length: COUNT }, (_, i) => ({
  instanceId: `spread-pass-${i}`,
  landletId: landlet.landletId,
  templateId,
  x: -7.25 + (i % 30) * 0.5,
  y: -4.75 + Math.floor(i / 30) * 0.5,
}));
const statuses = [];
for (let i = 0; i < COUNT; i += 100) {
  statuses.push((await pageFetchJson('/api/instances/batch', json({ instances: instances.slice(i, i + 100) }))).status);
}
console.log(`seeded ${COUNT} placements (all 201):`, statuses.every((s) => s === 201), statuses.join(' '));

await page.reload();
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 30000 });
await page.waitForTimeout(1000);

const joystickBox = await shopStickBox(page);
const joystickX = joystickBox.x + joystickBox.width / 2;
const joystickY = joystickBox.y + joystickBox.height / 2;
await page.mouse.move(joystickX, joystickY);
await page.mouse.down();
await page.mouse.move(joystickX + 25, joystickY, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

const cx = landlet.center.x;
const cy = landlet.center.y;
const awayDist = Math.hypot(cx, cy);
const awayX = awayDist > 1 ? -cx / awayDist : 1;
const awayY = awayDist > 1 ? -cy / awayDist : 0;
const at = (back) => [cx + awayX * back, cy + awayY * back];
const teleport = (point, force) => page.evaluate(([x, y, f]) => {
  window.__testTeleportShopAvatar(x, y, 0);
  if (f) window.__testForceShopProximityCheck();
}, [...point, force]);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const stats = () => page.evaluate(() => window.__testShopDrawStats());
const versions = () => page.evaluate((n) => Array.from({ length: n }, (_, i) => window.__testShopInstanceTier(`spread-pass-${i}`)), COUNT);
const passes = () => page.evaluate(() => window.__testShopLodPass());
const differing = (a, b) => a.filter((v, i) => v !== b[i]).length;
// The versions as they stand once passes have stopped changing them: two passes have made their changes since the versions
// last differed, and nothing is fading. (It was "two reads the same, a second apart". On a runner that draws a frame every
// 0.6 to 0.7 s a spread pass takes several seconds, so two such reads fell between two passes: with 20 of 600 placements
// still waiting for their change, the whole pass that followed changed them and the comparison failed, 1 run in 3 of
// #6082's stability job.)
async function settled(label) {
  const state = () => page.evaluate(() => ({ done: window.__testShopLodPass().done, fading: window.__testShopBatchCrossfades().inFlight }));
  let before = await versions();
  let since = (await state()).done;
  for (let i = 0; i < 240; i++) {
    await page.waitForTimeout(500);
    const now = await versions();
    const { done, fading } = await state();
    if (differing(before, now) !== 0) { before = now; since = done; continue; }
    if (done >= since + 2 && fading === 0) return now;
  }
  check(false, `${label}: the versions never came to rest`);
  return before;
}
const count = (list) => list.reduce((sums, v) => { sums[v] = (sums[v] ?? 0) + 1; return sums; }, {});

// The wall is there, seen from 26 m, with whole passes (the real piece length; this wall fits in one piece).
await teleport(at(26), true);
await page.waitForFunction((n) => { window.__testForceShopProximityCheck(); return window.__testShopDrawStats().batchedPlacements === n; }, COUNT, { timeout: 180000, polling: 500 });
await settled('from 26 m, whole passes');
const startPasses = await passes();
// (A pass can be spread even at the real piece length while the wall is still arriving on a slow machine: one was here once.)
console.log('NOTE: passes spread while the wall arrived, at the real piece length:', JSON.stringify(startPasses));

// From here every piece has no time: a pass is spread over several frames.
await page.evaluate(() => window.__testSetShopLodSliceMs(0));

// Beside the wall, on the frame loop's own ticks (nothing forced).
await teleport([cx, cy], false);
await page.waitForFunction((was) => window.__testShopLodPass().spread >= was + 3, startPasses.spread, { timeout: 60000 });
const nearSpread = await settled('beside the wall, spread passes');
// #6081: a spread pass keeps its three parts in three frames: the frame that finished the reading ran no budgets, and the
// frame that ran the budgets made no changes. Read on the pass that ended last (frame times, ms).
{
  const { ends } = await passes();
  console.log('NOTE: the last spread pass finished its reading, ran its budgets and made its changes at:', JSON.stringify(ends));
  check(!!ends && ends.builtAtMs < ends.budgetsAtMs && ends.budgetsAtMs < ends.changesAtMs, `the reading's last piece, the budgets and the changes ran in three different frames (${JSON.stringify(ends)})`);
}
await page.evaluate(() => window.__testForceShopProximityCheck()); // one pass, whole, from the same spot
await page.waitForTimeout(800);
const nearWhole = await versions();
console.log('NOTE: beside the wall, spread passes:', JSON.stringify(count(nearSpread)), '| then one whole pass:', JSON.stringify(count(nearWhole)), '| passes spread so far:', JSON.stringify(await passes()));
check((count(nearSpread).full ?? 0) > 0, `beside the wall the spread passes brought placements to the full model (${JSON.stringify(count(nearSpread))})`);
check(differing(nearSpread, nearWhole) === 0, `a whole pass from the same spot changes nothing the spread passes decided (${differing(nearSpread, nearWhole)} of ${COUNT} differ)`);

// Walking away: the spread passes step everything down again.
await teleport(at(26), false);
await page.waitForFunction((n) => Array.from({ length: n }, (_, i) => window.__testShopInstanceTier(`spread-pass-${i}`)).every((v) => v !== 'full'), COUNT, { timeout: 60000, polling: 500 }).catch(() => {});
const farSpread = await settled('from 26 m, spread passes');
await page.evaluate(() => window.__testForceShopProximityCheck());
await page.waitForTimeout(800);
const farWhole = await versions();
console.log('NOTE: from 26 m, spread passes:', JSON.stringify(count(farSpread)), '| then one whole pass:', JSON.stringify(count(farWhole)));
check((count(farSpread).full ?? 0) === 0, `from 26 m nothing is left on the full model (${JSON.stringify(count(farSpread))})`);
check(differing(farSpread, farWhole) === 0, `and again a whole pass changes nothing (${differing(farSpread, farWhole)} of ${COUNT} differ)`);
const afterStats = await stats();
check(afterStats.batchedPlacements === COUNT, `every placement is still drawn from a batch (${afterStats.batchedPlacements})`);
// #6083: the attention test takes a placement to stand at its lándlet's place plus its own. These 600 are drawn from
// batches, so each is a handle under its lándlet's holder: the other kind of placement from a lone model's.
const placeGap = await page.evaluate(() => window.__testShopPlacementPlaceGap());
check(placeGap.count >= COUNT && placeGap.worstM < 1e-6, `every batched placement's world position is its lándlet's place plus its own (${JSON.stringify(placeGap)})`);

// Out of range while a pass is in flight: the lándlet unloads under it. Seeing the pass in flight and sending the avatar
// away happen in one step inside the page, on the frame that shows it: read in one call and acted on in the next, the
// pass had finished in between on two CI runs of three.
await teleport([cx, cy], false);
const inFlight = await page.evaluate(([x, y]) => new Promise((resolve) => {
  const until = performance.now() + 30000;
  const look = () => {
    if (window.__testShopLodPass().inFlight) {
      window.__testTeleportShopAvatar(x, y, 0);
      resolve(true);
    } else if (performance.now() > until) {
      window.__testTeleportShopAvatar(x, y, 0);
      resolve(false);
    } else {
      requestAnimationFrame(look);
    }
  };
  look();
}), at(130));
await page.waitForFunction(() => window.__testShopLoadedInstanceCount() === 0, null, { timeout: 60000 });
await page.waitForTimeout(1500);
const endPasses = await passes();
console.log('NOTE: a pass was in flight when the avatar left:', inFlight, '| at the end:', JSON.stringify(endPasses));
check(inFlight, 'a pass was in flight when the avatar was sent out of range');
check(endPasses.inFlight === false, 'and none is left in flight once the lándlet has unloaded');
check(endPasses.spread >= startPasses.spread + 6, `passes were spread over frames throughout (${endPasses.spread})`);
await page.evaluate(() => window.__testSetShopLodSliceMs());

check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
await finish(browser, {
  pass,
  label: '#6063: a version choice spread over frames ends where a whole one does, makes its changes, and survives an unload',
  errors,
});
