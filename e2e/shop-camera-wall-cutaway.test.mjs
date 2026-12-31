// #6051: with a wall close behind the avatar the follow camera stands on the far side of the wall and looks through it,
// and the wall's bricks hide the person. The camera's cut-away (src/shop/cameraCutaway.js) leaves what stands between the
// camera and the avatar undrawn. The first fix was seen only on one loose table, and on the owner's brick wall on the live
// site the bricks were still drawn: the Brick is an unlit model and the cut skipped unlit materials. So this builds a wall of
// an unlit product, drawn as batches as a real wall is,
// stands the avatar with its back to it, and counts wall-coloured pixels around the avatar: next to none with the wall
// behind the camera's cone, and a wall's worth when the avatar faces the wall (the control: the wall is drawn at all).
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
// Unlit, as the owner's Brick is (KHR_materials_unlit, which loads as three.js's basic material): the kind the first cut-away skipped.
denseScene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), new THREE.MeshBasicMaterial({ color: '#c0392b' })));
const denseBuffer = Buffer.from(await new GLTFExporter().parseAsync(denseScene, { binary: true }));
// A brick-sized product, also unlit and red, for the product card's turning view: that view's own camera stands 2.6 radii from
// the product, so only a small product is inside the cut-away's four metres (the wall's spheres are two metres across and their
// view stands beyond it, which is why they could not show the fault).
const smallScene = new THREE.Scene();
smallScene.add(new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 24), new THREE.MeshBasicMaterial({ color: '#c0392b' })));
const smallBuffer = Buffer.from(await new GLTFExporter().parseAsync(smallScene, { binary: true }));

const LABEL = 'CameraWallCutawayTester';
const PRODUCT_COUNT = 2;
const PER_PRODUCT = 400; // two batches of 400: eight courses, 2.8 m tall, taller than the avatar
const WALL_LOCAL_Y = -10;
const COLUMNS = 100; // 0.3 m apart: 30 m long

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
console.log('seeded the loose wall (should be 2xx):', created.status);

const smallForm = new FormData();
smallForm.append('file', new Blob([smallBuffer], { type: 'model/gltf-binary' }), 'cutaway-small-sphere.glb');
const smallUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: smallForm });
const smallUpload = await smallUploadRes.json();
const smallTemplateRes = await fetch(`${BASE_URL}/api/catalog`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie: cookieHeader },
  body: JSON.stringify({
    name: `Cutaway Small Thing ${crypto.randomUUID().slice(0, 8)}`, category: 'placeholder', color: '#8899aa',
    dimensions: { width: 0.2, depth: 0.2, height: 0.2 },
    sellerId, modelUrl: smallUpload.modelUrl, modelSizeBytes: smallUpload.sizeBytes, priceCents: 500,
  }),
});
const smallTemplate = (await smallTemplateRes.json()).template;
const smallInstanceId = `cutaway-small-${crypto.randomUUID()}`;
const smallPlaced = await pageFetchJson('/api/instances/batch', json({ instances: [{ instanceId: smallInstanceId, landletId: landlet.landletId, templateId: smallTemplate?.templateId, x: 0, y: 8, z: 0 }] }));
console.log('seeded the small product (should be 2xx):', smallUploadRes.status, smallTemplateRes.status, smallPlaced.status);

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


// Stand `distanceM` from the wall on its +y side, level, facing `yawRad` (0 faces +y, away from the wall; pi faces it).
async function standFacing(distanceM, yawRad) {
  await page.evaluate(([x, y, yaw]) => {
    window.__testTeleportShopAvatar(x, y, 0);
    window.__testSetShopYaw(yaw);
    window.__testSetShopPitch(0);
    window.__testForceShopProximityCheck();
  }, [wallWorldX, wallWorldY + distanceM, yawRad]);
  await page.waitForTimeout(400);
}
const TOTAL = PER_PRODUCT * PRODUCT_COUNT;
await standFacing(2, Math.PI);
let loaded = false;
for (let attempt = 0; attempt < 240 && !loaded; attempt++) {
  const counts = await page.evaluate(() => window.__testShopBatchTierCounts());
  loaded = counts.full + counts.mid + counts.far >= TOTAL;
  if (!loaded) await page.waitForTimeout(250);
}
for (let attempt = 0; attempt < 120; attempt++) {
  const fades = await page.evaluate(() => window.__testShopBatchCrossfades().inFlight);
  if (fades === 0) break;
  await page.waitForTimeout(250);
}
console.log('the whole wall is drawn as batches (should be true):', loaded, JSON.stringify(await page.evaluate(() => window.__testShopBatchTierCounts())));

// How much of the screen around the avatar is the wall's red: `centre` is the box the avatar stands in (the middle two
// fifths of the width, from above its head to its feet), which the cut-away's cone must clear; `band` is the same height
// across the whole width, whose corners lie outside the cone and keep their wall.
async function wallShare(name) {
  const png = await page.screenshot({ path: process.env.CUTAWAY_STILLS ? `${process.env.CUTAWAY_STILLS}/${name}.png` : undefined });
  return page.evaluate(async (base64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${base64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // From above the avatar's head to its knees: the foot of a wall is never cut (nothing at the avatar's feet or below
    // is), so the strip at the feet keeps its wall and is left out of the count.
    const top = Math.round(img.height * 0.3); const height = Math.round(img.height * 0.38);
    const share = (left, width) => {
      const data = ctx.getImageData(left, top, width, height).data;
      let red = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] > 90 && data[i] > data[i + 1] * 1.6 && data[i] > data[i + 2] * 1.6) red += 1;
      return Math.round((red / (data.length / 4)) * 1000) / 10;
    };
    return { centre: share(Math.round(img.width * 0.3), Math.round(img.width * 0.4)), band: share(0, img.width) };
  }, png.toString('base64'));
}

// What a tap at a point of the screen lands on (the real click listener's ray): the nearest placed product it meets.
// The point is beside the avatar's head, inside the box the cut-away clears.
async function tapLandsOn() {
  const viewport = page.viewportSize();
  const hits = await page.evaluate(([x, y]) => window.__testShopRayAt(x, y), [viewport.width * 0.42, viewport.height * 0.4]);
  return hits[0] ? { instanceId: hits[0].instanceId, distance: hits[0].distance } : null;
}

// The control: facing the wall from 2 m, it is drawn and fills the band.
const facing = await wallShare('facing-the-wall');
const tapFacing = await tapLandsOn();
// Back to the wall at 1.5 m and at 3 m: the camera is 2.7 m and 1.2 m beyond the wall, looking through it at the avatar.
await standFacing(1.5, 0);
const cut = await page.evaluate(() => window.__testShopCameraCutaway?.() ?? null);
const backNear = await wallShare('back-to-the-wall-1-5m');
// A tap where the wall is not drawn goes through it: the wall's product must not open for a person who cannot see it.
const tapBackNear = await tapLandsOn();
await standFacing(3, 0);
const backFar = await wallShare('back-to-the-wall-3m');
// Backed right up to it: the wall is 0.7 m behind the avatar, 3.5 m from the camera. The first cone stopped at 3.4 m and
// left this wall whole; the cut now reaches the avatar's back.
await standFacing(0.7, 0);
const backClose = await wallShare('back-to-the-wall-0-7m');
const tapBackClose = await tapLandsOn();
// The wall behind the avatar's back but in front of the camera stays: back to the wall with the wall 5 m behind (0.8 m
// beyond the camera, so not between the two) changes nothing, and facing it again draws it again.
await standFacing(2, Math.PI);
const facingAgain = await wallShare('facing-again');

// The product card's turning view draws the product alone with a small camera of its own, a few centimetres from it: inside the
// cone. The cut-away is for the walking camera only, so the card's view must still show the product while the person is on the
// ground (it showed only its fog on the live site after the cut-away first shipped: every pixel of the product was dropped).
// Opened for the small product, standing back to the wall with the cut on; the share of the view's own picture that is drawn.
await standFacing(1.5, 0);
const cutWhileCardOpen = await page.evaluate(() => window.__testShopCameraCutaway?.() ?? null);
const cardOpened = await page.evaluate((id) => window.__testTapShopProductByInstanceId?.(id) ?? false, smallInstanceId);
await page.waitForSelector('#product-card-view[data-state="ready"]', { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(600); // a few frames painted
const cardView = await page.evaluate(() => {
  const canvas = document.getElementById('product-card-view');
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let drawn = 0;
  let red = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 200) drawn += 1;
    if (data[i + 3] > 200 && data[i] > 90 && data[i] > data[i + 1] * 1.6 && data[i] > data[i + 2] * 1.6) red += 1;
  }
  const pixels = data.length / 4;
  return { state: canvas.dataset.state, drawn: Math.round((drawn / pixels) * 1000) / 10, red: Math.round((red / pixels) * 1000) / 10 };
});
console.log(`NOTE: the product card's turning view while walking with the cut on (${JSON.stringify(cutWhileCardOpen)}): opened ${cardOpened}, ${JSON.stringify(cardView)} (percent of the view's picture drawn, and drawn in the product's red)`);
const cardViewShowsTheProduct = smallPlaced.status < 300 && cardOpened === true && cutWhileCardOpen?.depthM > 0 && cardView.state === 'ready' && cardView.drawn > 5 && cardView.red > 5;

console.log('NOTE: the cut-away is on while walking (depth in metres, 0 is off):', JSON.stringify(cut));
const show = (m) => `${m.centre}% around the avatar, ${m.band}% across the screen`;
console.log(`NOTE: how much is wall: facing it ${show(facing)} | back to it at 0.7 m ${show(backClose)} | at 1.5 m ${show(backNear)} | at 3 m ${show(backFar)} | facing it again ${show(facingAgain)}`);

console.log(`NOTE: a tap beside the avatar's head lands on: facing the wall ${JSON.stringify(tapFacing)} | back to it at 1.5 m ${JSON.stringify(tapBackNear)} | at 0.7 m ${JSON.stringify(tapBackClose)}`);
const wallIds = new Set(memberIds);
// Facing the wall the tap lands on one of its bricks; with the wall cut away behind the avatar it lands on nothing.
const tapsRight = wallIds.has(tapFacing?.instanceId) && tapBackNear === null && tapBackClose === null;

// Facing the wall it fills the box behind the avatar (the avatar itself takes some of it). With the wall behind the camera's
// cone the box is clear, and most of the width with it; before the fix an unlit wall filled both entirely.
const pass = created.status < 300 && loaded && cut?.depthM > 0 && facing.centre > 50 && facingAgain.centre > 50
  && backClose.centre < 5 && backNear.centre < 5 && backFar.centre < 5 && backNear.band < 15 && backFar.band < 15 && tapsRight && cardViewShowsTheProduct && errors.length === 0;
await finish(browser, {
  pass,
  label: '#6051: a wall drawn as batches that stands between the walking camera and the avatar is not drawn, and is drawn again when the avatar faces it',
  errors,
});
