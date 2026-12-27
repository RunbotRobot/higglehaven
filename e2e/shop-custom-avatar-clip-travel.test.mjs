// #5867 item 5 (owner recording 2026-12-27): the first avatar made from a picture strode off the side of the screen and snapped back every
// walk loop, because the provider's walk clip carries the figure's own forward travel on its root position track and the app moves the
// avatar itself. The fixtures the e2e had (test-rigged-avatar.glb) walk a leg in place, so nothing here could have caught it. This one builds
// a rigged model whose walk clip travels 1.2 m along its own x (sideways to a glTF front) on the root bone, equips it in Shop, walks, and
// reads how far the model's root bone stands from the person while the walk plays: it must stay put (a steady offset), not stride away.
// (The facing of such a model is stored and tested separately: worker/avatar-facing.test.js.)
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish, emailForLabel, grantAdmin, shopStickBox, goToMode, openAddProductLeaf } from './helpers.mjs';



// Node has no FileReader; GLTFExporter's binary path uses it.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then((buf) => { this.result = buf; this.onloadend?.(); }); }
};
// A two-bone skinned box, 1.7 m tall, with idle, walk and fly clips. Walk moves the Root bone 1.2 m along +x over its second (and bobs it).
async function travellingAvatarGlb() {
  const root = new THREE.Bone(); root.name = 'Root'; root.position.set(0, 0.85, 0);
  const leg = new THREE.Bone(); leg.name = 'Leg'; leg.position.set(0, -0.85, 0);
  root.add(leg);
  const geometry = new THREE.BoxGeometry(0.4, 1.7, 0.3);
  geometry.translate(0, 0.85, 0);
  const count = geometry.attributes.position.count;
  const indices = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const low = geometry.attributes.position.getY(i) < 0.85;
    indices[i * 4] = low ? 1 : 0;
    weights[i * 4] = 1;
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: '#6a9' }));
  mesh.name = 'TravellingAvatarMesh';
  mesh.add(root);
  mesh.bind(new THREE.Skeleton([root, leg]));
  const scene = new THREE.Group();
  scene.name = 'TravellingAvatar';
  scene.add(mesh);
  const still = (name) => new THREE.AnimationClip(name, 1, [new THREE.QuaternionKeyframeTrack('Leg.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
  const walk = new THREE.AnimationClip('walk', 1, [
    new THREE.VectorKeyframeTrack('Root.position', [0, 0.5, 1], [0, 0.85, 0, 0.6, 0.9, 0, 1.2, 0.85, 0]),
    new THREE.QuaternionKeyframeTrack('Leg.quaternion', [0, 0.5, 1], [0, 0, 0, 1, 0.2, 0, 0, 0.98, 0, 0, 0, 1]),
  ]);
  return Buffer.from(await new GLTFExporter().parseAsync(scene, { binary: true, animations: [still('idle'), walk, still('fly')] }));
}
const avatarGlb = await travellingAvatarGlb();

const LABEL = 'TravelClipTester';
const AVATAR_PRODUCT_NAME = 'Travelling Test Avatar';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', AVATAR_PRODUCT_NAME);
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', { name: 'travelling-avatar.glb', mimeType: 'model/gltf-binary', buffer: avatarGlb });
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
// #682: the upload wizard surfaces which named clips it detected once a
// model has any at all (docs/SPEC.md's own "Avatar rig/animation clip
// convention") -- confirms the fixture itself is sound (idle/walk/fly all
// present) before equipping ever enters the picture, so a later failure
// can't be blamed on a bad fixture.
const detectedCloudBefore = await page.locator('#upload-step-dimensions').textContent();
console.log('upload wizard detected animation clips (should mention idle/walk/fly):', detectedCloudBefore.trim());
await page.waitForTimeout(300);
await page.check('#upload-avatar-category-checkbox');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(500);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

async function fetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

const { templates } = (await fetchJson('/api/catalog?limit=100')).body;
const avatarTemplate = templates.find((t) => t.name === AVATAR_PRODUCT_NAME);
console.log('uploaded avatar template detected skeletonSignature (should be non-null -- a real rig):', avatarTemplate?.skeletonSignature);

const { builders } = (await fetchJson('/api/builders')).body;
const builder = builders.find((b) => b.label === LABEL);
const { landlets } = (await fetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`)).body;
const landlet = landlets[0];

await grantAdmin(emailForLabel(LABEL));
const purchaseResult = await fetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: 'rigged-avatar-instance', landletId: landlet.landletId, templateId: avatarTemplate.templateId, x: 0, y: 0 }),
}).then(() => fetchJson('/api/instances/rigged-avatar-instance/purchase', { method: 'POST' }));
console.log('avatar purchase status (should be 201):', purchaseResult.status);

// --- Enter Shop mode, then equip the rigged avatar live from Settings ---
await goToMode(page, 'shop');
await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
await page.waitForSelector('body.shop-ready', { timeout: 15000 });

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="shop"]');
const myAvatarsField = page.locator('.settings-field', { hasText: 'My avatars' });
await page.waitForFunction(
  () => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('My avatars') && f.querySelectorAll('.version-row').length >= 2),
  null,
  { timeout: 30000 },
);
await myAvatarsField.locator('.version-row', { hasText: AVATAR_PRODUCT_NAME }).locator('button', { hasText: 'Equip' }).click();
await page.waitForFunction(
  (name) => [...document.querySelectorAll('.version-row')].some((r) => r.textContent.includes(name) && r.textContent.includes('equipped')),
  AVATAR_PRODUCT_NAME,
  { timeout: 10000 },
);
await page.click('#settings-close-btn');
await page.waitForTimeout(300);

const animationSource = await page.evaluate(() => window.__shopAvatarAnimationSource);
console.log('animation source after equipping the rigged fixture (should be "own" -- its own idle/walk/fly clips, no separately-applied animation):', animationSource);

// #2043: every fresh Shop-mode spawn starts already airborne -- tapping
// the fly button starts a real landing (not a no-op freeze), and the
// landing animation needs its own fixed duration to actually finish, same
// margin e2e/shop-landing-spot-avatar-collision.test.mjs's own comment
// documents, before ground movement/walk-vs-fly animation state means
// anything.
await page.evaluate(() => window.__testToggleShopFlight());
await page.waitForTimeout(2500); // past SHOP_FLIGHT_LANDING_DURATION_S (2s) -- now grounded

async function dragMoveJoystick(dxPx, dyPx) {
  const box = await shopStickBox(page);
  const originX = box.x + box.width / 2;
  const originY = box.y + box.height / 2;
  await page.mouse.move(originX, originY);
  await page.mouse.down();
  await page.mouse.move(originX + dxPx, originY + dyPx, { steps: 5 });
  await page.waitForTimeout(400);
}
async function releaseMoveJoystick() {
  await page.mouse.up();
  await page.waitForTimeout(400);
}


// Walk forward for about three seconds (several loops of the one-second walk clip) and read how far the model's root bone stands from the
// person's own spot, ten times a second. In place, that is a steady figure; carrying the clip's 1.2 m of travel it swings by about that much.
await dragMoveJoystick(0, -40);
const offsets = [];
let walkingSeen = false;
for (let i = 0; i < 30; i++) {
  const sample = await page.evaluate(() => ({ offset: window.__shopAvatarOrientation?.modelRootOffsetM ?? null, anim: window.__shopAvatarAnimState }));
  if (sample.anim === 'walk') walkingSeen = true;
  if (sample.offset !== null) offsets.push(sample.offset);
  await page.waitForTimeout(100);
}
await releaseMoveJoystick();
const spread = offsets.length ? Math.max(...offsets) - Math.min(...offsets) : null;
console.log(`walk played: ${walkingSeen}; ${offsets.length} samples of the root bone's distance from the person; spread ${spread === null ? 'n/a' : spread.toFixed(3)} m (the clip's own travel is 1.2 m; in place this stays under 0.15)`);
const MAX_SPREAD_M = 0.15;
const pass = avatarTemplate?.skeletonSignature != null && purchaseResult.status === 201 && animationSource === 'own' && walkingSeen
  && offsets.length >= 20 && spread !== null && spread < MAX_SPREAD_M && errors.length === 0;
await finish(browser, { pass, label: '#5867: a worn avatar whose walk clip carries travel on its root stays on the person while it walks', errors });
