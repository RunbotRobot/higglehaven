#!/usr/bin/env node
// #3902 / #3403: what Shop asks the GPU to draw each frame, and how long frames take, on the live
// site (or a local server). A frame that costs seconds in headless Chromium is software GL being
// asked for too much: this names the draw call. Wraps the WebGL draw calls with an init script and
// prints, for a few frames spread over the run, the draw calls, triangles (instances counted) and
// the biggest single draw, with the frame time.
//
//   node scripts/live-frame-cost.mjs --name higglehaven10 [--seconds 35] [--url https://...] [--phone] [--max-triangles N]
//   node scripts/live-frame-cost.mjs --name higglehaven10 --phone --card   (#5495: Shop, standing still: the frames with no product card open, then with the nearest product's card open and its own view turning; what the view adds is the difference)
//   node scripts/live-frame-cost.mjs --name higglehaven10 --phone --tp central-mosaic-002 --seconds 12   (#5018: stand over a lándlet, fly, and print each second of the arrival)
//   node scripts/live-frame-cost.mjs --url http://127.0.0.1:8787 --email <seeded account> --mode build [--batching off]
//   node scripts/live-frame-cost.mjs --url http://127.0.0.1:8787 --email <seeded account> --at starter-landlet --descend 66,22   (#5251: what a change of model version costs: sink over a lándlet and climb back, one line per change)
//   node scripts/live-frame-cost.mjs --name higglehaven10 --at central-mosaic-012 --stations "0,-25,0;0,-6,0" --settle 32 --mid-cap 600000 [--full-cap 600000] [--soft-cap 1200000] --shot-dir <dir>
//       (#5747: each spot read as shipped, then again with the middle version's triangle budget, the full version's, or both, held to
//       the figure given, on this page only: triangles a frame, the versions shown, how large on screen each version is drawn, a still of each)
//       (--soft-cap N holds the soft budget under the middle version's, #5985; 1200000, the hard figure, reads the spot without it)
//
// #3929: --mode build opens Build instead of Shop and reports a table per phase (entering, standing
// still, orbiting, selecting everything and, on a local server only (#5692), moving it and undoing the move), against a lándlet seeded by
// scripts/seed-heavy-landlet.mjs. --email signs in as that throwaway local account (password is the
// seed script's) instead of the fleet login, and only works on localhost.
//
// --phone (#3935) slows the CPU 4x and uses a home-wifi phone connection (see PHONE_PROFILE in
// scripts/live-site-lib.mjs) and prints what that profile can and cannot tell: triangles and draw
// calls per frame are the GPU proxy that holds on any machine; the frame time is software GL.
//
// --max-triangles N (#3935) is the budget for the GPU proxy: after the run it prints the most triangles
// any frame asked for and exits 2 when that passes N, so a PR can say "within budget" in one line.
//
// Signs in with the fleet login like scripts/live-site.mjs (the session's proxy adds the fleet key;
// nothing is printed or stored). Standing still at the arrival spot in Shop at 390x844.
import { chromium } from 'playwright';
import { PHONE_PROFILE, applyProfile } from './live-site-lib.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const name = flag('--name', null);
const email = flag('--email', null);
const mode = flag('--mode', 'shop');
if (!['shop', 'build', 'sell'].includes(mode)) { console.error('live-frame-cost: --mode must be shop, build or sell'); process.exit(1); }
if (!email && (!name || !/^higglehaven\d+$/.test(name))) { console.error('live-frame-cost: --name higglehaven<N> is required (this session\'s name), or --email for a local account'); process.exit(1); }
const base = flag('--url', 'https://higglehaven.com').replace(/\/$/, '');
const seconds = Number(flag('--seconds', 35));
const shotDir = flag('--shot-dir', null); // #3929: PNGs of the settled view and the view after the undo
const phone = args.includes('--phone');
const maxTriangles = flag('--max-triangles', null);
const cardMode = args.includes('--card'); // #5495
const stationsArg = flag('--stations', null); // #5577: Shop, on the ground at fixed spots round a lándlet: --stations "x,y,yawDeg;x,y,yawDeg" with --tp <landletId> or --at <landletId>
const descendArg = flag('--descend', null); // #5251: Shop, above a lándlet: --descend "66,22[,3]" sinks from 66 m to 22 m (at 3 m/s) and climbs back, with --at <landletId>
const fadeSlow = flag('--fade-slow', null); // #5251: opens Shop with ?fadeSlow=N, every version fade N times slower (1 to 30), for stills
// #5904: --batch-cell <metres> opens the page with Shop's batches split by that ground cell (0 is one batch a product, as before
// the split), for a figure with and without it from the same spots. The page's own hook is called the moment the page defines it,
// which is before any lándlet loads.
const batchCell = flag('--batch-cell', null);
const tpLandlet = flag('--tp', null); // #5018: Shop only: stand the avatar at the middle of this lándlet and take off, then report each second
if (maxTriangles !== null && !(Number(maxTriangles) > 0)) { console.error('live-frame-cost: --max-triangles needs a number above zero'); process.exit(1); }

const launch = {};
if (process.env.PLAYWRIGHT_CHROMIUM_PATH) launch.executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
if (process.env.HTTPS_PROXY && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(base)) launch.proxy = { server: process.env.HTTPS_PROXY };
const browser = await chromium.launch(launch);
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(base);
if (email && !isLocal) { console.error('live-frame-cost: --email only works against a local server'); process.exit(1); }
const login = email
  ? await context.request.post(`${base}/api/auth/login`, { data: { email, password: process.env.SEED_PASSWORD || 'heavy-landlet-seed-password-123' } })
  : await context.request.post(`${base}/api/auth/fleet-login`, { data: { name } });
if (!login.ok()) { console.error(`live-frame-cost: login answered ${login.status()}`); await browser.close(); process.exit(1); }
if (mode === 'build' || mode === 'sell') await context.addInitScript((m) => { try { sessionStorage.setItem('higglehaven.startMode', m); } catch { /* private window */ } }, mode);
const page = await context.newPage();
if (phone) {
  await applyProfile(await context.newCDPSession(page), PHONE_PROFILE);
  console.log(`Profile: phone (CPU ${PHONE_PROFILE.cpuSlowdown}x slower, ${PHONE_PROFILE.latencyMs} ms, ${PHONE_PROFILE.downKbps / 1000}/${PHONE_PROFILE.upKbps / 1000} Mbps). ${PHONE_PROFILE.limits}`);
} else {
  console.log('Profile: none (a cloud machine: fast CPU, software GL). Add --phone for a phone-like CPU and connection.');
}
if (batchCell !== null) {
  await page.addInitScript((metres) => {
    let hook;
    Object.defineProperty(window, '__testSetShopBatchCellM', { configurable: true, get: () => hook, set: (fn) => { hook = fn; fn(metres); } });
  }, Number(batchCell));
  console.log(`Batches split by a ground cell of ${Number(batchCell)} m (0 is one batch a product).`);
}
await page.addInitScript(() => {
  const state = window.__frameCost = { draws: [], frames: [] };
  const wrap = (proto) => {
    for (const method of ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced']) {
      const original = proto[method];
      proto[method] = function (mode, a, b, c, d) {
        let count; let instances = 1;
        if (method === 'drawElements') count = a;
        else if (method === 'drawElementsInstanced') { count = a; instances = d; }
        else if (method === 'drawArrays') count = b;
        else { count = b; instances = c; }
        state.draws.push([mode, count, instances]);
        return original.call(this, mode, a, b, c, d);
      };
    }
  };
  // #5018: what a frame can wait on besides drawing: shader programs linked, textures and buffers uploaded. Counted with the
  // bytes sent and the time the call took on this machine (the counts and bytes hold on any machine; the time does not).
  state.uploads = [];
  // #5018: Chrome's long animation frames (a frame over 50 ms) say how much of the frame was script, which script (function and
  // position in the bundle) and how much was style and layout; what is left of the frame is drawing, which is the GPU's.
  state.loaf = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        state.loaf.push({
          at: Math.round(e.startTime), ms: Math.round(e.duration), blockingMs: Math.round(e.blockingDuration),
          renderStartMs: Math.round(e.renderStart - e.startTime), styleLayoutMs: Math.round(e.startTime + e.duration - (e.styleAndLayoutStart || (e.startTime + e.duration))),
          scripts: e.scripts.map((sc) => ({ ms: Math.round(sc.duration), invoker: sc.invoker, fn: sc.sourceFunctionName, url: String(sc.sourceURL).split('/').pop(), pos: sc.sourceCharPosition, forcedMs: Math.round(sc.forcedStyleAndLayoutDuration) })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch { /* an older Chrome has no long-animation-frame */ }
  const timed = (proto, method, kind, bytesOf) => {
    const original = proto[method];
    if (!original) return;
    proto[method] = function (...callArgs) {
      const t0 = performance.now();
      const out = original.apply(this, callArgs);
      state.uploads.push({ at: Math.round(t0), kind, bytes: bytesOf(callArgs), ms: Math.round((performance.now() - t0) * 10) / 10 });
      return out;
    };
  };
  const sizeOfData = (d) => (d && typeof d === 'object' ? (d.byteLength ?? 0) : 0);
  const wrapUploads = (proto) => {
    timed(proto, 'linkProgram', 'program', () => 0);
    timed(proto, 'bufferData', 'buffer', (a) => sizeOfData(a[1]));
    timed(proto, 'bufferSubData', 'buffer', (a) => sizeOfData(a[2]));
    timed(proto, 'texImage2D', 'texture', (a) => sizeOfData(a[a.length - 1]) || (a[3] && a[4] ? a[3] * a[4] * 4 : 0));
    timed(proto, 'texSubImage2D', 'texture', (a) => sizeOfData(a[a.length - 1]) || 0);
  };
  wrapUploads(WebGLRenderingContext.prototype);
  if (window.WebGL2RenderingContext) wrapUploads(WebGL2RenderingContext.prototype);
  wrap(WebGLRenderingContext.prototype);
  if (window.WebGL2RenderingContext) wrap(WebGL2RenderingContext.prototype);
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    const triangles = state.draws.reduce((sum, [mode, count, instances]) => sum + (mode === 4 ? count / 3 : mode === 5 || mode === 6 ? count - 2 : 0) * instances, 0);
    const biggest = state.draws.reduce((best, d) => (d[1] * d[2] > best[1] * best[2] ? d : best), [0, 0, 1]);
    state.frames.push({ ms: Math.round(now - last), draws: state.draws.length, triangles: Math.round(triangles), biggestDraw: `${biggest[1]} indices x ${biggest[2]} instances` });
    state.draws = [];
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const summarise = (label, frames) => {
  if (!frames.length) return `${label}: no frames`;
  const longest = Math.max(...frames.map((f) => f.ms));
  const worst = frames.reduce((a, f) => (f.triangles > a.triangles ? f : a), frames[0]);
  return `${label}: ${frames.length} frames, longest ${longest} ms, most draws ${Math.max(...frames.map((f) => f.draws))}, most triangles ${worst.triangles}, biggest draw ${worst.biggestDraw}`;
};
const enteredAt = Date.now();
await page.goto(fadeSlow ? `${base}${base.includes('?') ? '&' : '/?'}fadeSlow=${encodeURIComponent(fadeSlow)}` : base, { waitUntil: 'domcontentloaded' });
if (mode === 'build') {
  // Build is ready when every placement of the seeded lándlet has a mesh.
  await page.waitForFunction(() => (window.__testProductPositions?.().length ?? 0) > 100, null, { timeout: 180000 });
  await page.waitForTimeout(2000);
  console.log(`entered Build and built ${await page.evaluate(() => window.__testProductPositions().length)} meshes in ${Math.round((Date.now() - enteredAt) / 1000)} s`);
  // #3929 item 4: the frames during entering (from the page opening to the last mesh built), so a
  // long gap while the wall is built shows up as a longest frame, not only as seconds of waiting.
  const enteringFrames = await page.evaluate(() => window.__frameCost.frames.slice());
  console.log(summarise('entering Build (page open to meshes built)', enteringFrames));
  // #4003: where in the entering window the heavy frames sit (time since the first frame, summed from the
  // frame gaps), so "the worst frame" can be told apart from "every frame until the hold-back applies".
  let clock = 0;
  const timeline = enteringFrames.map((f, i) => { clock += f.ms; return { i, atMs: clock, ms: f.ms, triangles: f.triangles, draws: f.draws }; });
  const heaviest = [...timeline].sort((a, b) => b.triangles - a.triangles).slice(0, 6).sort((a, b) => a.i - b.i);
  console.log(`  heaviest entering frames (frame #, at ms, gap ms, triangles, draws): ${heaviest.map((f) => `#${f.i} at ${f.atMs} ${f.ms} ${f.triangles} ${f.draws}`).join(' | ')}`);
  const over = enteringFrames.filter((f) => f.triangles > 1200000).length;
  console.log(`  entering frames over 1.2 M triangles: ${over} of ${enteringFrames.length}`);
  // #4003: --trace prints the entering frames over --trace-over triangles (default 1,200,000, Shop's budget)
  // with the time into the window, the draw calls and how many items were held back or drawn, so the worst
  // frame can be placed (before the hold applies, or the protected near ring).
  if (args.includes('--trace')) {
    const over = Number(flag('--trace-over', 1200000));
    let at = 0;
    for (const [i, f] of enteringFrames.entries()) {
      at += f.ms;
      if (f.triangles > over) console.log(`  frame ${i} at ${Math.round(at)} ms: ${f.ms} ms, ${f.draws} draws, ${f.triangles} triangles`);
    }
  }
  // #3929: --batching off draws every item as its own object (src/build/batching.js), for the "before".
  if (flag('--batching', 'on') === 'off') await page.evaluate(() => window.__testSetBuildBatching?.(false));
} else if (mode === 'sell') {
  // #3929: Sell's showroom is ready when every product has a mesh (--products N on the seed).
  const expected = Number(flag('--products', 50));
  await page.waitForFunction((n) => (window.__testSellerShowcaseCount?.() ?? 0) >= n, expected, { timeout: 240000 });
  await page.waitForTimeout(3000);
  console.log(`entered Sell and built ${await page.evaluate(() => window.__testSellerShowcaseCount())} showroom meshes in ${Math.round((Date.now() - enteredAt) / 1000)} s`);
} else {
  await page.waitForSelector('body.shop-ready', { timeout: 60000 });
}

const answer = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), 60000))]);
const frameCount = () => answer(page.evaluate(() => window.__frameCost.frames.length));
async function phase(label, run) {
  const from = await frameCount();
  if (from === null) { console.log(`${label}: the page did not answer`); return; }
  await run();
  const frames = await answer(page.evaluate((start) => window.__frameCost.frames.slice(start), from));
  console.log(frames ? summarise(label, frames) : `${label}: the page did not answer for 60 s (main thread stalled)`);
}

if (mode === 'shop' && tpLandlet) {
  // #5018: the owner's recording showed frames of 150 to 290 ms while walls loaded on arrival. Frame time is software GL
  // here, so the second-by-second table is read for WHEN the draw calls and triangles jump, not for the milliseconds.
  await page.waitForSelector('body.shop-ready', { timeout: 90000 });
  const at = await page.evaluate(async (landletId) => {
    const res = await fetch(`/api/landlets/${encodeURIComponent(landletId)}`, { credentials: 'include' });
    if (!res.ok) return { error: `GET /api/landlets/${landletId} answered ${res.status}` };
    const body = await res.json();
    const landlet = body.landlet || body;
    window.__testEndShopSpawnOrbit?.(); // #5251: or the arrival orbit undoes the teleport a frame later
    window.__testTeleportShopAvatar?.(landlet.center.x, landlet.center.y, 0);
    window.__testForceShopProximityCheck?.();
    return { x: landlet.center.x, y: landlet.center.y };
  }, tpLandlet);
  if (at.error) { console.error(`live-frame-cost: ${at.error}`); await browser.close(); process.exit(1); }
  const loadedFiles = [];
  page.on('response', (response) => {
    const url = response.url();
    if (/\.(glb|gltf|bin|png|jpg|webp|ktx2)(\?|$)/i.test(url) || /\/api\/(models|assets|catalog)/.test(url)) loadedFiles.push({ at: Date.now(), url: url.replace(/^https?:\/\/[^/]+/, '').slice(0, 90), bytes: Number(response.headers()['content-length'] || 0), type: response.headers()['content-type'] || '' });
  });
  const startedAt = Date.now();
  const from = await frameCount();
  const arrivalAt = await answer(page.evaluate(() => Math.round(performance.now())));
  await page.touchscreen.tap(195, 420);
  await page.waitForTimeout(90);
  await page.touchscreen.tap(195, 420);
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const frames = await answer(page.evaluate((start) => window.__frameCost.frames.slice(start), from));
  if (!frames) console.log('The page did not answer for 60 s: the main thread is stalled.');
  else {
    console.log(`arrival over ${tpLandlet}: ${frames.length} frames in ${seconds} s after taking off`);
    const uploads = await answer(page.evaluate((start) => window.__frameCost.uploads.filter((u) => u.at >= start), arrivalAt));
    if (uploads) {
      const perSecond = new Map();
      for (const u of uploads) {
        const sec = Math.floor((u.at - arrivalAt) / 1000);
        const row = perSecond.get(sec) || { program: 0, programMs: 0, buffer: 0, bufferKb: 0, texture: 0, textureKb: 0, slowest: 0 };
        row[u.kind] += 1; row[`${u.kind}${u.kind === 'program' ? 'Ms' : 'Kb'}`] += u.kind === 'program' ? u.ms : Math.round(u.bytes / 1024);
        row.slowest = Math.max(row.slowest, u.ms);
        perSecond.set(sec, row);
      }
      console.log('  uploads per second (programs linked, buffers and textures sent, the slowest single call on this machine):');
      for (const [sec, r] of [...perSecond].sort((x, y) => x[0] - y[0])) console.log(`    second ${sec}: ${r.program} programs linked (${Math.round(r.programMs)} ms), ${r.buffer} buffer uploads (${r.bufferKb} KB), ${r.texture} texture uploads (${r.textureKb} KB), slowest call ${r.slowest} ms`);
    }
    const loaf = await answer(page.evaluate((start) => window.__frameCost.loaf.filter((e) => e.at >= start), arrivalAt));
    if (loaf) {
      const worst = loaf.sort((x, y) => y.ms - x.ms).slice(0, 8);
      console.log(`  long animation frames: ${loaf.length}; the ${worst.length} longest (script time, then where the frame's render step began):`);
      for (const e of worst) console.log(`    ${e.ms} ms at ${e.at - arrivalAt} (blocking ${e.blockingMs}, render began after ${e.renderStartMs} ms): ` + (e.scripts.map((sc) => `${sc.ms} ms ${sc.invoker || sc.fn || '?'} ${sc.url}@${sc.pos}${sc.forcedMs ? ` (forced layout ${sc.forcedMs})` : ''}`).join(' | ') || 'no script'));
    }
    console.log(`  files fetched during the arrival: ${loadedFiles.length}, ${Math.round(loadedFiles.reduce((n, f) => n + f.bytes, 0) / 1024)} KB`);
    for (const f of loadedFiles.slice(0, 40)) console.log(`    +${((f.at - startedAt) / 1000).toFixed(1)} s ${Math.round(f.bytes / 1024)} KB ${f.url}`);
    let t = 0; let bucket = []; let second = 0;
    const flush = () => { if (bucket.length) console.log(`  second ${second}: ${bucket.length} frames, longest ${Math.max(...bucket.map((f) => f.ms))} ms, most draws ${Math.max(...bucket.map((f) => f.draws))}, most triangles ${Math.max(...bucket.map((f) => f.triangles))}`); };
    for (const f of frames) { t += f.ms; if (Math.floor(t / 1000) !== second) { flush(); bucket = []; second = Math.floor(t / 1000); } bucket.push(f); }
    flush();
  }
} else if (mode === 'shop' && descendArg) {
  // #5251: what a change of model version costs a frame. The avatar is held above the middle of a lándlet looking down, the way
  // every arrival comes in, and sunk from the first height to the second at a steady speed, then raised back; a line is printed
  // whenever the versions shown change or a fade is running: placements on each version, fades running and started, the extra
  // triangles the fades hold, and the most triangles and draw calls any frame asked for since the line before. Height is how
  // a small local world crosses the far and middle sizes at all: on the ground the camera cannot get far enough from a wall
  // (the walkable world is a few tens of metres), which is why six tries at a ground walk never caught a fade. Triangles and
  // draw calls hold on any machine; milliseconds do not. With --fade-slow N and --shot-dir, a still is saved while a fade runs.
  await page.waitForSelector('body.shop-ready', { timeout: 90000 });
  const atId = flag('--at', tpLandlet);
  if (!atId) { console.error('live-frame-cost: --descend needs --at <landletId>'); await browser.close(); process.exit(1); }
  const [fromM, toM, speedMS = 3] = descendArg.split(',').map(Number);
  if (!(fromM > 0) || !(toM > 0) || !(speedMS > 0)) { console.error('live-frame-cost: --descend "<from>,<to>[,<metres a second>]" in metres above the ground'); await browser.close(); process.exit(1); }
  const centre = await page.evaluate(async (landletId) => {
    const res = await fetch(`/api/landlets/${encodeURIComponent(landletId)}`, { credentials: 'include' });
    if (!res.ok) return { error: `GET /api/landlets/${landletId} answered ${res.status}` };
    const body = await res.json();
    return (body.landlet || body).center;
  }, atId);
  if (centre.error) { console.error(`live-frame-cost: ${centre.error}`); await browser.close(); process.exit(1); }
  const hold = (heightM) => page.evaluate(([cx, cy, h]) => {
    window.__testEndShopSpawnOrbit?.();
    window.__testTeleportShopAvatar(cx, cy, h);
    window.__testSetShopYaw?.(0);
    window.__testSetShopPitch?.(-1.2);
  }, [centre.x, centre.y, heightM]);
  const read = () => answer(page.evaluate(() => {
    const frames = window.__frameCost.frames.splice(0);
    const fades = window.__testShopBatchCrossfades?.() ?? {};
    return {
      versions: window.__testShopBatchTierCounts?.() ?? null,
      fadesRunning: fades.inFlight ?? 0, fadesStarted: fades.started ?? 0, fadeTriangles: fades.triangles ?? 0, hardSwaps: fades.hardSwaps ?? 0,
      mostTriangles: frames.reduce((most, f) => Math.max(most, f.triangles), 0), mostDraws: frames.reduce((most, f) => Math.max(most, f.draws), 0),
    };
  }));
  await hold(fromM);
  await page.evaluate(() => window.__testForceShopProximityCheck?.());
  const settleSeconds = Number(flag('--settle', 20));
  await page.waitForTimeout(settleSeconds * 1000);
  await read();
  await page.waitForTimeout(1500);
  const settledAt = async (label) => { const r = await read(); console.log(`${label}: versions ${JSON.stringify(r?.versions)}, ${r?.mostTriangles} triangles, ${r?.mostDraws} draws a frame`); return r; };
  const top = await settledAt(`settled at ${fromM} m`);
  let shots = 0;
  const leg = async (a, b, label) => {
    const direction = Math.sign(b - a);
    const started = Date.now();
    let height = a; let previous = ''; let peak = 0; let fadesAtStart = null; let hard = 0;
    const line = async (heightLabel) => {
      const r = await read();
      if (!r) { console.log(`${label} ${heightLabel}: the page did not answer`); return false; }
      fadesAtStart ??= r.fadesStarted;
      peak = Math.max(peak, r.mostTriangles); hard = r.hardSwaps;
      const key = JSON.stringify([r.versions, r.fadesRunning, r.fadesStarted]);
      if (key !== previous || r.fadesRunning > 0) console.log(`  ${label} ${heightLabel}: versions ${JSON.stringify(r.versions)}, fades running ${r.fadesRunning} (started ${r.fadesStarted - fadesAtStart}), ${r.fadeTriangles} triangles held by fades, most triangles ${r.mostTriangles}, most draws ${r.mostDraws}`);
      if (shotDir && r.fadesRunning > 0 && shots < 40) { shots += 1; await page.screenshot({ path: `${shotDir}/descend-${label}-${String(shots).padStart(2, '0')}.png` }); }
      previous = key;
      return r.fadesRunning > 0;
    };
    while (height !== b) {
      height = a + direction * speedMS * ((Date.now() - started) / 1000);
      height = direction > 0 ? Math.min(height, b) : Math.max(height, b);
      await hold(height);
      await page.waitForTimeout(150);
      await line(`${height.toFixed(1)} m`);
    }
    // A fade started near the end of the leg runs on; read until none is running (or 20 s).
    for (let i = 0; i < 40; i++) { await page.waitForTimeout(500); if (!(await line(`${b} m, holding`)) && i >= 3) break; }
    console.log(`${label}: most triangles in any frame ${peak}, hard swaps so far ${hard}`);
    return peak;
  };
  const downPeak = await leg(fromM, toM, 'sinking');
  const bottom = await settledAt(`settled at ${toM} m`);
  const upPeak = await leg(toM, fromM, 'rising');
  await settledAt(`settled at ${fromM} m again`);
  const settledMost = Math.max(top?.mostTriangles ?? 0, bottom?.mostTriangles ?? 0);
  console.log(`A change of version: the most any frame asked for was ${Math.max(downPeak, upPeak)} triangles, against ${settledMost} for the heavier of the two settled views (${settledMost ? (Math.max(downPeak, upPeak) / settledMost).toFixed(2) : '?'} times).`);
} else if (mode === 'shop' && stationsArg) {
  // #5577: what a built thing costs a frame from fixed spots on the ground: near it, then 40 and 80 m away. Each station is
  // `x,y,yawDeg` in metres from the lándlet's centre (--at <landletId>); the avatar is stood there, turned to the heading, left to
  // load for --settle seconds (default 10) and then 3 s of frames are read. Triangles and draw calls hold on any machine; the
  // milliseconds do not (software GL). Shop draws a lándlet's ACTIVE VERSION, never its draft, so a lándlet with no version shows nothing
  // here (central-mosaic-012 had none on 2026-12-23, #5577). Yaw 180 faces north; a first station is often read before the models
  // have loaded, so repeat the first one as a warm-up, and try four headings to find which one faces the thing.
  await page.waitForSelector('body.shop-ready', { timeout: 90000 });
  const atId = flag('--at', tpLandlet);
  if (!atId) { console.error('live-frame-cost: --stations needs --at <landletId>'); await browser.close(); process.exit(1); }
  const centre = await page.evaluate(async (landletId) => {
    const res = await fetch(`/api/landlets/${encodeURIComponent(landletId)}`, { credentials: 'include' });
    if (!res.ok) return { error: `GET /api/landlets/${landletId} answered ${res.status}` };
    const body = await res.json();
    return (body.landlet || body).center;
  }, atId);
  if (centre.error) { console.error(`live-frame-cost: ${centre.error}`); await browser.close(); process.exit(1); }
  const settleSeconds = Number(flag('--settle', 10));
  const medianOf = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0; };
  for (const spec of stationsArg.split(';')) {
    const [x, y, yawDeg = 0] = spec.split(',').map(Number);
    await page.evaluate(([cx, cy, dx, dy, yaw]) => {
      // #5251: while the arrival orbit runs it writes the avatar's place every frame from the heading, so without this every
      // station was read from the orbit circle round the world's centre, not from the spot asked for.
      window.__testEndShopSpawnOrbit?.();
      window.__testTeleportShopAvatar(cx + dx, cy + dy, 0);
      window.__testSetShopYaw?.((yaw * Math.PI) / 180);
      window.__testSetShopPitch?.(0);
      window.__testForceShopProximityCheck?.();
    }, [centre.x, centre.y, x, y, yawDeg]);
    await page.waitForTimeout(settleSeconds * 1000);
    const from = await frameCount();
    await page.waitForTimeout(3000);
    const frames = await answer(page.evaluate((start) => window.__frameCost.frames.slice(start), from));
    if (!frames) { console.log(`station ${spec}: the page did not answer`); continue; }
    console.log(`${summarise(`station ${spec}`, frames)}; median ${medianOf(frames.map((f) => f.triangles))} triangles, ${medianOf(frames.map((f) => f.draws))} draws`);
    const stationName = spec.replace(/[^0-9a-z.-]+/gi, '_');
    if (shotDir) await page.screenshot({ path: `${shotDir}/station-${stationName}.png` });
    // #5738: --mid-cap N reads the same station again with Shop's middle version held to N triangles (the page's own hook,
    // this page only), so the figures and a still with and without the budget come from one spot in one run.
    // #5747: --full-cap N does the same for the full version, alone or with --mid-cap, and each reading says how large on
    // screen the placements drawn in each version are (the page's own read-out, #5845): a budget is only worth lowering
    // where the cheaper version it leaves on screen stays inside the size it was checked at.
    const midCap = flag('--mid-cap', null);
    const fullCap = flag('--full-cap', null);
    const softCap = flag('--soft-cap', null); // #5985: the soft budget under the middle version's (1200000 switches it off for the reading)
    const sizesNow = async () => {
      const sizes = await answer(page.evaluate(() => window.__testShopBatchTierSizes?.() ?? null));
      if (!sizes) return 'sizes not read';
      const one = (t) => (t.count ? `${t.count} at ${t.pxMin} to ${t.pxMax} px` : 'none');
      return `in view: full ${one(sizes.inView.full)}, middle ${one(sizes.inView.mid)}, far ${one(sizes.inView.far)} (far above 36/54/80 px: ${Object.values(sizes.inView.far.overPx).join('/') || '0/0/0'}; middle above 110/165 px: ${Object.values(sizes.inView.mid.overPx).join('/') || '0/0'})`;
    };
    if (midCap !== null || fullCap !== null || softCap !== null) {
      const versionsNow = () => answer(page.evaluate(() => window.__testShopBatchTierCounts?.() ?? null));
      const before = await versionsNow();
      console.log(`  as shipped: versions ${JSON.stringify(before)}; ${await sizesNow()}`);
      await page.evaluate(([mid, full, soft]) => {
        if (mid !== null) window.__testSetShopMidTriangleCap?.(Number(mid));
        if (full !== null) window.__testSetShopFullTriangleCap?.(Number(full));
        if (soft !== null) window.__testSetShopMidSoftTriangleCap?.(Number(soft));
        window.__testForceShopProximityCheck?.();
      }, [midCap, fullCap, softCap]);
      await page.waitForTimeout(Number(flag('--mid-settle', 15)) * 1000);
      const capFrom = await frameCount();
      await page.waitForTimeout(3000);
      const capFrames = await answer(page.evaluate((start) => window.__frameCost.frames.slice(start), capFrom));
      const held = [midCap !== null ? `the middle version held to ${midCap} triangles` : null, fullCap !== null ? `the full version held to ${fullCap}` : null, softCap !== null ? `the soft budget at ${softCap}` : null].filter(Boolean).join(' and ');
      console.log(`  with ${held}: versions ${JSON.stringify(before)} -> ${JSON.stringify(await versionsNow())}; ${capFrames ? `median ${medianOf(capFrames.map((f) => f.triangles))} triangles, ${medianOf(capFrames.map((f) => f.draws))} draws` : 'the page did not answer'}; ${await sizesNow()}`);
      const capName = [midCap !== null ? `mid-cap-${midCap}` : null, fullCap !== null ? `full-cap-${fullCap}` : null, softCap !== null ? `soft-cap-${softCap}` : null].filter(Boolean).join('-');
      if (shotDir) await page.screenshot({ path: `${shotDir}/station-${stationName}-${capName}.png` });
      await page.evaluate(() => { window.__testSetShopMidTriangleCap?.(null); window.__testSetShopFullTriangleCap?.(null); window.__testSetShopMidSoftTriangleCap?.(null); });
      await page.waitForTimeout(3000);
    }
  }
} else if (mode === 'shop' && cardMode) {
  // #5495: what the product card's own turning view costs a frame. The same still spot, first with no card, then with the nearest
  // product's card opened by the N key (the card's own keyboard way to a product) and its view ready; the view draws the product alone
  // into one small render target about thirty times a second, so the difference is that extra draw and nothing else.
  const medianOf = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0; };
  const rows = [];
  const measure = async (label) => {
    const from = await frameCount();
    await page.waitForTimeout(Math.min(seconds, 8) * 1000);
    const frames = await answer(page.evaluate((start) => window.__frameCost.frames.slice(start), from));
    if (!frames) { console.log(`${label}: the page did not answer`); return; }
    console.log(summarise(label, frames));
    rows.push({ label, draws: medianOf(frames.map((f) => f.draws)), triangles: medianOf(frames.map((f) => f.triangles)), maxTriangles: Math.max(...frames.map((f) => f.triangles)), longest: Math.max(...frames.map((f) => f.ms)), median: medianOf(frames.map((f) => f.ms)) });
  };
  await page.waitForTimeout(3000);
  await measure('card closed');
  await page.keyboard.press('n');
  const opened = await page.waitForSelector('#product-card:not([hidden])', { timeout: 20000 }).then(() => true).catch(() => false);
  if (!opened) { console.log('No product card opened (no product loaded near the arrival spot): nothing to measure with a card open.'); }
  else {
    const ready = await page.waitForSelector('#product-card-view[data-state="ready"]', { timeout: 30000 }).then(() => true).catch(() => false);
    console.log(`card open; its view was ${ready ? 'ready' : 'NOT ready after 30 s (the product has no model, or drawing failed)'}`);
    await measure('card open, view turning');
    const closed = rows.find((r) => r.label === 'card closed');
    const open = rows.find((r) => r.label === 'card open, view turning');
    if (closed && open) console.log(`what the view adds (median per frame): ${open.draws - closed.draws} draw calls, ${open.triangles - closed.triangles} triangles; most triangles in any frame ${closed.maxTriangles} -> ${open.maxTriangles}; median frame ${closed.median} -> ${open.median} ms (software GL on this machine: read the draws and triangles, not the milliseconds); longest frame ${closed.longest} -> ${open.longest} ms`);
  }
} else if (mode === 'shop') {
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const frames = await answer(page.evaluate(() => window.__frameCost.frames));
  if (!frames) {
    console.log('The page did not answer for 60 s after the wait: the main thread is stalled (see the frame cost above, if any).');
  } else {
    const picks = [0.1, 0.3, 0.5, 0.7, 0.9, 1].map((f) => frames[Math.min(frames.length - 1, Math.floor(frames.length * f) - (f === 1 ? 1 : 0))]);
    console.log(`${frames.length} frames in ${seconds} s; longest ${Math.max(...frames.map((f) => f.ms))} ms; most triangles in a frame ${Math.max(...frames.map((f) => f.triangles))}`);
    for (const f of picks) console.log(JSON.stringify(f));
  }
} else if (mode === 'sell') {
  await phase('standing still', () => page.waitForTimeout(Math.min(seconds, 8) * 1000));
} else {
  // The versions of each item are attached over many frames after entering (src/build/lod.js), so
  // wait until nearly every item has them (or --settle seconds, default 300), saying how long it took,
  // then measure the settled state. The wait is the cost of entering Build on a heavy lándlet.
  const settleSeconds = Number(flag('--settle', 300));
  const settleStart = Date.now();
  let lod = null;
  let previousLod = '';
  for (let waited = 0; waited < settleSeconds; waited += 10) {
    await page.waitForTimeout(10000);
    lod = await answer(page.evaluate(() => window.__testBuildLodCounts?.() ?? null));
    const batched = await answer(page.evaluate(() => window.__testBuildBatchCounts?.() ?? null));
    console.log(`  after ${Math.round((Date.now() - settleStart) / 1000)} s: items by version ${JSON.stringify(lod)}, batches ${JSON.stringify(batched)}`);
    // Settled: the same counts twice running (the items beside the orbit target never need versions).
    if (JSON.stringify(lod) === previousLod) break;
    previousLod = JSON.stringify(lod);
  }
  await phase('standing still, settled', () => page.waitForTimeout(Math.min(seconds, 8) * 1000));
  if (shotDir) await page.screenshot({ path: `${shotDir}/build-settled.png` });
  // #3929: orbiting before anything is selected, where the batches draw the wall; the last row below
  // orbits with everything selected, which is every item drawn as itself.
  await phase('orbiting, nothing selected', async () => {
    await page.mouse.move(195, 300);
    await page.mouse.down();
    for (let i = 0; i < 30; i++) { await page.mouse.move(195 + i * 4, 300 + i, { steps: 1 }); await page.waitForTimeout(60); }
    await page.mouse.up();
  });
  await phase('selecting everything', async () => { await page.evaluate(() => window.__testSelectAllProducts?.()); await page.waitForTimeout(3000); });
  // #5692: the move and its undo write every product of the lándlet back to the server, twice (on the fleet's lot: some
  // 5,400 products, a hundred to a request, tens of thousands of database rows against the day's 100,000, and every other
  // session's products moved under them). They are a measurement of the app, not of a place, so they run on a local server
  // only. A live run measures entering, the settled view and orbiting, selected and not, and changes nothing.
  if (isLocal) {
    await phase('moving the selection up and back', async () => {
      await page.evaluate(() => window.__testDragGroupMoveZ?.(1));
      await page.waitForTimeout(2000);
    });
    // #3929 item 4: undo of that move restores a snapshot of every item. (Caveat: the test hook's move can
    // pass the top level, which the app refuses with its own notice, and the orbit drag leaves the camera
    // off the wall, so the figures from here on are of an empty view; read them for draw calls of the
    // selection, not for the wall.)
    await phase('undoing the move', async () => {
      await page.evaluate(() => document.getElementById('undo-btn')?.click());
      await page.waitForTimeout(3000);
    });
    if (shotDir) await page.screenshot({ path: `${shotDir}/build-after-undo.png` });
  } else {
    console.log('  not on a live site: moving the selection and undoing it (they write every product back; run them on a local server)');
  }
  console.log(`  ${isLocal ? 'after the undo' : 'with everything selected'}: items by version ${JSON.stringify(await answer(page.evaluate(() => window.__testBuildLodCounts?.() ?? null)))}, batches ${JSON.stringify(await answer(page.evaluate(() => window.__testBuildBatchCounts?.() ?? null)))}, meshes ${await answer(page.evaluate(() => window.__testProductPositions?.().length ?? null))}`);
}
  await phase(mode === 'build' ? 'orbiting, everything selected' : 'orbiting (a drag across the view)', async () => {
    await page.mouse.move(195, 300);
    await page.mouse.down();
    for (let i = 0; i < 30; i++) { await page.mouse.move(195 + i * 4, 300 + i, { steps: 1 }); await page.waitForTimeout(60); }
    await page.mouse.up();
  });
let overBudget = false;
if (maxTriangles !== null) {
  const most = await answer(page.evaluate(() => Math.max(0, ...window.__frameCost.frames.map((f) => f.triangles))));
  if (most === null) { console.log(`budget --max-triangles ${maxTriangles}: no figure (the page did not answer)`); overBudget = true; }
  else { overBudget = most > Number(maxTriangles); console.log(`budget --max-triangles ${maxTriangles}: most triangles in a frame ${most} is ${overBudget ? 'OVER' : 'within'} the limit`); }
}
await browser.close();
if (overBudget) process.exit(2);
