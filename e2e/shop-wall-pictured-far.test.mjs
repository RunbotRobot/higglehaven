// #5845 (the owner's recording, 2026-12-26: one wall in two versions, with an edge that moved as they walked). The members of
// a set were sent to the middle version from 14 px up, because a far version used to be an outline in one colour (#4113); on
// a lot several times over the middle version's triangle budget that put the budget, not distance, in charge of where the
// wall changed. A far version made since #5747 carries a small picture of each of its model's sides, and a set whose far
// versions all carry it is judged at the sizes a lone product is (src/shop/lodTier.js nextSetTier, src/shop/farPicture.js).
// Here: 1,200 textured balls in six sets (the browser builds their versions, so each far version carries its picture), the
// middle budget held at about a fifth of what the wall's middle versions cost. With the rule off (a page hook) the wall at
// 25 m is split between the middle and far versions, with balls on a worse version than farther ones; with it on the whole
// wall is on its far version, in order, and stays so all the way in to the ring.
// Sibling of shop-wall-many-sets-walk (plain balls, whose far versions carry no picture and keep the cautious sizes).
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import path from 'node:path';
import zlib from 'node:zlib';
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
denseScene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), new THREE.MeshStandardMaterial({ color: '#ffffff' })));
const plainBuffer = Buffer.from(await new GLTFExporter().parseAsync(denseScene, { binary: true }));

// A far version carries its sides' picture only for a textured model, and node cannot encode a texture through the exporter
// (no canvas), so the picture is put into the exported file by hand: a 16 x 16 speckled orange PNG as the base colour.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function pngOf(size, rgbAt) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.set(rgbAt(x, y), y * (size * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2; // 8 bits a channel, RGB
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function withBaseColourTexture(glb, png) {
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const binStart = 20 + jsonLength + 8;
  const bin = glb.subarray(binStart, binStart + glb.readUInt32LE(20 + jsonLength));
  const pad4 = (n) => (4 - (n % 4)) % 4;
  const binOut = Buffer.concat([bin, Buffer.alloc(pad4(bin.length)), png, Buffer.alloc(pad4(png.length))]);
  gltf.bufferViews.push({ buffer: 0, byteOffset: bin.length + pad4(bin.length), byteLength: png.length });
  gltf.images = [{ bufferView: gltf.bufferViews.length - 1, mimeType: 'image/png' }];
  gltf.textures = [{ source: 0 }];
  gltf.materials[0].pbrMetallicRoughness = { ...(gltf.materials[0].pbrMetallicRoughness || {}), baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 } };
  gltf.buffers[0].byteLength = binOut.length;
  let json = Buffer.from(JSON.stringify(gltf), 'utf8');
  json = Buffer.concat([json, Buffer.alloc(pad4(json.length), 0x20)]);
  const out = Buffer.alloc(12 + 8 + json.length + 8 + binOut.length);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4e4f534a, 16); json.copy(out, 20);
  out.writeUInt32LE(binOut.length, 20 + json.length); out.writeUInt32LE(0x004e4942, 24 + json.length); binOut.copy(out, 28 + json.length);
  return out;
}
const speckle = pngOf(16, (x, y) => ((x * 7 + y * 13) % 5 === 0 ? [96, 48, 30] : (x + y) % 2 ? [214, 122, 70] : [196, 104, 58]));
const denseBuffer = withBaseColourTexture(plainBuffer, speckle);

const LABEL = 'WallPicturedFarTester';
// A ball as big on screen as the live brick (0.414 m corner to corner): 24 px at 12.7 m, 36 px at 8.4 m, so on the way in it
// leaves the far version inside the 10 m ring, where it becomes the full model, and outside the ring nothing asks for the
// middle version at all.
const BALL_M = 0.24;
const PRODUCT_COUNT = 6; // six sets (one per product), as a real lot is several batches
const PER_PRODUCT = 200; // past what the fades take at once (about 130 of this sphere) and the full budget (about 265)
const WALL_LOCAL_Y = -10;
const COLUMNS = 100; // five courses of 80, 0.3 m apart: 24 m long, 1.75 m tall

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
modelForm.append('file', new Blob([modelBytes], { type: 'model/gltf-binary' }), 'pictured-far-sphere.glb');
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
      name: `Pictured Far Ball ${p} ${crypto.randomUUID().slice(0, 8)}`, category: 'placeholder', color: '#8899aa',
      dimensions: { width: BALL_M, depth: BALL_M, height: BALL_M },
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
console.log('seeded the loose wall (should be 2xx):', created.status);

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
const MAX_FRAME_S = 1 / 30;
const RING_M = 10; // src/shop/lodTier.js NEAR_FULL_DETAIL_M
const counts = () => page.evaluate(() => ({ ...window.__testShopBatchTierCounts(), viol: window.__testShopBatchOrderViolations(), inFlight: window.__testShopBatchCrossfades().inFlight }));
const settle = async (want) => {
  let state = await counts();
  for (let attempt = 0; attempt < 240; attempt++) {
    state = await counts();
    if (state.full + state.mid + state.far >= TOTAL && state.inFlight === 0 && (!want || want(state))) return state;
    await page.waitForTimeout(250);
  }
  return state;
};
const setRule = (on) => page.evaluate((enabled) => { window.__testSetShopFarPictured(enabled); window.__testForceShopProximityCheck(); }, on);

// The versions are built in the browser (these products have none stored), so wait for them at a distance that asks for them.
await standAt(60);
const start = await settle((state) => state.far >= TOTAL);
console.log('60 m off (all on the far version):', JSON.stringify(start));
await page.evaluate(() => window.__testShopSetTiers()); // switch the read-out on
await page.waitForTimeout(400);
await page.evaluate(() => window.__testForceShopProximityCheck());
await page.waitForTimeout(400);
const readOut = await page.evaluate(() => window.__testShopSetTiers());
const picturedSets = readOut.filter((set) => set.farPictured === true).length;
console.log(`sets in the wall: ${readOut.length}; sets whose far versions all carry their sides' picture: ${picturedSets}`);

// The middle budget at about a fifth of what the wall's middle versions cost (the fleet's lot is about five times over).
// What the wall's middle versions cost is read from the wall itself: with the rule off and no cut, 15 m off, it is all on mid or full.
await setRule(false);
await standAt(15);
await settle((state) => state.far <= TOTAL * 0.02);
const cutShare = async () => {
  const sets = await page.evaluate(() => window.__testShopSetTiers());
  return sets.reduce((sum, set) => sum + (set.reasons?.['mid triangle budget'] ?? 0), 0) / TOTAL;
};
let lowCap = 0;
let highCap = 1_200_000;
for (let step = 0; step < 12; step++) {
  const tryCap = Math.round((lowCap + highCap) / 2);
  await page.evaluate((cap) => { window.__testSetShopMidTriangleCap(cap); window.__testForceShopProximityCheck(); }, tryCap);
  await page.waitForTimeout(300);
  if ((await cutShare()) > 0) lowCap = tryCap; else highCap = tryCap;
}
const wallMidTriangles = highCap * 1.1;
const tightCap = Math.round(wallMidTriangles * 0.2);
await page.evaluate((cap) => { window.__testSetShopMidTriangleCap(cap); window.__testForceShopProximityCheck(); }, tightCap);
console.log(`the wall's middle versions cost about ${Math.round(wallMidTriangles)} triangles; the budget is held at ${tightCap}`);

// Rule off: from 60 m to 25 m, where a ball is 12 px but its set, judged whole, is far bigger: every set asks for the
// middle or the full version and the budgets decide which get it.
await standAt(60);
await settle((state) => state.far >= TOTAL);
await standAt(25);
await page.waitForTimeout(1500);
const offAt25 = await settle();
console.log('NOTE: rule off, 25 m off: ' + JSON.stringify(offAt25));

// Rule on, the same two places.
await setRule(true);
await standAt(60);
await settle((state) => state.far >= TOTAL);
await standAt(25);
await page.waitForTimeout(1500);
const onAt25 = await settle();
console.log('NOTE: rule on, 25 m off: ' + JSON.stringify(onAt25));

// And walked in from 40 m to just outside the ring at running speed, one position a frame: nothing leaves the far version
// before the ring, and no ball is ever on a worse version than a farther one.
await standAt(60);
await settle((state) => state.far >= TOTAL);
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
    out.push({ t: now, d, ...window.__testShopBatchTierCounts(), viol: window.__testShopBatchOrderViolations(), hard: fades.hardSwaps - hardSwapsStart });
    if (d <= nearM) return resolve(out);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), [wallWorldX, wallWorldY, 40, 2, RUN_M_S, MAX_FRAME_S]);
await page.evaluate(() => { window.__testSetShopMidTriangleCap(null); window.__testForceShopProximityCheck(); });

// "Outside the ring": the nearest ball is straight ahead, so the avatar is outside while it stands more than RING_M off the
// wall. Sizes are read from the camera, which stands up to about 3 m nearer the wall than the avatar on this walk, so the
// walk is held to "nothing leaves far" down to 12 m: clear of the ring and of the 36 px where a lone ball would leave far.
const outside = rows.filter((row) => row.d > RING_M + 2);
const offFarOutside = outside.length ? Math.max(...outside.map((row) => row.mid + row.full)) : -1;
const violOutside = outside.length ? Math.max(...outside.map((row) => row.viol)) : -1;
const hard = rows.length ? rows[rows.length - 1].hard : -1;
for (let i = 0; i < rows.length; i += 12) {
  const r = rows[i];
  console.log(`  in ${r.d.toFixed(1).padStart(5)} m  full ${r.full} mid ${r.mid} far ${r.far}  hard ${r.hard}  order ${r.viol}`);
}
console.log(`NOTE: walked in with the rule on: outside the ring at most ${offFarOutside} of ${TOTAL} off the far version and ${violOutside} out of order; ${hard} changed in one frame over the whole walk to 2 m`);

// #5985: under the middle version's budget a soft one takes the small balls first, and only where the hard budget has already
// had to send something far. Read 5 m off the middle of the wall (the 30 m wall runs from balls about 60 px tall in front of
// the avatar to under 20 px at its ends), each time arriving from 60 m so every reading starts from the whole wall on its far
// version. `hard` holds the middle version's own budget (null: as shipped, which this wall fits), `soft` the soft one.
// #6077: the reading is taken once the versions have stopped changing, not after a fixed wait. A wall that has just been
// stood in front of changes over several passes (each fade takes a share of what may fade at once and the rest wait for
// the next pass), and `settle()` asks only that nothing is fading at the instant it looks, so it can answer in the middle.
// Traced on a page slowed six times, the wall went on changing for 1.9 s (soft budget on) to 4.5 s (off) after the stand-in,
// and the old way's readings there were of half-changed walls; on main (run 52909335788) the reading after 1.5 s caught 42
// balls of 60 px still waiting for their middle version. So: ask for a whole pass, let its fades end, and go on until three
// passes in a row change nothing.
const converge = async () => {
  let state = null;
  let last = '';
  for (let same = 0, attempt = 0; same < 3 && attempt < 200; attempt++) {
    await page.evaluate(() => window.__testForceShopProximityCheck());
    await page.waitForTimeout(150);
    state = await settle();
    const now = `${state.full},${state.mid},${state.far}`;
    same = now === last ? same + 1 : 0;
    last = now;
  }
  return state;
};
const softRead = async (hard, soft) => {
  await page.evaluate(([hardCap, softCap]) => {
    window.__testSetShopMidTriangleCap(hardCap);
    window.__testSetShopMidSoftTriangleCap(softCap);
    window.__testForceShopProximityCheck();
  }, [hard, soft]);
  await standAt(60);
  await settle((state) => state.far >= TOTAL);
  await standAt(5);
  const state = await converge();
  const sizes = await page.evaluate(() => window.__testShopBatchTierSizes());
  return { full: state.full, mid: state.mid, far: state.far, farAtOrOver36: sizes.all.far.overPx['36'], farLargestPx: sizes.all.far.pxMax, midSmallestPx: sizes.all.mid.pxMin };
};
const softTenth = Math.max(1, Math.round(wallMidTriangles * 0.1));
// The wall fits the hard budget as shipped, so nothing is sent far by it and the soft budget, however tight, leaves the wall as it was.
const fitsSoftOff = await softRead(null, 1_200_000);
const fitsSoftTight = await softRead(null, softTenth);
// The hard budget held to 0.6 of what the wall's middle versions cost: it has to send balls far, and now the soft one acts.
const hardHeld = Math.round(wallMidTriangles * 0.6);
const softOff = await softRead(hardHeld, 1_200_000);
const softTight = await softRead(hardHeld, softTenth);
await page.evaluate(() => { window.__testSetShopMidTriangleCap(null); window.__testSetShopMidSoftTriangleCap(null); window.__testForceShopProximityCheck(); });
console.log('NOTE: 5 m off, the wall fits the hard budget, soft budget off: ' + JSON.stringify(fitsSoftOff));
console.log('NOTE: 5 m off, the wall fits the hard budget, soft budget at a tenth of the wall: ' + JSON.stringify(fitsSoftTight));
console.log('NOTE: 5 m off, hard budget at 0.6 of the wall, soft budget off: ' + JSON.stringify(softOff));
console.log('NOTE: 5 m off, hard budget at 0.6 of the wall, soft budget at a tenth: ' + JSON.stringify(softTight));

// The aim is 0, as in the sibling (which holds its walk to the same bound).
const MAX_HARD_SWAPS = Number(process.env.WALK_MAX_HARD_SWAPS ?? 40);
const results = {
  'the wall is seeded and loaded': created.status >= 200 && created.status < 300 && loaded,
  'every set\'s far versions carry their sides\' picture': readOut.length > 0 && picturedSets === readOut.length,
  'rule off, 25 m off: the wall is split, part on the middle version and part on far (the budget decides)': offAt25.mid > 0 && offAt25.far > 0,
  'rule on, 25 m off: the whole wall is on its far version': onAt25.far === TOTAL && onAt25.mid === 0 && onAt25.full === 0,
  'rule on, 25 m off: no ball is on a worse version than a farther one': onAt25.viol === 0,
  'rule on, walked in: nothing leaves the far version before the ring': offFarOutside === 0,
  'rule on, walked in: never out of order before the ring': violOutside === 0,
  [`rule on, walked in to 2 m at running speed: at most ${MAX_HARD_SWAPS} balls change version in one frame`]: hard >= 0 && hard <= MAX_HARD_SWAPS,
  'soft budget (#5985), 5 m off a wall that fits the hard budget: the wall is left as it was': fitsSoftTight.mid === fitsSoftOff.mid && fitsSoftTight.far === fitsSoftOff.far && fitsSoftTight.full === fitsSoftOff.full,
  'soft budget, 5 m off a wall over the hard budget: it takes balls off the middle version': softTight.mid < softOff.mid && softTight.far > softOff.far,
  'soft budget, over the hard budget: no ball it took is drawn at or over 36 px': softTight.farAtOrOver36 <= softOff.farAtOrOver36,
  'soft budget, over the hard budget: the full version is untouched': softTight.full === softOff.full,
};
for (const [name, ok] of Object.entries(results)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
const pass = Object.values(results).every(Boolean) && rows.length > 30 && errors.length === 0;
await finish(browser, { pass, label: '#5845: a wall of sets whose far versions carry their sides\' picture stays whole on the far version outside the ring, where the budget used to split it', errors });
