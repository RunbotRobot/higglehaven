// #2480 (sub-issue of #2475), follow-up to the sit-only pass that already
// landed: lean's own shopLeanBlend now gets the identical randomized
// settle-delay pattern shop-idle-sit-randomization.test.mjs already
// verifies for sit (see that file's own header comment for the full
// rationale) -- shopLeanSettleDelayS randomizes once per lean episode and
// gates when shopLeanBlend actually starts easing in, so leaning against
// the same wall repeatedly doesn't always settle at the exact same
// instant. Target-selection randomization itself (findShopIdleInteractionTarget)
// is already proven kind-agnostic by the sit test, so this file only
// covers the settle-delay timing half, for lean.
import { launchPage, chooseIdentity, finish, shopStickBox, startIdleEpisodeAt } from './helpers.mjs';

const LABEL = 'Idle Lean Randomization Builder';
const LANDLET_ID = 'idle-lean-randomization-landlet';
const TEMPLATE_ID = `idle-lean-randomization-wall-${Date.now()}`;

const session = await launchPage({ promptAnswer: LABEL });
const { errors, page } = session;

async function fetchJson(p, path, options) {
  return p.evaluate(async ([pathArg, opts]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(pathArg, opts);
        return { status: res.status, body: await res.json() };
      } catch (err) {
        if (attempt > 0) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }, [path, options]);
}

// Same "break the hands-off spawn orbit with a brief real joystick
// deflection" idiom the sibling idle tests already document -- reused
// below, between idle episodes, to force real movement input and re-arm
// the idle timer for the next episode.
async function deflectMoveJoystick(p) {
  const moveJoystickBox = await shopStickBox(p);
  const moveCenterX = moveJoystickBox.x + moveJoystickBox.width / 2;
  const moveCenterY = moveJoystickBox.y + moveJoystickBox.height / 2;
  await p.mouse.move(moveCenterX, moveCenterY);
  await p.mouse.down();
  await p.mouse.move(moveCenterX + 25, moveCenterY, { steps: 5 });
  await p.waitForTimeout(100);
  await p.mouse.up();
  await p.waitForTimeout(100);
}

// Same ownership/creation shortcuts the sibling idle tests' own comments
// explain in full.
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
const seller = (await fetchJson(page, '/api/sellers/me')).body.seller;

const templateCreated = await fetchJson(page, '/api/catalog', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    templateId: TEMPLATE_ID,
    name: 'Idle Lean Randomization Test Wall',
    color: '#665544',
    dimensions: { width: 1.0, depth: 1.0, height: 2.0 },
    sellerId: seller.sellerId,
    priceCents: 500,
    metadata: { leanTarget: { offsetXM: 0, offsetYM: 0.3, heightM: 1.0, facingRad: Math.PI } },
  }),
});
console.log('leanable wall template created (status should be 201):', templateCreated.status, templateCreated.body);

const builder = (await fetchJson(page, '/api/builders/me')).body.builder;

const landletCreated = await fetchJson(page, '/api/landlets', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    landletId: LANDLET_ID,
    name: 'Idle Lean Randomization Landlet',
    areaM2: 1000,
    status: 'claimed',
    ownerBuilderId: builder.builderId,
  }),
});
console.log('landlet created at the default (0,0) center (status should be 201):', landletCreated.status);

const WALL_X = 10;
const WALL_Y = 10;
const placed = await fetchJson(page, '/api/instances/batch', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    instances: [{
      templateId: TEMPLATE_ID,
      landletId: LANDLET_ID,
      x: WALL_X,
      y: WALL_Y,
      z: 1.0,
      rotationZ: 0,
    }],
  }),
});
console.log('wall instance placed (status should be 201):', placed.status, placed.body);

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

await deflectMoveJoystick(page);
const AVATAR_X = WALL_X;
const AVATAR_Y = WALL_Y - 2;
await page.evaluate(([x, y]) => {
  window.__testTeleportShopAvatar(x, y, 0);
  window.__testForceShopProximityCheck();
}, [AVATAR_X, AVATAR_Y]);
await page.waitForTimeout(500); // lets the just-forced landlet instance load actually finish
// #4802: the fixed 500 ms is a guess at the load, and the wall can stream in later (seen on CI and on a loaded machine; the
// sibling shop-idle-lean-pose.test.mjs hit the same thing in #4176). Wait until the wall is really findable from here
// before the first episode, so an episode never starts before it exists.
await page.waitForFunction(([x, y]) => window.__testFindShopIdleInteractionTarget(x, y)?.kind === 'lean', [AVATAR_X, AVATAR_Y], { timeout: 60000 });

// Drives several real idle episodes in a row (deflect to end one episode
// and re-arm the idle timer, wait out the idle delay plus a margin, read
// the settle delay this fresh episode randomized, repeat) and confirms
// more than one distinct delay value shows up -- plus, within one
// episode, that blend stays exactly 0 until settleElapsedS first reaches
// settleDelayS. Same approach shop-idle-sit-randomization.test.mjs's own
// part 2 already uses for sit.
const EPISODE_SAMPLES = 6;
const settleDelays = new Set();
let sawBlendHeldAtZeroDuringSettle = false;
for (let i = 0; i < EPISODE_SAMPLES; i++) {
  // #4281: ends the previous episode with a real deflection, waits for the avatar to stand still, puts it back at the
  // exact same spot (the deflection displaces it by a small real amount, and this spot's margin to the 3 m search radius
  // is only 0.7 m), and waits for this fresh episode to pick the wall; an episode that started empty is started again.
  await startIdleEpisodeAt(page, { deflect: deflectMoveJoystick, x: AVATAR_X, y: AVATAR_Y, kind: 'lean' });
  const rightAfterSelection = await page.evaluate(() => window.__testShopLeanPose());
  settleDelays.add(Math.round(rightAfterSelection.settleDelayS * 1000)); // ms, so float noise doesn't fracture the set
  if (rightAfterSelection.settleElapsedS < rightAfterSelection.settleDelayS && rightAfterSelection.blend === 0) {
    sawBlendHeldAtZeroDuringSettle = true;
  }
}
console.log(`lean settle delay took ${settleDelays.size} distinct value(s) across ${EPISODE_SAMPLES} episodes (should be > 1):`, [...settleDelays]);
console.log('lean blend observed held at exactly 0 during at least one settle window (should be true):', sawBlendHeldAtZeroDuringSettle);

const pass =
  landletCreated.status === 201 &&
  placed.status === 201 &&
  settleDelays.size > 1 &&
  sawBlendHeldAtZeroDuringSettle &&
  errors.length === 0;

await finish(session.browser, {
  pass,
  label: '#2480: lean settle timing is randomized across repeated idle episodes',
  errors,
});
