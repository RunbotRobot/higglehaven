// #5782 (other people drawn from far off): someone beyond the near ring (here 150 m away, three cells out) is not in the near list but is
// drawn from the far ring: the report asks for it, and two instanced meshes hold them (clothes and heads). Someone out of reach (a kilometre away) is not drawn.
// The far figure wears what the near body wears: nothing is said of someone in the default body, and someone who puts on an avatar of their own
// is drawn as "their own" within a snapshot or two.
// Within reach in another area: a person 24 m away who stands on a lándlet, seen from open ground, is drawn by the near ring.
// The handovers: a person who comes into reach is drawn by the near ring and no longer by the far one, at once; a person who walks out
// of reach has a far figure stand where they were last seen as their avatar goes, and is at no moment drawn by neither.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// This machine's own D1, the one this file's wrangler dev serves (never a remote database: --local). The server has the same file
// open, so a write can find it busy: tried a few times.
function localSql(statement) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'higglehaven-db', '--local', '--json', '--command', statement], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return JSON.parse(out.slice(out.indexOf('[')))[0]?.results ?? [];
    } catch (err) {
      if (attempt >= 4) throw err;
      execFileSync('sleep', ['3']);
    }
  }
}

const LABEL_A = 'FarRingA';
const LABEL_B = 'FarRingB';
const LANDLET_ID = 'far-ring-suite-landlet';

const sessionA = await launchPage({ promptAnswer: LABEL_A });
const sessionB = await launchPage({ promptAnswer: LABEL_B });
const pageA = sessionA.page;
const pageB = sessionB.page;

async function fetchJson(page, path, options) {
  return page.evaluate(async ([p, opts]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(p, opts);
        return { status: res.status, body: await res.json() };
      } catch (err) {
        if (attempt > 0) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }, [path, options]);
}

await chooseIdentity(pageA, { mode: 'build', label: LABEL_A, isNew: true });
const builderA = (await fetchJson(pageA, '/api/builders/me')).body.builder;
const created = await fetchJson(pageA, '/api/landlets', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Far Ring Landlet', areaM2: 1000, status: 'claimed', ownerBuilderId: builderA.builderId }),
});
await chooseIdentity(pageB, { mode: 'build', label: LABEL_B, isNew: true });
const builderB = (await fetchJson(pageB, '/api/builders/me')).body.builder;

async function enterShopAndLand(page) {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('body.shop-ready', { timeout: 15000 });
  await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => window.__testToggleShopFlight()); // stops the spawn orbit and lands
  await page.waitForTimeout(2500);
}
await enterShopAndLand(pageA);
await enterShopAndLand(pageB);

// Just outside the lándlet (about 16 m a side), 4 m apart, either side of the cell edge at y = 0: cell 0:-1 and cell 0:0.
await pageA.evaluate(() => window.__testTeleportShopAvatar(24, -2));
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 2));

const seen = (page, builderId) => page.evaluate((id) => (window.__shopOtherAvatars || []).some((a) => a.builderId === id), builderId);
async function waitSeen(page, builderId, want) {
  for (let i = 0; i < 120; i += 1) {
    if ((await seen(page, builderId)) === want) return true;
    await page.waitForTimeout(500);
  }
  return false;
}


const nearSeen = (page, builderId) => page.evaluate((id) => (window.__shopOtherAvatars || []).some((a) => a.builderId === id), builderId);
const farCount = (page) => page.evaluate(() => (window.__shopFarPeopleCount ? window.__shopFarPeopleCount() : 0));
async function waitFar(want) {
  for (let i = 0; i < 80; i += 1) {
    await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
    // The far ring can show the mover a poll or two before the near list lets them go, so a pass needs both.
    if ((await farCount(pageA)) === want && (want === 0 || !(await nearSeen(pageA, builderB.builderId)))) return true;
    await pageA.waitForTimeout(500);
  }
  return false;
}
await pageA.evaluate(() => window.__testTeleportShopAvatar(24, -2));
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
const farDrawn = await waitFar(1);
const notNear = !(await nearSeen(pageA, builderB.builderId));
console.log('150 m away: drawn far', farDrawn, 'not in the near list', notNear);

// How the far person is drawn. In the default body: no word about them (the figure wears the default body's own colours). Then they put
// on an avatar of their own (written straight into this machine's database: a template with a model, equipped), and the far ring says so.
const farLook = () => pageA.evaluate(() => (window.__shopFarPeople ? window.__shopFarPeople() : []).map((p) => p.look ?? null));
const defaultLook = await farLook();
console.log('in the default body (should be [null]):', JSON.stringify(defaultLook));
localSql("INSERT OR IGNORE INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, model_url) VALUES ('far-ring-own-avatar', 'Far Ring Own Avatar', '#aaaaaa', 1, 1, 2, 0, NULL, '/models/far-ring-own-avatar.glb')");
localSql(`UPDATE builders SET equipped_avatar_template_id = 'far-ring-own-avatar' WHERE builder_id = '${builderB.builderId}'`);
let ownLook = [];
for (let i = 0; i < 80; i += 1) {
  await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
  ownLook = await farLook();
  if (ownLook.length === 1 && ownLook[0] === 'own') break;
  await pageA.waitForTimeout(500);
}
console.log('after putting on an avatar of their own (should be ["own"]):', JSON.stringify(ownLook));
// #5782 (leaf d): and when that avatar has a stored far figure (here a static model of the world's, standing in for the baked still figure),
// the far ring names the file and the page draws that figure in place of the neutral one: the figure is drawn, and the neutral meshes hold nobody.
localSql("UPDATE catalog_templates SET model_far_url = '/models/chair.glb' WHERE template_id = 'far-ring-own-avatar'");
let figureDrawn = [];
let neutralDrawn = null;
for (let i = 0; i < 80; i += 1) {
  await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 150));
  figureDrawn = await pageA.evaluate(() => (window.__shopFarPeople ? window.__shopFarPeople() : []).map((p) => [p.figure ?? null, Boolean(p.figureDrawn)]));
  neutralDrawn = await pageA.evaluate(() => (window.__shopFarPeopleCount ? window.__shopFarPeopleCount() : null));
  if (figureDrawn.length === 1 && figureDrawn[0][0] === '/models/chair.glb' && figureDrawn[0][1] && neutralDrawn === 0) break;
  await pageA.waitForTimeout(500);
}
console.log('with a far figure stored for that avatar (should be [["/models/chair.glb",true]] and no neutral figure drawn):', JSON.stringify(figureDrawn), 'neutral drawn:', neutralDrawn);
const figureOk = figureDrawn.length === 1 && figureDrawn[0][0] === '/models/chair.glb' && figureDrawn[0][1] === true && neutralDrawn === 0;
localSql("UPDATE catalog_templates SET model_far_url = NULL WHERE template_id = 'far-ring-own-avatar'");
localSql(`UPDATE builders SET equipped_avatar_template_id = NULL WHERE builder_id = '${builderB.builderId}'`);
const lookOk = defaultLook.length === 1 && defaultLook[0] === null && ownLook.length === 1 && ownLook[0] === 'own' && figureOk;

// The handovers between the two rings (the next slice of #5782). What page A draws of B is watched a few times a second:
// `near` (the avatar, until its fog has cleared) and `far` (a far figure of any size worth seeing).
const drawnOfB = () => pageA.evaluate((id) => {
  const entry = (window.__shopOtherAvatars || []).find((a) => a.builderId === id);
  const far = (window.__shopFarPeople ? window.__shopFarPeople() : []).filter((p) => p.size > 0.05);
  return { near: Boolean(entry), leaving: Boolean(entry?.departing), y: entry ? entry.y : null, far: far.length };
}, builderB.builderId);
const trades = () => pageA.evaluate(() => (window.__shopHandoverTrades ? window.__shopHandoverTrades() : { arrive: 0, depart: 0 }));
// Watches for `ms`, keeping B where they are (a teleport to the same spot is a report), and answers the longest stretch for which
// `test(sample)` held, with what was seen at the end.
async function watch(ms, bSpot, test, tradesAtStart = null) {
  const started = Date.now();
  let longest = 0;
  let since = null;
  let last = null;
  let lastKept = 0;
  const seenStates = new Set();
  // How many times an avatar has traded places with its far figure (resolving on the spot, without fog, #6024), as the page counts
  // them: the trade lasts 0.7 s, so it is counted, not caught by a sample.
  const tradesBefore = tradesAtStart ?? await trades();
  while (Date.now() - started < ms) {
    if (Date.now() - lastKept > 1500) { lastKept = Date.now(); await pageB.evaluate(([x, y]) => window.__testTeleportShopAvatar(x, y), bSpot); }
    last = await drawnOfB();
    seenStates.add(`${last.near ? 'near' : ''}${last.far ? '+far' : ''}` || 'nothing');
    const now = Date.now();
    if (test(last)) { since ??= now; longest = Math.max(longest, now - since); } else since = null;
    await pageA.waitForTimeout(200);
  }
  const tradesAfter = await trades();
  return { longest, last, tradedIn: tradesAfter.arrive - tradesBefore.arrive, tradedOut: tradesAfter.depart - tradesBefore.depart, seen: [...seenStates] };
}

// Into reach: B, drawn from far off at 150 m, comes to 4 m away. The avatar arrives and the far figure goes; the two are drawn together
// only for the blink it takes the figure to shrink, and the figure does not come back while a far list a few seconds old still names B.
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 2));
const arrived = await waitSeen(pageA, builderB.builderId, true);
const together = await watch(16000, [24, 2], (d) => d.near && d.far > 0);
console.log('NOTE: into reach: the avatar arrived', arrived, '| longest drawn twice (ms, should be under 2500):', together.longest, '| at the end', JSON.stringify(together.last), '| seen', JSON.stringify(together.seen));
const intoReachOk = arrived && together.longest < 2500 && together.last.near && together.last.far === 0;

// Out of reach on foot: B stands 4 m inside the edge of A's ring (y = 64), is seen there, and steps 6 m past it. A far figure stands
// where B was last seen as the avatar goes into its fog: B is never drawn by neither ring, and the figure stays (it does not blink
// out while the far lists catch up).
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 60));
let atEdge = false;
for (let i = 0; i < 60 && !atEdge; i += 1) {
  await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 60));
  const d = await drawnOfB();
  atEdge = d.near && !d.leaving && Math.abs(d.y - 60) < 1;
  if (!atEdge) await pageA.waitForTimeout(500);
}
const tradesBeforeStepOut = await trades(); // read before the step, so a trade that follows it at once is counted
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 70));
const vanished = await watch(24000, [24, 70], (d) => !d.near && d.far === 0, tradesBeforeStepOut);
// Once the far figure stands, it stays: the last seconds of the watch must not have lost it.
const stays = await watch(6000, [24, 70], (d) => d.far === 0);
console.log('NOTE: out of reach on foot: seen at the edge', atEdge, '| longest drawn by neither ring (ms, should be under 1500):', vanished.longest, '| at the end', JSON.stringify(vanished.last), '| seen', JSON.stringify(vanished.seen), '| then without a far figure for (ms, should be 0):', stays.longest);
const outOfReachOk = atEdge && vanished.longest < 1500 && !vanished.last.near && vanished.last.far === 1 && stays.longest === 0 && vanished.tradedOut === 1;
console.log('NOTE: out of reach on foot: the avatar traded places with its far figure on the spot, without fog (times, should be 1):', vanished.tradedOut);

// Back into reach from a few steps away (#6024, the owner's recording): B, a far figure 6 m past the edge, steps 8 m back inside it.
// The figure does not shrink to nothing beside a patch of fog while the avatar arrives somewhere else: the avatar starts where the
// figure stands and resolves in there, without fog, while the figure stays whole. Nobody is drawn by neither ring at any moment.
const tradesBeforeStepBack = await trades();
await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 62));
const steppedBack = await watch(12000, [24, 62], (d) => !d.near && d.far === 0, tradesBeforeStepBack);
console.log('NOTE: back into reach from 8 m: longest drawn by neither ring (ms, should be 0):', steppedBack.longest, '| traded places without fog (times, should be 1):', steppedBack.tradedIn, '| at the end', JSON.stringify(steppedBack.last), '| seen', JSON.stringify(steppedBack.seen));
const steppedBackOk = steppedBack.longest === 0 && steppedBack.tradedIn === 1 && steppedBack.last.near && steppedBack.last.far === 0;

// Within reach in another area (the next slice of #5782): B stands on the lándlet, A on open ground 24 m away. They report different
// areas, so the near ring, which answers for one area, used to leave B to the far ring: a person a few steps away drawn as a far
// figure. Now B is drawn by the near ring, as the person they are, and by the far ring not at all.
await pageB.evaluate(() => window.__testTeleportShopAvatar(0, 0));
let reached = null;
for (let i = 0; i < 80; i += 1) {
  if (i % 3 === 0) await pageB.evaluate(() => window.__testTeleportShopAvatar(0, 0));
  reached = await drawnOfB();
  // Seen where they now stand (they were near already, a moment ago, at another place), by the near ring alone.
  if (reached.near && !reached.leaving && reached.far === 0 && Math.abs(reached.y) < 1) break;
  await pageA.waitForTimeout(500);
}
const areaOfB = (await fetchJson(pageB, '/api/presence/me')).body?.presence?.landletId ?? null;
const areaOfA = (await fetchJson(pageA, '/api/presence/me')).body?.presence?.landletId ?? null;
console.log('NOTE: 24 m away in another area: drawn', JSON.stringify(reached), '| B reports', areaOfB, '| A reports', areaOfA);
// B stands on a lándlet (two overlap at the origin in this suite, so which one is not fixed) and A on a square of open ground: two areas.
const reachOk = Boolean(reached?.near) && reached.far === 0 && Math.abs(reached.y) < 1
  && typeof areaOfB === 'string' && !areaOfB.startsWith('cell:') && typeof areaOfA === 'string' && areaOfA.startsWith('cell:');

async function waitGone() {
  for (let i = 0; i < 80; i += 1) {
    await pageB.evaluate(() => window.__testTeleportShopAvatar(24, 1500));
    if ((await farCount(pageA)) === 0) return true;
    await pageA.waitForTimeout(500);
  }
  return false;
}
const farGone = await waitGone();
console.log('1.5 km away: no longer drawn', farGone);

const errors = [...sessionA.errors, ...sessionB.errors];
const pass = created.status === 201 && farDrawn && notNear && lookOk && intoReachOk && outOfReachOk && steppedBackOk && reachOk && farGone && errors.length === 0;
await sessionB.browser.close();
await finish(sessionA.browser, { pass, label: '#5782: a person beyond the near ring is drawn from the far ring, is handed over to the near ring and back without being drawn twice or not at all, and is not drawn once out of reach', errors });
