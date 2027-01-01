// #6083: what the avatar is looking at (the attention that starts its reach toward a product) is found each frame from a
// short list of the placements near it, not from every placement there is. The list is made again when the avatar has
// moved past its slack or when it is half a second old. Nothing covered attention in a walk before this.
//
// Two crates stand 12 m apart, further than the list reaches, at head height. Checks, in Shop at phone width:
//   - standing 2.5 m in front of the first crate and facing it, that crate holds the avatar's attention, and after the
//     second and a half it needs, the attention counts as sustained;
//   - the list is not made every frame: over two seconds of standing still it is made a handful of times while dozens of
//     frames are drawn;
//   - turning away lets go of it; turning back takes it up again;
//   - sent in one step to the second crate (a teleport, further than the list reaches), the avatar's attention is on the
//     second crate by the next frames, not half a second later and never on the first;
//   - a frame's test goes through the one crate near, not both, and every placement's world position is its lándlet's
//     place plus its own, which the test relies on;
//   - facing away, the crate behind is turned away by its bearing and never reaches the full test;
//   - #6084: a crate standing on the ground holds the avatar's attention from a step and a half away, and a low box
//     (0.4 m) from a few steps back: the avatar looks at the part of a product nearest its eye level, not at its middle,
//     which for both is too far below the head;
//   - no page errors.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, shopStickBox } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Attention Tester';
const VIEWPORT = { width: 390, height: 844 };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: VIEWPORT });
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
modelForm.append('file', new Blob([await fs.readFile(CRATE_MODEL_PATH)], { type: 'model/gltf-binary' }), 'attention-crate.glb');
const modelUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: modelForm });
const modelUpload = await modelUploadRes.json();
if (modelUploadRes.status !== 200 && modelUploadRes.status !== 201) throw new Error(`model upload failed (${modelUploadRes.status})`);
const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'hh_session');
async function createTemplate(fields) {
  const res = await fetch(`${BASE_URL}/api/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie ? `hh_session=${sessionCookie.value}` : '' },
    body: JSON.stringify({
      category: 'placeholder', color: '#8899aa',
      dimensions: { width: 1.2, depth: 1.2, height: 1.2 },
      sellerId: sellerMeBody.seller.sellerId, modelUrl: modelUpload.modelUrl, modelSizeBytes: modelUpload.sizeBytes,
      ...fields,
    }),
  });
  const body = await res.json();
  if (res.status !== 200 && res.status !== 201) throw new Error(`catalog template create failed (${res.status}): ${JSON.stringify(body)}`);
  return body.template.templateId;
}
const crateTemplate = await createTemplate({ name: 'Attention Crate', priceCents: 500 });
const lowTemplate = await createTemplate({ name: 'Attention Low Box', priceCents: 500, dimensions: { width: 0.4, depth: 0.4, height: 0.4 } });

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];

// The crates are put 1.2 m up. A crate added through the API has its middle at the height given (Build rests a new one
// on the ground, its middle at half its height), so at 1.2 m the crate spans the avatar's eye level from any spot within
// reach and this walk does not depend on which point of a product the cone is aimed at (#6084, #6085).
const CRATE_Z = 1.2;
const A_ID = 'attention-crate-a';
const B_ID = 'attention-crate-b';
// #6084: and two products standing on the ground, as Build places them (the middle at half the height), 11 m further on so
// that neither is in the list made beside a raised crate: a crate like the others, and a box 0.4 m high.
const GROUND_ID = 'attention-crate-ground';
const LOW_ID = 'attention-box-low';
const batch = (await pageFetchJson('/api/instances/batch', json({
  instances: [
    { instanceId: A_ID, landletId: landlet.landletId, templateId: crateTemplate, x: -6, y: 0, z: CRATE_Z },
    { instanceId: B_ID, landletId: landlet.landletId, templateId: crateTemplate, x: 6, y: 0, z: CRATE_Z },
    { instanceId: GROUND_ID, landletId: landlet.landletId, templateId: crateTemplate, x: -6, y: 11, z: 0.6 },
    { instanceId: LOW_ID, landletId: landlet.landletId, templateId: lowTemplate, x: 6, y: 11, z: 0.2 },
  ],
}))).status;
console.log('seeded two crates 12 m apart, 1.2 m up, and a crate and a low box on the ground:', batch);

// The page's catalog was fetched before these products existed.
await page.reload();
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 30000 });
await page.waitForTimeout(1000);
// A fresh Shop-mode spawn keeps overwriting the avatar's position until real navigation input first arrives.
const stick = await shopStickBox(page);
await page.mouse.move(stick.x + stick.width / 2, stick.y + stick.height / 2);
await page.mouse.down();
await page.mouse.move(stick.x + stick.width / 2 + 25, stick.y + stick.height / 2, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const cx = landlet.center.x;
const cy = landlet.center.y;
// Stand on the ground at a point, facing a compass yaw (0 faces +y, the way __testSetShopYaw counts).
const standAt = (x, y, yaw) => page.evaluate(([px, py, rad]) => {
  window.__testTeleportShopAvatar(px, py, 0);
  window.__testSetShopYaw(rad);
  window.__testForceShopProximityCheck();
}, [x, y, yaw]);
const attention = () => page.evaluate(() => window.__testShopAttention());
const frames = () => page.evaluate(() => new Promise((resolve) => { let n = 0; const t0 = performance.now(); const tick = () => { n += 1; if (performance.now() - t0 >= 2000) resolve(n); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); }));

await standAt(cx - 6, cy - 2.5, 0);
await page.waitForFunction(() => window.__testShopLoadedInstanceCount() >= 4, null, { timeout: 30000 });
// The first crate, 2.5 m ahead.
await page.waitForFunction((id) => window.__testShopAttention().target === id, A_ID, { timeout: 15000 }).catch(() => {});
const onA = await attention();
check(onA.target === A_ID, `facing the first crate from 2.5 m, it holds the avatar's attention (${JSON.stringify(onA)})`);
await page.waitForFunction(() => window.__testShopAttention().sustained === true, null, { timeout: 15000 }).catch(() => {});
const held = await attention();
check(held.sustained === true && held.target === A_ID && held.elapsedS >= 1.5, `after a second and a half of looking, the attention counts as sustained (${JSON.stringify(held)})`);

// #6083: the test takes a placement to stand at its lándlet's place plus its own. Held to the real world position here.
const gap = await page.evaluate(() => window.__testShopPlacementPlaceGap());
check(gap.count >= 4 && gap.worstM < 1e-6, `every placement's world position is its lándlet's place plus its own (${JSON.stringify(gap)})`);
// And what a frame's test visits, which holds on any machine: of the two crates, only the one within the list's reach.
check(held.listed === 1 && held.reached === 1, `a frame's test goes through the one crate near, not both (${JSON.stringify(held)})`);

// Standing still for two seconds: the list is made a handful of times, not once a frame.
const madeBefore = (await attention()).made;
const drawn = await frames();
const madeIn2s = (await attention()).made - madeBefore;
console.log(`NOTE: in 2 s of standing still ${drawn} frames were drawn and the list of what is near was made ${madeIn2s} times`);
check(madeIn2s >= 1 && madeIn2s <= 6, `the list is made about twice a second while standing still, at most (${madeIn2s} times in 2 s)`);
// "Not once a frame" can only be seen where frames come faster than the list ages: a runner that draws a frame every 0.6 s
// makes the list in each of them, rightly. Judged where at least 20 frames were drawn in the two seconds.
if (drawn >= 20) check(madeIn2s * 4 <= drawn, `and not once a frame (${drawn} frames, ${madeIn2s} lists)`);
else console.log(`NOTE: only ${drawn} frames in 2 s here, too few to tell a list every half second from a list every frame`);

// Turning away lets go; turning back takes it up again.
await page.evaluate(() => window.__testSetShopYaw(Math.PI));
await page.waitForFunction(() => window.__testShopAttention().target === null, null, { timeout: 10000 }).catch(() => {});
const away = await attention();
check(away.target === null && away.sustained === false, `facing away, nothing holds the avatar's attention (${JSON.stringify(away)})`);
// #6083: and the crate behind is turned away by its bearing, before the full test: still in the list, not among those tested.
check(away.listed === 1 && away.reached === 0, `facing away, the crate behind is in the list and does not get the full test (${JSON.stringify(away)})`);
await page.evaluate(() => window.__testSetShopYaw(0));
await page.waitForFunction((id) => window.__testShopAttention().target === id, A_ID, { timeout: 10000 }).catch(() => {});
check((await attention()).target === A_ID, 'facing it again, the first crate has it back');

// Sent in one step to the second crate, 12 m away: further than the list reaches, so it has to be made again at once.
// Read in the page, frame by frame, so that "at once" is frames and not a wait of this script's.
const after = await page.evaluate(([px, py, idA, idB]) => new Promise((resolve) => {
  window.__testTeleportShopAvatar(px, py, 0);
  window.__testSetShopYaw(0);
  const seen = [];
  const t0 = performance.now();
  const tick = () => {
    const a = window.__testShopAttention();
    seen.push(a.target);
    if (a.target === idB || seen.length >= 120) resolve({ frames: seen.length, ms: Math.round(performance.now() - t0), everFirst: seen.includes(idA), target: a.target });
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}), [cx + 6, cy - 2.5, A_ID, B_ID]);
console.log('NOTE: after the step to the second crate:', JSON.stringify(after));
check(after.target === B_ID && after.frames <= 3, `the second crate holds the avatar's attention within three frames of arriving (${JSON.stringify(after)})`);
check(after.everFirst === false, 'and the first crate, 12 m behind, never does');
const atSecond = await attention();
check(atSecond.listed === 1, `and the list there holds the second crate alone (${JSON.stringify(atSecond)})`);

// #6084: a crate standing on the ground, a step and a half ahead. Its middle is 0.6 m up and the avatar's head about
// 1.44 m, so the middle is some 29 degrees below level, outside the 20 degree cone; its top, the part nearest eye level,
// is about 9 degrees below. Aimed at the middle (before #6085) this crate held nobody's attention from here.
await standAt(cx - 6, cy + 9.5, 0);
await page.waitForFunction((id) => window.__testShopAttention().target === id, GROUND_ID, { timeout: 10000 }).catch(() => {});
const onGround = await attention();
check(onGround.target === GROUND_ID, `a crate standing on the ground holds the avatar's attention from 1.5 m (${JSON.stringify(onGround)})`);
// And what the attention is for: after the second and a half, standing still on the ground, the avatar reaches toward it.
await page.waitForFunction(() => window.__testShopAttention().reaching === true, null, { timeout: 15000 }).catch(() => {});
const reaching = await attention();
check(reaching.reaching === true && reaching.target === GROUND_ID, `and the avatar reaches toward it (${JSON.stringify(reaching)})`);
check(reaching.product?.name === 'Attention Crate' && Math.abs(reaching.product.heightM - 1.2) < 0.01 && Math.abs(reaching.product.middleM - 0.6) < 0.01, `the crate looked at is the one on the ground, 1.2 m high with its middle 0.6 m up (${JSON.stringify(reaching.product)})`);
// The low box, from 3.3 m: its top is about 18 degrees below level, its middle about 21.
await standAt(cx + 6, cy + 7.7, 0);
await page.waitForFunction((id) => window.__testShopAttention().target === id, LOW_ID, { timeout: 10000 }).catch(() => {});
const onLow = await attention();
check(onLow.target === LOW_ID, `a box 0.4 m high on the ground holds the avatar's attention from 3.3 m (${JSON.stringify(onLow)})`);
// #6090: and from 2 m, a step closer, where the 20 degree cone (a cone in three dimensions before) did not reach its top: left and
// right are judged on the bearing alone, so a low product close ahead is looked at too.
await standAt(cx + 6, cy + 9, 0);
await page.waitForFunction((id) => window.__testShopAttention().target === id, LOW_ID, { timeout: 10000 }).catch(() => {});
const onLowClose = await attention();
check(onLowClose.target === LOW_ID, `and from 2 m (${JSON.stringify(onLowClose)})`);

check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
await finish(browser, { pass, label: '#6083: the avatar\'s attention is found from a short list of what is near, made again on a move or every half second', errors });
