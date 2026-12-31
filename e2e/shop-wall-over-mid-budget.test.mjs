// #5251 (found walking the owner's 829-brick wall after #5738): a wall whose middle versions do not fit the middle
// version's triangle budget. Cut whole, as that budget was first built, such a wall stayed on its far version from
// the size where far stops reading right (bricks 14 px tall, 21 m off for the live brick) to the ring at 10 m, and
// then 716 of 829 bricks changed in one frame: they were well past their size, so none could wait for a fade.
// The budget cuts such a wall from its far end instead, and a change that cannot wait is served before one that can.
// Here: 400 loose balls 0.35 m across (outside the ring they want their middle version), the budget lowered by a test
// hook to 0.7 of what their middle versions cost, and the wall walked in from 40 m to 2 m at running speed, one
// position per frame. It asserts that
// most of the wall is off the far version before the ring, and that next to none of it changes in one frame.
// Sibling of shop-wall-walk-continuous (the wall that fits its budget), whose set-up this shares.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, ensureAdminSession, finish, shopStickBox } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// #3416: the bricks are a dense-enough sphere to have mid and far versions (the
// repo's crate.glb is already cheap and has none), so the one-decision rule is
// exercised on real tiers. Node has no FileReader; GLTFExporter's binary path uses it.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((buf) => {
      this.result = buf;
      this.onloadend?.();
    });
  }
};
const denseScene = new THREE.Scene();
denseScene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), new THREE.MeshStandardMaterial({ color: '#c0392b' })));
const denseBuffer = Buffer.from(await new GLTFExporter().parseAsync(denseScene, { binary: true }));

const LABEL = 'Wall Over Budget Tester';
const PRODUCT_COUNT = 1;
const PER_PRODUCT = 400; // past what the fades take at once (about 130 of this sphere) and the full budget (about 265)
const WALL_LOCAL_Y = -10;
const COLUMNS = 80; // five courses of 80, 0.3 m apart: 24 m long, 1.75 m tall

async function adminFetch(pathAndQuery, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${pathAndQuery}`, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...options.headers },
  });
  return { response, body: await response.json() };
}

// Shop mode clamps the avatar to the world's gapless coverage, so grow the world
// and blanket it with one big filler landlet (see shop-middle-lod-band.test.mjs).
async function ensureRoomToWander() {
  const cookie = await ensureAdminSession();
  const worldPatch = await adminFetch('/world', cookie, { method: 'PATCH', body: JSON.stringify({ radiusM: 200 }) });
  if (worldPatch.response.status !== 200) throw new Error(`world radius patch failed -- ${JSON.stringify(worldPatch.body)}`);
  const filler = await adminFetch('/landlets', cookie, {
    method: 'POST',
    body: JSON.stringify({
      landletId: `e2e-bundle-lod-filler-${crypto.randomUUID()}`, name: 'Bundle LOD Suite Coverage Filler',
      areaM2: 300 * 300, centerX: 0, centerY: 0, status: 'generating',
    }),
  });
  if (filler.response.status !== 201) throw new Error(`filler landlet create failed -- ${JSON.stringify(filler.body)}`);
}
await ensureRoomToWander();

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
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
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: sellerMeBody } = await pageFetchJson('/api/sellers/me');
const sellerId = sellerMeBody.seller.sellerId;

const modelBytes = denseBuffer;
const modelForm = new FormData();
modelForm.append('file', new Blob([modelBytes], { type: 'model/gltf-binary' }), 'bundle-lod-sphere.glb');
const modelUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: modelForm });
const modelUpload = await modelUploadRes.json();
if (modelUploadRes.status !== 200 && modelUploadRes.status !== 201) throw new Error(`model upload failed: ${JSON.stringify(modelUpload)}`);

const cookies = await page.context().cookies();
const sessionCookie = cookies.find((c) => c.name === 'hh_session');
const cookieHeader = sessionCookie ? `hh_session=${sessionCookie.value}` : '';
const templates = [];
for (let p = 0; p < PRODUCT_COUNT; p++) {
  const res = await fetch(`${BASE_URL}/api/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieHeader },
    body: JSON.stringify({
      name: `Bundle LOD Brick ${p} ${crypto.randomUUID().slice(0, 8)}`, category: 'placeholder', color: '#8899aa',
      dimensions: { width: 0.35, depth: 0.35, height: 0.35 },
      sellerId, modelUrl: modelUpload.modelUrl, modelSizeBytes: modelUpload.sizeBytes, priceCents: 500,
    }),
  });
  const body = await res.json();
  if (res.status !== 200 && res.status !== 201) throw new Error(`template ${p} create failed: ${JSON.stringify(body)}`);
  templates.push(body.template);
}

const { body: buildersBody } = await pageFetchJson('/api/builders');
const me = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${me.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];

const memberIds = [];
const memberInstances = [];
for (let i = 0; i < PRODUCT_COUNT * PER_PRODUCT; i++) {
  const instanceId = `bundle-lod-${crypto.randomUUID()}`;
  memberIds.push(instanceId);
  memberInstances.push({
    instanceId, landletId: landlet.landletId, templateId: templates[i % PRODUCT_COUNT].templateId,
    x: ((i % COLUMNS) - (COLUMNS - 1) / 2) * 0.3, y: WALL_LOCAL_Y, z: Math.floor(i / COLUMNS) * 0.35,
  });
}
// The endpoint takes up to 100 placements a request.
let created = { status: 200 };
for (let from = 0; from < memberInstances.length && created.status < 300; from += 100) {
  created = await pageFetchJson('/api/instances/batch', json({ instances: memberInstances.slice(from, from + 100) }));
}
console.log('seeded the 400-member loose wall (should be 2xx):', created.status);

const wallWorldX = landlet.center.x;
const wallWorldY = landlet.center.y + WALL_LOCAL_Y;
// Stand off the wall along +Y (away from the landlet), so the wall is a row
// seen side-on and the distance from every member is about the stated one.
async function standAt(distanceM) {
  await page.evaluate(([x, y]) => {
    window.__testTeleportShopAvatar(x, y, 0);
    window.__testForceShopProximityCheck();
  }, [wallWorldX, wallWorldY - distanceM]);
  await page.waitForTimeout(250);
}

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 10000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
// Stop the spawn orbit so the teleports stick (same gesture the sibling LOD e2es use).
const joystick = await shopStickBox(page);
const jx = joystick.x + joystick.width / 2;
const jy = joystick.y + joystick.height / 2;
await page.mouse.move(jx, jy);
await page.mouse.down();
await page.mouse.move(jx + 25, jy, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

await standAt(25);
let loaded = false;
for (let attempt = 0; attempt < 240 && !loaded; attempt++) {
  const counts = await page.evaluate(() => window.__testShopBatchTierCounts());
  loaded = counts.full + counts.mid + counts.far >= PER_PRODUCT * PRODUCT_COUNT;
  if (!loaded) await page.waitForTimeout(250);
}
console.log('the whole wall is in the books:', loaded);
const TOTAL = PER_PRODUCT * PRODUCT_COUNT;
const RUN_M_S = 4.4704;
const MAX_FRAME_S = 1 / 30; // a walker takes at most a 30 fps device's step per frame (see the sibling test)
const NEAR_M = 2;
const settle = async (want) => {
  for (let attempt = 0; attempt < 240; attempt++) {
    const state = await page.evaluate(() => ({ ...window.__testShopBatchTierCounts(), inFlight: window.__testShopBatchCrossfades().inFlight }));
    if (state.full + state.mid + state.far >= TOTAL && state.inFlight === 0 && (!want || want(state))) return state;
    await page.waitForTimeout(250);
  }
  return page.evaluate(() => window.__testShopBatchTierCounts());
};

// 15 m off the whole wall wants its middle version (29 px a ball, outside the ring), and with the real budget has it.
await standAt(15);
const at15 = await settle((state) => state.mid >= TOTAL);
console.log('15 m off, with the real budget (all on the middle version):', JSON.stringify(at15));
await page.evaluate(() => window.__testShopSetTiers()); // switch the read-out on
await page.waitForTimeout(300);

// What the wall's middle versions cost is not known here, so find it: the highest budget that still cuts any of it
// (a wall already on its middle version is kept whole up to a tenth over, so that budget is about its cost less a
// tenth). Then hold the budget at 0.7 of what the wall costs: about three balls in ten do not fit.
const cutShare = async () => {
  const sets = await page.evaluate(() => window.__testShopSetTiers());
  return sets.reduce((sum, set) => sum + (set.reasons?.['mid triangle budget'] ?? 0), 0) / TOTAL;
};
let lowCap = 0; // cuts
let highCap = 1_200_000; // does not
for (let step = 0; step < 12; step++) {
  const tryCap = Math.round((lowCap + highCap) / 2);
  await page.evaluate((cap) => { window.__testSetShopMidTriangleCap(cap); window.__testForceShopProximityCheck(); }, tryCap);
  await page.waitForTimeout(300);
  if ((await cutShare()) > 0) lowCap = tryCap; else highCap = tryCap;
}
const wallMidTriangles = highCap * 1.1;
const tightCap = Math.round(wallMidTriangles * 0.7);
await page.evaluate((cap) => { window.__testSetShopMidTriangleCap(cap); window.__testForceShopProximityCheck(); }, tightCap);
await page.waitForTimeout(600);
const tightShare = await cutShare();
console.log(`the wall's middle versions cost about ${Math.round(wallMidTriangles)} triangles; a budget of ${tightCap} cuts ${(tightShare * 100).toFixed(0)}% of it at 15 m`);

// From 60 m, where the whole wall is on its far version by size, to 40 m, and walk in.
await standAt(60);
// The view faces the wall for the walk in (yaw 0 faces +y, where the wall stands from here), level. It used to be left wherever the
// arrival had it, a random way each run, and the size read-out at the end counts what is IN VIEW: about one run in four had no ball
// in view and failed on that count alone (first attempt of a shard on #6074, and one of four local runs).
await page.evaluate(() => { window.__testSetShopYaw(0); window.__testSetShopPitch(0); });
const at40 = await settle((state) => state.far >= TOTAL);
console.log('60 m off (all on the far version):', JSON.stringify(at40));
const rows = await page.evaluate(([x, y0, farM, nearM, speed, maxFrameS]) => new Promise((resolve) => {
  const out = [];
  let d = farM;
  let last = performance.now();
  const hardSwapsStart = window.__testShopBatchCrossfades().hardSwaps;
  const tick = (now) => {
    const dt = Math.min((now - last) / 1000, maxFrameS);
    last = now;
    d = Math.max(nearM, d - speed * dt);
    window.__testTeleportShopAvatar(x, y0 - d, 0);
    const fades = window.__testShopBatchCrossfades();
    out.push({ t: now, d, ...window.__testShopBatchTierCounts(), viol: window.__testShopBatchOrderViolations(), inFlight: fades.inFlight, hard: fades.hardSwaps - hardSwapsStart });
    if (d <= nearM) return resolve(out);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), [wallWorldX, wallWorldY, 40, NEAR_M, RUN_M_S, MAX_FRAME_S]);
const reasons = await page.evaluate(() => window.__testShopBatchCrossfades().hardSwapReasons);
// #5845: how large on screen the balls drawn in each version are at the end of the walk, with the tight budget still in force (the
// figure a live walk reads with the `fades` step: a budget can leave something on a cheaper version at a size it would not choose).
const sizesAtEnd = await page.evaluate(() => window.__testShopBatchTierSizes());
await page.evaluate(() => { window.__testSetShopMidTriangleCap(null); window.__testForceShopProximityCheck(); });

const hard = rows.length ? rows[rows.length - 1].hard : -1;
// Past the size where the wall leaves the far version and before the ring: most of it is on the middle version.
const beforeRing = rows.filter((r) => r.d <= 14 && r.d >= 11);
const leastOffFar = beforeRing.length ? Math.min(...beforeRing.map((r) => r.mid + r.full)) : -1;
// A ball on a worse version than one farther away, for how long (a fade is 400 ms; see the sibling for the measure).
let orderMs = 0;
for (let i = 0; i + 1 < rows.length; i++) if (rows[i].viol > 0) orderMs += rows[i + 1].t - rows[i].t;
const walkMs = rows.length ? rows[rows.length - 1].t - rows[0].t : 0;
console.log(`frames sampled over the walk in: ${rows.length} in ${Math.round(walkMs)} ms (${(rows.length / (walkMs / 1000)).toFixed(1)} fps, software GL)`);
// 'NOTE: ' lines are shown under a PASS too (e2e/run-all.mjs), so a green run still says how close it was.
console.log(`NOTE: balls that changed version in one frame: ${hard} ${JSON.stringify(reasons)}; budget ${tightCap} cut ${(tightShare * 100).toFixed(0)}%`);
console.log(`NOTE: between 14 m and 11 m at least ${leastOffFar} of ${TOTAL} were off the far version; out of order for ${Math.round(orderMs)} ms`);
for (let i = 0; i < rows.length; i += 10) {
  const r = rows[i];
  console.log(`  in ${r.d.toFixed(1).padStart(5)} m  full ${r.full} mid ${r.mid} far ${r.far}  fades ${r.inFlight}  hard ${r.hard}  order ${r.viol}`);
}

// Bounds. One-frame changes: the aim is 0; cut whole (the first rule) about 270 of these 400 changed in one frame at
// the ring, and cut from the far end without the serving order the cut share did. Off the far version before the
// ring: at least half the wall less the cut's slack; cut whole it was 0.
console.log(`NOTE: sizes on screen at the end of the walk, in view: ${JSON.stringify(sizesAtEnd?.inView)}`);
const drawnInAll = sizesAtEnd ? sizesAtEnd.all.far.count + sizesAtEnd.all.mid.count + sizesAtEnd.all.full.count : -1;
const sizesRead = drawnInAll === TOTAL && sizesAtEnd.inView.far.count + sizesAtEnd.inView.mid.count + sizesAtEnd.inView.full.count > 0
  && ['far', 'mid', 'full'].every((tier) => sizesAtEnd.all[tier].count === 0 || Number.isFinite(sizesAtEnd.all[tier].pxMax));
console.log('the size read-out counts every drawn ball and gives a largest size for each version that is shown (should be true):', sizesRead, drawnInAll);
const MAX_HARD_SWAPS = Number(process.env.WALK_MAX_HARD_SWAPS ?? 40);
const MIN_OFF_FAR = Math.floor(TOTAL * 0.45);
const MAX_ORDER_MS = 3000;
const last = rows[rows.length - 1];
const pass = !!landlet && created.status < 300 && loaded && tightShare > 0 && rows.length > 30 && at15.mid >= TOTAL && at40.far >= TOTAL
  && hard >= 0 && hard <= MAX_HARD_SWAPS && leastOffFar >= MIN_OFF_FAR && orderMs <= MAX_ORDER_MS
  && last.far === 0 && last.full + last.mid === TOTAL && sizesRead && errors.length === 0;
await finish(browser, { pass, label: '#5251: a wall over the middle version\'s budget is cut from its far end and walked in without bricks changing in one frame', errors });
