// #4390 (SPEC §2): another person who has a product's card open is shown by their avatar, not a label.
// Presence carries one bit, `engaged`; a default body leans a little and bows its head, then eases back.
// Same page.route presence rewriting as shop-other-avatar-away-fidget.test.mjs.
// (Original header of the file this was copied from, #4509:)
// #4509 (#4390, #4441): another person who has stepped away is shown by their avatar, not a label.
// Presence carries `afk`; a default body now does the same standing fidget your own does when idle
// (a slow weight shift, a gentle arm sway, a glance of the head), and a person who returns eases
// back to a plain stance instead of snapping. A person standing normally is perfectly still.
// Same page.route presence rewriting as shop-other-avatar-builtin-motion.test.mjs; read back through
// window.__testShopOtherAvatarPoses()[].motion (same order as window.__shopOtherAvatars): awayBlend and the
// pose actually written onto the body this frame.
import { launchPage, chooseIdentity, finish, asksWhoIsNear } from './helpers.mjs';

const LABEL = 'Engaged Pose Builder';
const LANDLET_ID = 'engaged-pose-landlet';

const session = await launchPage({ promptAnswer: LABEL });
const page = session.page;

async function fetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
const builder = (await fetchJson('/api/builders/me')).body.builder;
await fetchJson('/api/landlets', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Engaged Pose Landlet', areaM2: 1000, status: 'claimed', ownerBuilderId: builder.builderId }),
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
await page.evaluate(() => window.__testToggleShopFlight());
await page.waitForTimeout(3000);

// Two fake people standing still near the shopper: one away (until the test says they are back), one not.
let engagedNow = true;
await page.route('**/api/presence*', async (route) => {
  if (!asksWhoIsNear(route.request())) return route.continue(); // #5676: the GET poll, or a report that asks
  const res = await route.fetch().catch(() => null); // a poll can be in flight when the page closes
  if (!res) return;
  const body = await res.json();
  body.avatars = [
    ...(body.avatars ?? []),
    { builderId: 'fake-engaged', x: 4, y: 4, z: 0, heading: 0, afk: false, engaged: engagedNow, equippedAvatar: null, equippedAnimation: null },
    { builderId: 'fake-standing', x: 8, y: 4, z: 0, heading: 0, afk: false, equippedAvatar: null, equippedAnimation: null },
  ];
  await route.fulfill({ response: res, body: JSON.stringify(body), contentType: 'application/json' }).catch(() => {});
});

const waitFor = (fn, arg, timeout = 25000) => page.waitForFunction(fn, arg, { timeout }).then(() => true).catch(() => false);
const ready = await waitFor(() => {
  const byId = Object.fromEntries((window.__shopOtherAvatars ?? []).map((a) => [a.builderId, a]));
  return byId['fake-engaged']?.motionKind === 'limbs' && byId['fake-engaged']?.engaged === true && byId['fake-standing']?.motionKind === 'limbs';
});
console.log('both fake people are drawn as default bodies, one engaged (should be true):', ready);

const sample = (ms) => page.evaluate(async (duration) => {
  const out = { 'fake-engaged': { blend: [], lean: [], pitch: [] }, 'fake-standing': { blend: [], lean: [], pitch: [] } };
  const end = performance.now() + duration;
  while (performance.now() < end) {
    const ids = (window.__shopOtherAvatars ?? []).map((a) => a.builderId);
    window.__testShopOtherAvatarPoses().forEach((pose, i) => {
      const o = out[ids[i]];
      const m = pose.motion;
      if (!o || m?.kind !== 'limbs') return;
      o.blend.push(m.engagedBlend);
      o.lean.push(-m.bodyLeanRad); // forward is negative about +X; read back as a positive lean
      o.pitch.push(-m.headPitchRad);
    });
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return out;
}, ms);

const whileEngaged = await sample(6000);
const eng = whileEngaged['fake-engaged'];
const standing = whileEngaged['fake-standing'];
const peak = (xs) => xs.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
console.log('engaged: blend', eng.blend.at(0)?.toFixed(3), '->', eng.blend.at(-1)?.toFixed(3), 'peak lean', peak(eng.lean).toFixed(4), 'peak pitch', peak(eng.pitch).toFixed(4));
console.log('standing: peak lean', peak(standing.lean), 'peak pitch', peak(standing.pitch));
const easesIn = eng.blend.length > 10 && eng.blend.at(0) < 0.5 && eng.blend.at(-1) > 0.95;
const leans = eng.lean.at(-1) > 0.05 && eng.pitch.at(-1) > 0.15 /* forward, not back */ && peak(eng.lean) > 0.05 && peak(eng.lean) < 0.2 && peak(eng.pitch) > 0.15 && peak(eng.pitch) < 0.5;
const standingIsStill = peak(standing.lean) === 0 && peak(standing.pitch) === 0 && standing.blend.every((b) => b === 0);

// The card closes: the pose eases out (seen part-way, never rising) and ends at a plain stance.
engagedNow = false;
await waitFor(() => (window.__shopOtherAvatars ?? []).find((a) => a.builderId === 'fake-engaged')?.engaged === false);
const back = await sample(4000);
const ret = back['fake-engaged'];
let rises = false;
for (let i = 1; i < ret.blend.length; i++) if (ret.blend[i] > ret.blend[i - 1] + 1e-9) rises = true;
const partWay = ret.blend.some((b) => b > 0.05 && b < 0.95);
console.log('returning: blend', ret.blend.at(0)?.toFixed(3), '->', ret.blend.at(-1)?.toFixed(3), 'part-way', partWay, 'rises', rises);
const easesOut = ret.blend.at(-1) === 0 && partWay && !rises && ret.lean.at(-1) === 0 && ret.pitch.at(-1) === 0;

const errors = session.errors;
await finish(session.browser, {
  pass: ready && easesIn && leans && standingIsStill && easesOut && errors.length === 0,
  label: 'Another person with a product card open is shown by their avatar and eases back when it closes (#4390)',
  errors,
});
