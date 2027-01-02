#!/usr/bin/env node
// #3430 (part of #3428): look at the running site the way a person does. Opens
// the site in the pre-installed Chromium as this session's own account, at the
// owner's phone size by default, runs the steps given on the command line in
// order, and prints one JSON object a session can read: screenshot paths,
// console errors, the page's first twenty console warnings (`consoleWarnings`, #6107), failed requests, request timings, frame-time figures.
//
//   node scripts/live-site.mjs --name higglehaven10 idle shot:shop walk:forward:3000 fly shot:flying stats
//   node scripts/live-site.mjs --name higglehaven10 --timing /api/credit-orbs mode:shop idle
//   node scripts/live-site.mjs --url http://127.0.0.1:8787 --login local --name higglehaven10 idle shot
//
// Against a local server, run `npm run build` first: `wrangler dev` serves the files that last build made,
// and an old one shows a look that main has since changed (#4039 was a false finding from exactly that).
//
// Steps (each `name` or `name:arg:arg`):
//   walk:<forward|back|left|right>[:ms]   put a finger on the left half of the world and hold it
//                                         dragged that way (default 1000 ms); moving is a
//                                         gesture, no sticks (#3650, #3749)
//   aim:<up|down|left|right>[:ms]         the same from the right half (default 1000 ms): turns
//                                         the camera, up and down are the pitch
//   rise:<up|down>[:ms]                   a finger sliding along the right edge (default 1000 ms) while
//                                         flying: up rises, down sinks; flight is level (#4105)
//   look:<dx>:<dy>                        drag the page by that many pixels
//   swipe:<dx>[:<selector>]               a horizontal drag of dx px across the card's turning view (default #product-card-view), a real pointer drag; reports the box it started in (#5495)
//   fingers:<spread|squeeze|slide>[:<px>][:<selector>]  two real touches on a model preview (default .seller-preview-canvas): spread or squeeze (px each, default 70)
//                                         or slide together by px to the right; reports the preview's view centre and camera distance before and after (#5785)
//   dbltap[:<selector>]                   two quick touch taps (pointer events from inside the page) on the preview (default .seller-preview-canvas); the whole model should come back; reports the same pose
//   tap:<x>:<y> | tap:<css selector>      tap a point or a named control (the first visible match, scrolled into view first;
//                                         `tap:text=Orders` works on a label too)
//   type:<selector>:<text>                 tap a text box and type into it, replacing what is there (the selector holds no ":"; send with a tap step) (#4572, #3545)
//   item[:n]                              Build: tap the n-th placed item on screen, left to right (#3930)
//   product[:n]                           Shop: tap the n-th loaded product on screen, left to right, with a real touch, so its card (and buying: Add to cart, Open cart, the cart's button; there is no Buy button, #5784) can be walked (#4575)
//   fades                                  Shop: the batch fades so far (started, running, hard swaps and why), the versions placements show, order violations (#5845).
//   pictured:<on|off>                      Shop: off judges every set as before #5845 (by its whole size, at the cautious sizes) for a figure or a still from the same spot; on puts the rule back.
//   far                                    Shop: how many far people the page is drawing now (the far ring, #5782).
//   scene                                  What a frame goes through whatever is drawn: the scene's objects, how many the every-frame matrix pass visits and works out again, and how many the renderer's search visits, by where they hang (#6093).
//   buildlod                               In Build: how many placements show each version, how many have no cheaper versions attached yet, how many are held back undrawn, the batches drawn and how many of the batching's passes found nothing changed (#6096), with the page's clock (#6098).
//   attention                              Shop: what the avatar is looking at now (the product's name, height and how high its middle stands), for how long, whether it is reaching toward it, how many placements the frame's test went through, and where the avatar stands (#6084, #6083).
//   savefile:/uploads/<path>               Save one stored upload (a model behind the sign-in) in the out directory, read through this page's own session; a read, changes nothing (#5867).
//   upload:<path>[:<selector>]             Sell: choose a local file on a file input (default the upload wizard's model input, #upload-file-input), as the file chooser would; local worlds only, it uploads (#4677).
//   dragitem:<n>:<dx>:<dy>                Build: select the n-th item, drag it dx,dy px, report where it stood before and after (#4198).
//                                         n counts EVERY item on screen, other sessions' too: look first (a shot), and move only your own (#4489)
//   drag:<x>:<y>:<dx>:<dy>                press at a point and drag dx,dy px with a real mouse (a ring, an arrow, an item's body); reports the selected item before and after (#4489)
//   station:<dx>:<dy>:<yawDeg>            Shop: after tp:<landletId>, stand dx,dy metres from that lándlet's centre facing yawDeg (yaw 0 faces +y, 90 faces -x, 180 faces -y, 270 faces +x), level (#5572)
//   pinch:<arrow|ground>:<arrow|ground>  Build, with an item selected: two real fingers spread apart, each starting on the +Y arrowhead or on open ground;
//                                         reports the item and the camera's distance before and after (a pinch zooms and moves nothing, #5756)
//   nudge:<x|y|z>:<+|->                   Build, with an item selected: tap that arrowhead of the movement axes (the nudge, #4414) at the screen point the page
//                                         reports for it, and say where the item stood before and after (the sign is the end of the axis in the gizmo's own frame)
//   place:<tile>:<x>:<y>                  Build: open Add product, tap the n-th catalog tile, then tap the world at x,y to put it there; reports the item count before and after (#4570).
//                                         Adds an item: use the fleet's lándlet or a local world, and Undo after
//   mode:<shop|build|sell>                switch mode
//   fly                                   double-tap the world: takes off or lands
//   menu                                  open the flower: the petals, the current place's menu and the top row (does nothing if it is open)
//   petal:<shop|build|sell>               tap that mode's petal (opens the bud first if it is folded)
//   leaf:<notices|friends|purchases|settings|help>
//                                         open the flower if needed, then that leaf. Notices, settings
//                                         and help are the top row, the same in every place; friends and
//                                         purchases are Shop's menu, so in Build or Sell that step fails
//                                         (go to Shop first, #4025)
//   settings                              the same as leaf:settings
//   pushpeer                              (with --with) walk straight at the second avatar and report the closest it came (#4491)
//   tp:<landletId> | tp:<x>:<y>           (also a point in metres on open ground, #5500) put this avatar at the middle of that lándlet on the ground (the page's own test hook), so
//                                         presence runs there; #4491
//   land                                  land from flight. Every Shop arrival starts in flight 80 m
//                                         up, looking down (docs/SPEC.md #1175), and walking
//                                         forward there descends: a look that wants to walk on the
//                                         ground puts `land` first. Does nothing if already landed.
//   burst:<name>:<count>:<ms>             take <count> stills <ms> apart (numbered files); add
//                                         `:burst:<name>:<count>:<ms>` to the end of any step to take
//                                         them while it runs (walk:forward:2000:burst:walk:4:500 shows
//                                         the walk's legs; tap:... shows a leaf unfolding)
//   cpuprofile:start | cpuprofile:stop    Chrome's sampling profiler around part of a walk (#5018): stop saves the .cpuprofile and
//                                         reports the functions that spent the most time in themselves, so a long task has a name
//   slow:<rate>                           run the page's CSS animations at that fraction of their
//                                         speed (slow:0.1 = ten times slower) so a burst catches an
//                                         unfold or a bloom; slow:1 puts them back
//   others                                the other people this page has drawn: afk, animState, playing clip (#4509)
//   idle                                  wait until the network and frames settle
//   viewport:<w>:<h>                      resize the window (viewport:390:480 is the phone with its keyboard open), #4674
//   textsize:<percent>                    the root text size (textsize:200 is doubled text, as the browser's own setting makes it), #4815
//   wait:<ms>                             wait
//   key:<name>                            press one key, e.g. key:KeyN, key:Escape, key:Shift+KeyN
//   shot[:name]                           screenshot at CSS-pixel scale (390x844 on a phone)
//   stats                                 frame figures so far (longest frame, long tasks)
//   lap                                   like stats, then count afresh: the figures since the last lap
//   budget:<metric>:<limit>               fail the run (exit 2) when the figures since the last lap (or
//                                         the start) pass the limit; metric is longtask (longest long
//                                         task, ms), longtasks (how many) or frame (longest frame, ms:
//                                         software GL, see --phone). The report's step carries the value
//                                         and the limit, so a PR can say "within budget" with a number.
//                                         The run goes on after an over-budget step.
//   pos                                   where the avatar stands now, and which mode and flags the page is in
//   peer:join                             (with --with) the second page's avatar walks up beside this one
//   peer:say:<text> / peer:shot[:name] / peer:pos   the second page speaks in nearby chat / is photographed / reports where it stands
//   cover                                 how much of the screen the interface covers right now
//                                         (share of the viewport, number of separate elements, the
//                                         largest one); how it is counted is in live-site-lib.mjs
//
// Flags: --with <name> (a second signed-in page: a fleet account on the live site, see the peer steps), --url (default https://higglehaven.com), --query <?a=b> (a query string for the landing page, to look behind a switch in the address, #4440), --name (required; this
// session's name), --desktop (1280x800 instead of phone), --size WxH (a touch screen of that size,
// e.g. 844x390 for a phone on its side, 768x1024 for a tablet; #3874), --login fleet|local,
// --out <dir> (screenshots; use your scratchpad), --timing <substring> (repeat),
// --server-timing (asks the worker how many D1 trips each timed route made and how long they took, #3464; report's `serverTimings`),
// --throttle (CPU 4x slower, 150 ms round trip, 1.6/0.75 Mbps: a slow phone, #3736),
// --phone (CPU 4x slower, 40 ms, 20/5 Mbps: a phone on home wifi, so a frame or a long task means a
// phone; the report's `profile` says which figures to trust, #3935),
// --fake-stripe (with --login local, against `node scripts/local-fake-stripe.mjs`: the page's Stripe.js is replaced by the stub in
// scripts/fake-stripe-page.mjs and answered from the fake, so a card or bank payment can be walked locally; the report's `fakeStripe` lists what the page asked and the webhooks sent, #5543),
// --cover-report (instead of steps: walk a fixed list of states and print one table of how
// much of the screen the interface covers in each; for an interface change's before and after).
//
// Never prints or stores a cookie or a header value. Requests go through the
// session's network proxy (HTTPS_PROXY), which adds the fleet key header; this
// script never sees that value.
import { chromium } from 'playwright';
import fs from 'node:fs';
import { STRIPE_JS_STUB, stripeJsAnswers } from './fake-stripe-page.mjs';
import os from 'node:os';
import path from 'node:path';
import {
  PHONE, DESKTOP, WALK_VECTORS, AIM_VECTORS, LEAF_BUTTONS, parseArgs, summariseCover, coverTable, safeShotName, summarizeTimings, routeOf, durationFromTiming, gateRefusalMessage, profileFor, applyProfile, parseServerTiming, summariseServerTimings, evaluateBudget, summariseCpuProfile,
} from './live-site-lib.mjs';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2), process.env);
} catch (error) {
  fail(`live-site: ${error.message}`);
}
const { options, steps } = parsed;
const baseUrl = options.url.replace(/\/$/, '');
const outDir = options.out || path.join(os.tmpdir(), 'live-site');
fs.mkdirSync(outDir, { recursive: true });

const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(baseUrl);
const launchOptions = {};
if (process.env.PLAYWRIGHT_CHROMIUM_PATH) launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
// The session's proxy is what adds the fleet key; a local server is reached directly.
if (!isLocal && process.env.HTTPS_PROXY) launchOptions.proxy = { server: process.env.HTTPS_PROXY };

const device = options.size || (options.desktop ? DESKTOP : PHONE);
const browser = await chromium.launch(launchOptions);
// Only for a local run against a wrangler dev started with its own throwaway
// FLEET_ACCESS_KEY (the e2e): there is no proxy to add the header. On the live
// site the proxy adds it and this stays unset. Never printed.
const localFleetKey = process.env.LIVE_SITE_FLEET_KEY;
const context = await browser.newContext({
  ...(localFleetKey && isLocal ? { extraHTTPHeaders: { 'x-fleet-key': localFleetKey } } : {}),
  viewport: { width: device.width, height: device.height },
  deviceScaleFactor: device.deviceScaleFactor,
  isMobile: device.isMobile,
  hasTouch: device.hasTouch,
});
const page = await context.newPage();
if (options.serverTiming) {
  // Same-origin API calls only (a cross-origin one would need a CORS preflight for the new header).
  await context.route(`${baseUrl}/api/**`, (route) => route.continue({ headers: { ...route.request().headers(), 'x-server-timing': '1' } }));
}
const mainPage = page;
// #6093: three.js announces every scene it makes to a devtools hook, if the page has one. The `scene` step counts what is in
// the world's scene from that, on any build and with no hook of the app's own; the hook is only put in when the step is asked for.
if (steps.some((s) => s.command === 'scene')) {
  await page.addInitScript(() => {
    const hook = new EventTarget();
    window.__liveSiteScenes = [];
    hook.addEventListener('observe', (event) => { if (event.detail?.isScene) window.__liveSiteScenes.push(event.detail); });
    window.__THREE_DEVTOOLS__ = hook;
  });
}
// #5543: against a world run by scripts/local-fake-stripe.mjs, the page's Stripe.js is the stub and every answer comes from the fake.
const fakeStripePlan = { asked: [], webhooks: [], cardIntents: [] };
if (options.fakeStripe) {
  if (!isLocal) fail('live-site: --fake-stripe is for a local world only (--url http://127.0.0.1:8787)');
  await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan: fakeStripePlan, base: baseUrl }));
  await page.addInitScript(STRIPE_JS_STUB);
}

const startedAtMs = Date.now();
const result = { url: baseUrl, name: options.name, device: options.size ? `touch ${options.size.width}x${options.size.height}` : options.desktop ? 'desktop' : 'phone', screenshots: [], undoLog: [], consoleErrors: [], failedRequests: [], timings: {}, steps: [] };
const profile = profileFor(options);
if (profile) {
  // Applied after sign-in would miss the sign-in, which is fine; applied here it covers every step.
  await applyProfile(await context.newCDPSession(page), profile);
  result.profile = profile;
  result.throttle = profile; // kept for #3736's readers; `profile` is the one that names which ran
}
let lastTpCentre = null;
const timingSamples = new Map();
const serverTimingSamples = new Map();
page.on('pageerror', (error) => result.consoleErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') result.consoleErrors.push(message.text());
  // #6107: what the page warned about (console.warn), the first twenty with the second of the run they came at: a model that failed
  // to load, a version that could not be built. The graphics driver's own messages (this machine's software GL) are left out.
  if (message.type() === 'warning' && !message.text().startsWith('[.WebGL-') && (result.consoleWarnings ??= []).length < 20) result.consoleWarnings.push(`${Math.round((Date.now() - startedAtMs) / 1000)}s ${message.text().slice(0, 300)}`);
  // added for #5594 -- the owner's one-step Undo; Build logs each clear of the history and each unrecorded step, so a walk can show which one happened
  else if (/^Build undo (history cleared|step not recorded)/.test(message.text())) result.undoLog.push(message.text());
});
page.on('requestfailed', (request) => result.failedRequests.push({ url: routeOf(request.url()), method: request.method(), reason: request.failure()?.errorText || 'failed' }));
page.on('response', (response) => {
  if (response.status() >= 400) result.failedRequests.push({ url: routeOf(response.url()), method: response.request().method(), status: response.status() });
});
page.on('requestfinished', async (request) => {
  const url = request.url();
  if (!options.timing.some((needle) => url.includes(needle))) return;
  const duration = durationFromTiming(request.timing());
  if (duration === null) return;
  const key = `${request.method()} ${routeOf(url)}`;
  if (!timingSamples.has(key)) timingSamples.set(key, []);
  timingSamples.get(key).push(duration);
  if (options.serverTiming) {
    const served = parseServerTiming((await request.response())?.headers()['server-timing']);
    if (served) {
      if (!serverTimingSamples.has(key)) serverTimingSamples.set(key, []);
      serverTimingSamples.get(key).push(served);
    }
  }
});

async function signIn(ctx = context, name = options.name) {
  const request = ctx.request; // shares the browser context's cookie jar; the cookie is never read here
  if (options.login === 'fleet') {
    const response = await request.post(`${baseUrl}/api/auth/fleet-login`, { data: { name } });
    if (response.status() === 401) fail(`live-site: ${gateRefusalMessage(401)}`);
    if (response.status() === 404) fail('live-site: fleet login answered 404: the fleet key is not accepted here, or fleet login is not deployed yet (#3429).');
    if (!response.ok()) fail(`live-site: fleet login failed with HTTP ${response.status()}.`);
    return;
  }
  // A local wrangler dev instance: an ordinary throwaway account, no mailbox needed.
  const email = `${name}@e2e.test`;
  const password = 'live-site-local-password-123';
  const signup = await request.post(`${baseUrl}/api/auth/signup`, { data: { email, password, username: name, ageAttested: true } });
  if (!signup.ok()) {
    const login = await request.post(`${baseUrl}/api/auth/login`, { data: { email, password } });
    if (!login.ok()) fail(`live-site: could not sign in locally (signup ${signup.status()}, login ${login.status()}).`);
  }
  // #5150: the server refuses every world route until the card step is cleared, and the page's own first requests run before the
  // dev-mode verify step can; with no Stripe configured locally, confirm-card grants it, as a real signup's modal does.
  await request.post(`${baseUrl}/api/auth/confirm-card`);
}

// A throwaway local account has not passed the age and card check; the dev-mode
// verify step clears it. (A fleet account counts as verified, #3429.)
async function clearLocalVerifyModal(page = mainPage) {
  const shown = await page.waitForSelector('#verify-modal.visible', { timeout: 8000 }).then(() => true).catch(() => false);
  if (!shown) return;
  const ready = () => page.waitForFunction(() => {
    const modal = document.getElementById('verify-modal');
    return !modal.classList.contains('visible') || !document.getElementById('verify-continue-btn').disabled;
  }, null, { timeout: 60000 });
  if (await page.locator('#verify-age-step').isVisible()) {
    await page.check('#verify-age-attest');
    await page.click('#verify-continue-btn');
    await ready();
  }
  if (await page.locator('#verify-modal.visible').count() > 0) {
    await ready();
    await page.click('#verify-continue-btn');
  }
  await page.waitForSelector('#verify-modal:not(.visible)', { state: 'attached', timeout: 15000 });
  await settle(page);
}


// #3930 (--with <name>): a second signed-in page, in its own browser context, that stands beside
// the first, so one run can show a tap on a person, a nearby-chat line arriving, or a voice peer in
// the list. Fleet accounts only on the live site (parseArgs). Its console errors are reported
// apart from the first page's.
let peerPage = null;
let peerContext = null;
async function openPeer() {
  peerContext = await browser.newContext({
    ...(localFleetKey && isLocal ? { extraHTTPHeaders: { 'x-fleet-key': localFleetKey } } : {}),
    viewport: { width: device.width, height: device.height },
    deviceScaleFactor: device.deviceScaleFactor,
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
  });
  peerPage = await peerContext.newPage();
  result.peer = { name: options.with, consoleErrors: [], failedRequests: [] };
  peerPage.on('pageerror', (error) => result.peer.consoleErrors.push(error.message));
  peerPage.on('console', (message) => {
    if (message.type() === 'error') result.peer.consoleErrors.push(message.text());
  });
  peerPage.on('response', (response) => {
    if (response.status() >= 400) result.peer.failedRequests.push({ url: routeOf(response.url()), method: response.request().method(), status: response.status() });
  });
  await signIn(peerContext, options.with);
  await peerPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await settle(peerPage);
  if (options.login === 'local') await clearLocalVerifyModal(peerPage);
  await peerPage.waitForSelector('body.shop-ready', { timeout: 30000 }).catch(() => {});
}

// peer:join puts the second avatar a few metres beside the first (the page's own test hooks, the
// same ones the e2e suite uses), ends its spawn orbit with a short walk, and asks both pages to
// look for who is nearby; peer:pos / peer:shot read it; peer:say speaks in its nearby chat.
async function runPeerStep(sub, arg, index) {
  if (!peerPage) throw new Error('the second page is not open');
  switch (sub) {
    case 'join': {
      const at = await page.evaluate(() => window.__testShopAvatarPosition?.() ?? null);
      if (!at) throw new Error('the first page has no avatar position yet');
      // A short touch walk ends the spawn orbit, which would otherwise overwrite a teleport.
      const size = peerPage.viewportSize();
      const session = await peerContext.newCDPSession(peerPage);
      const x = Math.round(size.width * 0.25);
      const y = Math.round(size.height * 0.7);
      const send = (type, pts) => session.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
      await send('touchStart', [{ x, y }]);
      await send('touchMove', [{ x, y: y - 60 }]);
      await peerPage.waitForTimeout(400);
      await send('touchEnd', []);
      await peerPage.evaluate(({ x: ax, y: ay, z: az }) => {
        window.__testTeleportShopAvatar?.(ax + 2, ay, az + 2);
        window.__testForceShopProximityCheck?.();
      }, at);
      await page.evaluate(() => window.__testForceShopProximityCheck?.());
      await peerPage.waitForTimeout(1200);
      return runPeerStep('pos', '', index);
    }
    case 'pos':
      return peerPage.evaluate(() => ({ avatar: window.__testShopAvatarPosition?.() ?? null, mode: document.body.dataset.mode, shopReady: document.body.classList.contains('shop-ready') }));
    case 'shot': {
      const file = path.join(outDir, safeShotName(`peer-${arg}`, index));
      await peerPage.screenshot({ path: file, scale: 'css' });
      result.screenshots.push(file);
      return file;
    }
    case 'say': {
      // The Chat petal's leaf holds the nearby-chat form (#3855).
      const tap = async (selector, what) => {
        const control = peerPage.locator(selector).first();
        await control.waitFor({ state: 'visible', timeout: 15000 }).catch(() => { throw new Error(`${what} is not on the second page's screen`); });
        await control.click({ timeout: 10000 });
      };
      if ((await peerPage.locator('#account-menu-toggle').getAttribute('aria-expanded')) !== 'true') {
        await tap('#account-menu-toggle', 'the menu button');
        await peerPage.waitForTimeout(700);
      }
      // Chat is a leaf of the Shop stem: the petal of the mode you are in opens that stem.
      if (!(await peerPage.locator('#bud-petal-shop-chat').first().isVisible())) {
        await tap('#bud-modes .mode-nav-btn[data-mode="shop"]', 'the Shop petal');
        await peerPage.waitForTimeout(500);
      }
      await tap('#bud-petal-shop-chat', 'the Chat petal');
      if (await peerPage.locator('.bud-chat-note').count()) throw new Error('the second account is not ID-verified, so it cannot chat (a fleet account is; a local throwaway one is not)');
      await peerPage.fill('#shop-nearby-chat-input', arg, { timeout: 15000 });
      await peerPage.press('#shop-nearby-chat-input', 'Enter');
      await peerPage.waitForTimeout(800);
      return null;
    }
    default:
      throw new Error(`unknown peer step ${sub}`);
  }
}

// #3649: in Shop the Build and Sell buttons are petals of the bud, hidden until it is open;
// in Build and Sell they are still the top row. Click the mode's button wherever it is.
async function clickModeButton(page, mode, timeout) {
  const button = page.locator(`.mode-nav-btn[data-mode="${mode}"]`);
  // Whether the bud is open decides, not whether the petal "is visible": a folded petal is only transparent.
  if ((await page.locator('#account-menu-toggle').getAttribute('aria-expanded')) !== 'true') {
    await press(page.locator('#account-menu-toggle'));
    await page.waitForTimeout(700);
  }
  await press(button);
}

// #3542: the page's own side of `cover`: every visible element that paints something itself,
// as a rectangle, with whether it is a root (no painted ancestor). Self-contained, because
// Playwright serialises it into the page. What counts is explained in live-site-lib.mjs.
const collectInterfaceElements = () => {
  const transparent = (color) => !color || color === 'transparent' || /,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
  const textRect = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect();
  };
  const mainCanvas = document.getElementById('app');
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const found = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el === mainCanvas || el.closest('script, style, noscript, template')) continue;
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    // Something fading in or out at under 5% opacity (the title screen leaving) is not covering anything.
    let effectiveOpacity = 1;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) effectiveOpacity *= Number(getComputedStyle(a).opacity);
    if (effectiveOpacity < 0.05) continue;
    const style = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const paintsBox = !transparent(style.backgroundColor) || style.backgroundImage !== 'none'
      || ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style[`border${side}Width`]) > 0 && !transparent(style[`border${side}Color`]))
      || ['img', 'svg', 'video', 'canvas', 'input', 'textarea', 'select', 'iframe'].includes(tag);
    const paintsText = !paintsBox && hasOwnText(el);
    if (!paintsBox && !paintsText) continue;
    // Solid: it hides what is behind it (a background at least 95% opaque, or something that is
    // not a plain tinted box at all); a pale pane or a dim backdrop only tints it.
    const alpha = (color) => {
      const m = /rgba?\(([^)]*)\)/.exec(color);
      if (!m) return 1;
      const parts = m[1].split(/[,\s/]+/).filter(Boolean);
      return parts.length >= 4 ? Number(parts[3]) : 1;
    };
    const tintedBoxOnly = paintsBox && style.backgroundImage === 'none' && !['img', 'svg', 'video', 'canvas', 'input', 'textarea', 'select', 'iframe'].includes(tag);
    const solid = !tintedBoxOnly || alpha(style.backgroundColor) >= 0.95;
    const r = paintsBox ? el.getBoundingClientRect() : textRect(el);
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;
    found.push({ el, solid, rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
  }
  const painted = new Set(found.map((f) => f.el));
  const selectorOf = (el) => {
    if (el.id) return `${el.tagName.toLowerCase()}#${el.id}`;
    const classes = [...el.classList].slice(0, 2).join('.');
    return classes ? `${el.tagName.toLowerCase()}.${classes}` : el.tagName.toLowerCase();
  };
  const elements = found.map(({ el, rect, solid }) => {
    let root = true;
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (painted.has(a)) { root = false; break; }
    }
    return { selector: selectorOf(el), rect, root, solid };
  });
  return { viewport: { width: vw, height: vh }, elements };
};
const measureCover = async () => {
  const { viewport, elements } = await page.evaluate(collectInterfaceElements);
  return summariseCover(elements, viewport);
};

const frameStats = () => page.evaluate(() => {
  const monitor = window.__frameMonitor;
  // #6063: frames drawn since the last lap, so a profile's script time over the same stretch can be divided by them.
  return monitor ? { longestFrameMs: Math.round(monitor.longestFrameGapMs()), longTasks: monitor.longTasks(), frames: monitor.framesDrawn?.() ?? null } : null;
});
const settle = async (page = mainPage) => {
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  // The opening screen can still be up when the network goes quiet (a mode switch returns while
  // "Loading the world" is half way), and a shot taken then shows the loading screen, not the
  // thing asked for (seen on #3577). Wait for it to lift; a failed screen stays up on purpose,
  // so it ends the wait, and a stuck one gives up after 30 s rather than hanging the run.
  await page.waitForFunction(() => {
    const splash = document.getElementById('loading-screen');
    return !splash || splash.classList.contains('loading-screen-hidden')
      || splash.classList.contains('loading-screen-failed') || getComputedStyle(splash).display === 'none';
  }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(500);
};

// #3650: moving is touching the world, so these send real touch events (Chrome
// DevTools Protocol), the same input a phone sends. A walk is one finger dragged
// from the left half of the screen; a look is one finger dragged from the right half
// (#3749: the half it lands on decides, so each works alone); a fly is two quick taps.
let touchSession = null;
let animationSession = null;
let profileSession = null;
let failHandler = null; // #4576: the route handler `fail:` installed, so `unfail` can take it off
async function sendTouch(type, points) {
  touchSession ||= await page.context().newCDPSession(page);
  await touchSession.send('Input.dispatchTouchEvent', { type, touchPoints: points });
}
async function holdWalk(direction, ms) {
  await page.waitForSelector('body.shop-ready', { timeout: 30000 }).catch(() => {});
  const [vx, vy] = WALK_VECTORS[direction];
  const x0 = device.width * 0.25;
  const y0 = device.height * 0.65;
  await sendTouch('touchStart', [{ id: 1, x: x0, y: y0 }]);
  await sendTouch('touchMove', [{ id: 1, x: x0 + vx * 30, y: y0 + vy * 30 }]);
  await sendTouch('touchMove', [{ id: 1, x: x0 + vx * 60, y: y0 + vy * 60 }]);
  await page.waitForTimeout(ms);
  await sendTouch('touchEnd', []);
}
async function holdLook(direction, ms) {
  await page.waitForSelector('body.shop-ready', { timeout: 30000 }).catch(() => {});
  const [vx, vy] = AIM_VECTORS[direction];
  const x0 = device.width * 0.65;
  const y0 = device.height * 0.65;
  await sendTouch('touchStart', [{ id: 1, x: x0, y: y0 }]);
  await sendTouch('touchMove', [{ id: 1, x: x0 + vx * 30, y: y0 + vy * 30 }]);
  await sendTouch('touchMove', [{ id: 1, x: x0 + vx * 60, y: y0 + vy * 60 }]);
  await page.waitForTimeout(ms);
  await sendTouch('touchEnd', []);
}
// #4105: flight is level; a finger sliding along the right edge changes height (up rises, down sinks).
async function holdRise(direction, ms) {
  await page.waitForSelector('body.shop-ready', { timeout: 30000 }).catch(() => {});
  const x = device.width - 14;
  const y0 = device.height * 0.6;
  const dy = direction === 'up' ? -1 : 1;
  await sendTouch('touchStart', [{ id: 1, x, y: y0 }]);
  await sendTouch('touchMove', [{ id: 1, x, y: y0 + dy * 30 }]);
  await sendTouch('touchMove', [{ id: 1, x, y: y0 + dy * 70 }]);
  await page.waitForTimeout(ms);
  await sendTouch('touchEnd', []);
}
async function doubleTapWorld() {
  const x = device.width / 2;
  const y = device.height * 0.3;
  touchSession ||= await page.context().newCDPSession(page);
  // Sent back to back, not awaited one by one, so the gap is the page's and a
  // slow round trip cannot stretch it past the double-tap window.
  await Promise.all([
    sendTouch('touchStart', [{ id: 1, x, y }]), sendTouch('touchEnd', []),
    sendTouch('touchStart', [{ id: 1, x, y }]), sendTouch('touchEnd', []),
  ]);
}

// #3817: a control a step needs and cannot find is one plain line naming the step, within 40 s,
// not a 30 s wait that ends the run with a message about a selector nobody typed.
const CONTROL_WAIT_MS = 40000;
// The first control step of a run waits for the app to have finished opening (the menu button is
// the first piece of interface to appear), which on a slow load takes far longer than that.
let appOpened = false;
async function waitForAppOpen() {
  if (appOpened) return;
  try {
    await page.locator('#account-menu-toggle').waitFor({ state: 'visible', timeout: 45000 });
  } catch {
    throw new Error('the app had not finished opening after 45 s (the menu button never appeared)');
  }
  // While the world is still loading, a slow phone's frames take seconds and a tap's checks hang
  // (Playwright waits on frames): go on once four frames in a row arrive within 500 ms of each other, or after 60 s.
  await page.evaluate(() => new Promise((resolve) => {
    let quick = 0;
    let last = performance.now();
    const tick = (now) => {
      quick = now - last < 500 ? quick + 1 : 0;
      last = now;
      if (quick >= 4) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(resolve, 60000);
  })).catch(() => {});
  appOpened = true;
}
async function controlOrFail(selector, what) {
  await waitForAppOpen();
  // #4043: the first VISIBLE match, not the first match: a hidden element earlier in the page that carries the
  // same words (an empty-state hint quoting "Add a product") made `tap:text=Add a product` wait for nothing.
  const control = page.locator(selector).filter({ visible: true }).first();
  try {
    await control.waitFor({ state: 'visible', timeout: CONTROL_WAIT_MS });
  } catch {
    throw new Error(`${what} is not on screen after ${CONTROL_WAIT_MS / 1000} s${what.includes(selector) ? '' : ` (${selector})`}`);
  }
  return control;
}
// A touch (or click) at the control's centre, sent straight to the page like a finger: Playwright's own
// tap waits for stable frames first, which a slow phone's loading world can starve for tens of seconds.
async function press(control) {
  // A control below the fold of a panel that scrolls (a form in Settings) has a box outside the screen, and a touch at its centre
  // lands on nothing, silently: bring it into view first (a no-op for a control already on screen).
  await control.scrollIntoViewIfNeeded({ timeout: CONTROL_WAIT_MS }).catch(() => {});
  const box = await control.boundingBox({ timeout: CONTROL_WAIT_MS });
  if (!box) throw new Error('the control has no place on screen');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (device.hasTouch) {
    await sendTouch('touchStart', [{ id: 1, x, y }]);
    await sendTouch('touchEnd', []);
  } else await page.mouse.click(x, y);
}
async function menuIsOpen() {
  return (await page.locator('#account-menu-toggle').getAttribute('aria-expanded')) === 'true';
}
async function ensureMenuOpen() {
  if (await menuIsOpen()) return;
  // A press that lands while the petals are still folding back after a mode loads can be swallowed,
  // so a second press is made before giving up.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // A first press that opened the menu late (a long frame on a slow machine) must not be answered with a
    // second press, which would close it again: look once more before pressing twice.
    if (attempt === 2 && await menuIsOpen()) {
      await page.waitForTimeout(600);
      return;
    }
    await press(await controlOrFail('#account-menu-toggle', 'the menu button'));
    const opened = await page.waitForFunction(() => document.getElementById('account-menu-toggle')?.getAttribute('aria-expanded') === 'true', null, { timeout: attempt === 1 ? 4000 : CONTROL_WAIT_MS })
      .then(() => true, () => false);
    if (opened) {
      await page.waitForTimeout(600);
      return;
    }
  }
  throw new Error('the menu did not open when its button was pressed');
}
async function closeOpenLeaf() {
  if (!(await page.locator('.bud-leaf').count())) return;
  await press(await controlOrFail('.bud-leaf .bud-leaf-close', 'the open leaf\'s close button'));
  await page.waitForFunction(() => !document.querySelector('.bud-leaf'), null, { timeout: 5000 })
    .catch(() => { throw new Error('the open leaf did not close when its close button was pressed'); });
  await page.waitForTimeout(400);
}
async function takeBurst({ name, count, ms }, index) {
  const files = [];
  for (let k = 1; k <= count; k += 1) {
    const started = Date.now();
    const file = path.join(outDir, safeShotName(`${name}-${k}`, index));
    await page.screenshot({ path: file, scale: 'css' });
    result.screenshots.push(file);
    files.push(file);
    if (k < count) await page.waitForTimeout(Math.max(0, ms - (Date.now() - started)));
  }
  return files;
}

// A step with `:burst:` runs its action and the stills together.
async function runStep(step, index) {
  if (!step.burst) return runStepAction(step, index);
  const [value] = await Promise.all([runStepAction(step, index), takeBurst(step.burst, index)]);
  return value;
}

async function runStepAction(step, index) {
  const [a, b] = step.args;
  switch (step.command) {
    case 'peer':
      return runPeerStep(a, b, index);
    case 'pushpeer': {
      // #4491: walk this avatar straight at the second one with the very move the stick makes (the page's own
      // collision-aware step), 0.05 m at a time, and report how near it came: the 0.6 m barrier shows as a
      // closest distance that stays about there, passing through as a distance near zero.
      if (!peerPage) throw new Error('pushpeer needs --with');
      const target = await peerPage.evaluate(() => window.__testShopAvatarPosition?.() ?? null);
      if (!target) throw new Error('the second page has no avatar position yet');
      return page.evaluate(async ({ bx, by }) => {
        const first = window.__testShopAvatarPosition();
        let closest = Math.hypot(bx - first.x, by - first.y);
        const startDistance = closest;
        const steps = Math.ceil(startDistance / 0.05) + 80;
        for (let i = 0; i < steps; i += 1) {
          const p = window.__testShopAvatarPosition();
          const d = Math.hypot(bx - p.x, by - p.y);
          closest = Math.min(closest, d);
          if (d < 1e-6) break;
          window.__testMoveShopAvatarWithCollision(((bx - p.x) / d) * 0.05, ((by - p.y) / d) * 0.05);
          await new Promise((r) => setTimeout(r, 4));
        }
        const end = window.__testShopAvatarPosition();
        return { startDistance, closest, endDistance: Math.hypot(bx - end.x, by - end.y) };
      }, { bx: target.x, by: target.y });
    }
    case 'tp': {
      // #4491: presence (other people drawn, crowding, a collected orb seen by a bystander) only runs on a
      // claimed lándlet, and a Shop arrival lands anywhere. This stands the avatar in the middle of one.
      await waitForAppOpen();
      if (typeof a === 'number') {
        // #5500: tp:<x>:<y> stands the avatar at a point on open ground (greenbelt has no lándlet to name), so two accounts can meet there.
        await page.evaluate(([x, y]) => { window.__testEndShopSpawnOrbit?.(); window.__testTeleportShopAvatar?.(x, y, 0); window.__testForceShopProximityCheck?.(); }, [a, b]);
        await page.waitForTimeout(1500);
        return { x: a, y: b };
      }
      const at = await page.evaluate(async (landletId) => {
        const res = await fetch(`/api/landlets/${encodeURIComponent(landletId)}`, { credentials: 'include' });
        if (!res.ok) return { error: `GET /api/landlets/${landletId} answered ${res.status}` };
        const body = await res.json();
        const landlet = body.landlet || body;
        const x = landlet.center?.x;
        const y = landlet.center?.y;
        if (typeof x !== 'number' || typeof y !== 'number') return { error: 'the lándlet has no centre; the answer has: ' + Object.keys(landlet).join(', ') };
        // #5251: the arrival orbit writes the avatar's place every frame; end it, or the teleport is undone a frame later.
        window.__testEndShopSpawnOrbit?.();
        window.__testTeleportShopAvatar?.(x, y, 0);
        window.__testForceShopProximityCheck?.();
        return { x, y };
      }, a);
      if (at.error) throw new Error(`tp:${a}: ${at.error}`);
      lastTpCentre = at; // #5572: station:<dx>:<dy>:<yawDeg> reads from here
      await page.waitForTimeout(1500);
      return at;
    }
    case 'station': {
      // #5572: stand on the ground at dx,dy metres from the centre of the lándlet the last tp:<id> named, facing yawDeg (0 faces +y, 90 -x, 180 -y, 270 +x, read off live stills), level, so a still can be taken at a chosen spot and heading. A lándlet's built things arrive
      // slowly after a teleport (the ring of #5583 was not drawn after 9 s), so follow it with wait:30000 or more before shot.
      if (!lastTpCentre) throw new Error('station: name a lándlet first with tp:<landletId>');
      const dx = Number(a); const dy = Number(b); const yaw = Number(step.args[2] ?? 0);
      if (![dx, dy, yaw].every(Number.isFinite)) throw new Error('step "station:<dx>:<dy>:<yawDeg>": three numbers');
      await page.evaluate(([cx, cy, ex, ey, deg]) => {
        window.__testEndShopSpawnOrbit?.();
        window.__testTeleportShopAvatar?.(cx + ex, cy + ey, 0);
        window.__testSetShopYaw?.((deg * Math.PI) / 180);
        window.__testSetShopPitch?.(0);
        window.__testForceShopProximityCheck?.();
      }, [lastTpCentre.x, lastTpCentre.y, dx, dy, yaw]);
      await page.waitForTimeout(1000);
      return { x: lastTpCentre.x + dx, y: lastTpCentre.y + dy, yawDeg: yaw };
    }
    case 'menu':
      await ensureMenuOpen();
      return null;
    case 'petal':
      await waitForAppOpen();
      try {
        await clickModeButton(page, a, CONTROL_WAIT_MS);
      } catch (error) {
        throw new Error(`the ${a} petal could not be pressed within ${CONTROL_WAIT_MS / 1000} s: ${String(error.message).split('\n')[0]}`);
      }
      await settle(); // like `mode`: a petal for another mode loads it, and the shot should not catch the loading screen
      return null;
    case 'leaf':
      await closeOpenLeaf(); // a leaf already open covers the stem, so the next leaf's button could not be pressed and the step would pass over the old leaf
      await ensureMenuOpen();
      await press(await controlOrFail(LEAF_BUTTONS[a], `the ${a} leaf`));
      await page.waitForTimeout(400);
      return null;
    case 'land':
      if (!(await page.evaluate(() => document.body.classList.contains('shop-flying')))) return null;
      await doubleTapWorld();
      await page.waitForFunction(() => !document.body.classList.contains('shop-flying'), null, { timeout: 20000 })
        .catch(() => { throw new Error('still flying 20 s after a double tap on the world'); });
      // The flag clears when the descent starts; the avatar is down when its height stops changing.
      {
        let last = null;
        const deadline = Date.now() + 45000;
        for (;;) {
          const z = await page.evaluate(() => window.__testShopAvatarPosition?.()?.z ?? null);
          if (z !== null && last !== null && Math.abs(z - last) < 0.05) break;
          if (Date.now() > deadline) throw new Error('the avatar was still descending 45 s after landing began');
          last = z;
          await page.waitForTimeout(500);
        }
      }
      return null;
    case 'burst':
      return takeBurst({ name: a, count: b, ms: step.args[2] }, index);
    case 'walk':
      await holdWalk(a, b);
      return null;
    case 'aim':
      await holdLook(a, b);
      return null;
    case 'rise':
      await holdRise(a, b);
      return null;
    case 'look': {
      const startX = device.width / 2;
      const startY = device.height / 3;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + a, startY + b, { steps: 8 });
      await page.mouse.up();
      return null;
    }
    case 'swipe': {
      // #5495: turn the product card's view with a real pointer drag, so the swipe can be walked and read from stills.
      const selector = typeof b === 'string' && b ? b : '#product-card-view';
      const box = await page.locator(selector).first().boundingBox({ timeout: 5000 });
      if (!box) throw new Error(`step "swipe:${a}": no visible "${selector}" (open a product's card first, for example with product:1)`);
      const y = box.y + box.height / 2;
      const x0 = box.x + box.width / 2 - a / 2;
      await page.mouse.move(x0, y);
      await page.mouse.down();
      await page.mouse.move(x0 + a, y, { steps: 10 });
      await page.mouse.up();
      return { box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } };
    }
    case 'fingers': {
      // #5785: two real fingers (Chrome DevTools Protocol touches) on a model preview: spread or squeeze, or slide together.
      const kind = a ?? 'spread';
      if (!['spread', 'squeeze', 'slide'].includes(kind)) throw new Error('step "fingers:<spread|squeeze|slide>[:<selector>[:<px>]]"');
      const selector = typeof b === 'string' && b ? b : '.seller-preview-canvas';
      const px = typeof step.args[2] === 'number' ? step.args[2] : 70;
      const box = await page.locator(selector).first().boundingBox({ timeout: 5000 });
      if (!box) throw new Error(`step "fingers:${kind}": no visible "${selector}" (reach the Confirm dimensions step of Add a product first)`);
      const cx = box.x + box.width / 2; const cy = box.y + box.height / 2;
      const read = () => page.evaluate(() => window.__testPreviewPose?.() ?? null);
      const before = await read();
      const gap = kind === 'squeeze' ? px : 20; // fingers start this far either side of the centre
      const f1 = { x: cx - gap, y: cy, id: 1 }; const f2 = { x: cx + gap, y: cy, id: 2 };
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q) => ({ x: q.x, y: q.y, id: q.id })) });
      await touch('touchStart', [f1]);
      await page.waitForTimeout(60);
      await touch('touchStart', [f1, f2]);
      for (let i = 1; i <= 8; i += 1) {
        const t = i / 8;
        const move = kind === 'spread' ? [{ ...f1, x: f1.x - px * t }, { ...f2, x: f2.x + px * t }]
          : kind === 'squeeze' ? [{ ...f1, x: f1.x + (px - 20) * t }, { ...f2, x: f2.x - (px - 20) * t }]
            : [{ ...f1, x: f1.x + px * t }, { ...f2, x: f2.x + px * t }];
        await touch('touchMove', move);
        await page.waitForTimeout(30);
      }
      await touch('touchEnd', []);
      await page.waitForTimeout(500);
      return { kind, px, box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }, before, after: await read() };
    }
    case 'dbltap': {
      // #5785: a double tap on the preview, two quick real taps; the whole model should come back.
      const selector = typeof a === 'string' && a ? a : '.seller-preview-canvas';
      const box = await page.locator(selector).first().boundingBox({ timeout: 5000 });
      if (!box) throw new Error(`step "dbltap": no visible "${selector}"`);
      const x = box.x + box.width / 2; const y = box.y + box.height / 2;
      const read = () => page.evaluate(() => window.__testPreviewPose?.() ?? null);
      const before = await read();
      // Both taps go straight through the DevTools protocol, a hundred milliseconds apart: page.touchscreen.tap takes about half a second
      // on its own on a loaded machine, which is not a double tap to the page.
      // Two touch taps as pointer events sent from inside the page, in one go (pointerType 'touch'). A DevTools touch takes about 400 ms to reach a
      // page on this machine's software-drawn frames, and the page's own timers stretch the same way (measured: gaps of 120 to 500 ms), which
      // is a long press and a slow second tap, not a double tap. What is looked at here is the page's own double-tap logic, so the harness does
      // not add its delay; on a phone the two taps are a hundred milliseconds apart.
      await page.evaluate(([sel, px, py]) => {
        const c = document.querySelector(sel);
        const fire = (type) => c.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: px, clientY: py, bubbles: true }));
        fire('pointerdown'); fire('pointerup'); fire('pointerdown'); fire('pointerup');
      }, [selector, x, y]);
      await page.waitForTimeout(500);
      return { before, after: await read() };
    }
    case 'tap':
      if (typeof a === 'number') await (device.hasTouch ? page.touchscreen.tap(a, b) : page.mouse.click(a, b));
      else await press(await controlOrFail(a, `"${a}"`));
      return null;
    case 'item': {
      // #3930: a real tap on the a-th placed item that is on screen in Build, left to right.
      const spots = await page.evaluate(() => (window.__testProductScreenPositions?.() ?? [])
        .filter((p) => p && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight)
        .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
      spots.sort((l, r) => l.x - r.x);
      const spot = spots[a - 1];
      if (!spot) throw new Error(`step "item:${a}": ${spots.length} placed item(s) on screen in Build (is this Build with a lándlet that has items?)`);
      await (device.hasTouch ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
      await page.waitForTimeout(400);
      return spot;
    }
    case 'product': {
      // #4575: the Shop twin of `item`: a real tap on the a-th loaded product that is on screen, left to right.
      const n = typeof a === 'number' ? a : 1;
      const onScreen = () => page.evaluate(() => (window.__testShopProductScreenPositions?.() ?? [])
        .filter((p) => p && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight)
        .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
      let spots = await onScreen();
      // #4666, #5495: a walk that ends facing a wall of bricks found no product, and four runs in a row missed. Rather than failing at once,
      // turn the view in place (the look joystick, a little at a time, a full turn at most) until enough products are on screen.
      for (let turns = 0; spots.length < n && turns < 10; turns += 1) {
        await holdLook('right', 450);
        await page.waitForTimeout(250);
        spots = await onScreen();
      }
      spots.sort((l, r) => l.x - r.x);
      const spot = spots[n - 1];
      if (!spot) throw new Error(`step "product:${n}": ${spots.length} loaded product(s) on screen in Shop after turning all the way round (is this a lándlet with products, with the avatar standing near and looking at them?)`);
      await (device.hasTouch ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
      await page.waitForTimeout(400);
      return spot;
    }
    case 'upload': {
      // #4677: the walk of the Sell upload wizard could not pass its file step: no step chose a file. Local
      // worlds only: an upload is stored in the world it is made in.
      if (!isLocal) throw new Error('step "upload": only against a local wrangler dev (--url http://127.0.0.1:8787), it stores a file');
      const file = String(a ?? '');
      if (!file) throw new Error('step "upload:<path>[:<selector>]": a file path is needed');
      const selector = step.args[1] ? String(step.args[1]) : '#upload-file-input';
      await page.setInputFiles(selector, file);
      await page.waitForTimeout(600);
      return null;
    }
    case 'savefile': {
      // #5867: a stored model file is behind the sign-in (a plain fetch answers 401), so a look at one (its axes, its clips, where its front is) reads it
      // through this page's own session and saves the bytes in the out directory. A read of a file the site serves to any signed-in person; nothing is
      // changed. Only a stored upload (/uploads/...), so the step cannot be used to fetch anything else.
      const sitePath = String(a ?? '');
      if (!/^\/uploads\/[A-Za-z0-9._\-\/]+$/.test(sitePath) || sitePath.includes('..')) throw new Error('step "savefile:<path>": a stored upload path such as /uploads/models/<name>.glb is needed');
      const fetched = await page.evaluate(async (url) => {
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) return { status: response.status };
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { status: response.status, base64: btoa(binary) };
      }, sitePath);
      if (!fetched.base64) throw new Error(`step "savefile:${sitePath}": the site answered ${fetched.status}`);
      const file = path.join(outDir, `file-${path.basename(sitePath).replace(/[^A-Za-z0-9._-]/g, '_')}`);
      fs.writeFileSync(file, Buffer.from(fetched.base64, 'base64'));
      return { savedTo: file, bytes: fs.statSync(file).size };
    }
    case 'dragitem': {
      // #4198: Build: select the n-th placed item on screen (left to right) with a real tap, then drag it by
      // dx, dy pixels with a real mouse and report where it stood before and after (lándlet-local metres), so
      // a drag toward a slanted edge can be seen stopping at it. Moves the item: use it on the fleet's own
      // lándlet (sign in as higglehaven0) and drag it back.
      const dx = Number(step.args[1]);
      const dy = Number(step.args[2]);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error(`step "dragitem:${a}:<dx>:<dy>": dx and dy are pixels`);
      const spots = await page.evaluate(() => (window.__testProductScreenPositions?.() ?? [])
        .filter((p) => p && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight)
        .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
      spots.sort((l, r) => l.x - r.x);
      const spot = spots[a - 1];
      if (!spot) throw new Error(`step "dragitem:${a}": ${spots.length} placed item(s) on screen in Build`);
      await (device.hasTouch ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
      await page.waitForTimeout(500);
      const stateBefore = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.down();
      await page.mouse.move(spot.x + dx, spot.y + dy, { steps: 20 });
      await page.waitForTimeout(300);
      await page.mouse.up();
      await page.waitForTimeout(500);
      const stateAfter = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      return { from: stateBefore, to: stateAfter, status: await page.evaluate(() => document.getElementById('selection-action-status-text')?.textContent ?? '') };
    }
    case 'place': {
      // #4570: the catalog flow a person uses: Add product, a tile (which arms placement), then a tap in the world.
      const [tile, x, y] = step.args;
      const count = () => page.evaluate(() => (window.__testProductScreenPositions?.() ?? []).length);
      const before = await count();
      await ensureMenuOpen(); // Add product is a leaf of Build's stem: it is on screen only while the flower is open
      await press(await controlOrFail('#add-item-btn', '"Add product"'));
      const tiles = page.locator('#catalog-picker-grid .catalog-tile');
      await tiles.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      const n = await tiles.count();
      if (n < tile) throw new Error(`step "place:${tile}": the catalog shows ${n} tile(s)`);
      await tiles.nth(tile - 1).click();
      await page.waitForTimeout(500);
      await (device.hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      await page.waitForTimeout(800);
      return { itemsOnScreenBefore: before, itemsOnScreenAfter: await count() };
    }
    case 'nudge': {
      // #4570: a person taps the small arrowhead at the end of a movement axis; a script has no way to know where it is
      // on screen, so it asks the page (the hook e2e/build-axis-arrow-tap-nudge uses). Changes where the selected item
      // stands by one step: use it on the fleet's own lándlet or a local world, and Undo after.
      const axis = String(step.args[0] ?? '').toUpperCase();
      const sign = step.args[1] === '-' ? -1 : step.args[1] === '+' ? 1 : NaN;
      if (!['X', 'Y', 'Z'].includes(axis) || !Number.isFinite(sign)) throw new Error('step "nudge:<x|y|z>:<+|->": an axis and a sign');
      const point = await page.evaluate(([ax, sg]) => (window.__testAxisHandlePoints?.() ?? []).find((h) => h.axis === ax && h.sign === sg) ?? null, [axis, sign]);
      if (!point) throw new Error(`step "nudge:${axis}:${step.args[1]}": no such arrowhead on screen (select an item in Build first)`);
      const stateBefore = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      await (device.hasTouch ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y));
      await page.waitForTimeout(700);
      const stateAfter = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      return { from: stateBefore, to: stateAfter, at: { x: Math.round(point.x), y: Math.round(point.y) } };
    }
    case 'pinch': {
      // #5756: two real fingers (Chrome DevTools Protocol touches) spread apart. Each finger starts on the 'arrow' (a point on the +Y
      // arrowhead of the selected item's movement axes where no ring lies) or on the 'ground' (the lower right of the screen).
      // Reports where the selected item stood before and after, and the camera's distance from its target: a pinch zooms, and
      // moves nothing. Build, with an item selected. Moves nothing it should not; Undo if the item shows any change.
      const kinds = [step.args[0] ?? 'arrow', step.args[1] ?? 'ground'];
      if (!kinds.every((k) => k === 'arrow' || k === 'ground')) throw new Error('step "pinch:<arrow|ground>:<arrow|ground>"');
      const aimAtArrow = async () => {
        const points = await page.evaluate(() => window.__testAxisHandlePoints?.() ?? []);
        const arrow = points.find((h) => h.axis === 'Y' && h.sign === 1);
        if (!arrow) return null;
        const cx = points.reduce((n, h) => n + h.x, 0) / points.length;
        const cy = points.reduce((n, h) => n + h.y, 0) / points.length;
        const ox = arrow.x - cx; const oy = arrow.y - cy; const ol = Math.hypot(ox, oy) || 1;
        for (let k = -6; k <= 14; k += 1) {
          const x = Math.round(arrow.x + (ox / ol) * k * 2); const y = Math.round(arrow.y + (oy / ol) * k * 2);
          const hit = await page.evaluate(([px, py]) => window.__testHandleAt?.(px, py), [x, y]);
          if (hit?.arrow === 'Y' && !hit.ring) return { x, y };
        }
        return null;
      };
      const viewport = page.viewportSize();
      const ground = { x: Math.round(viewport.width * 0.85), y: Math.round(viewport.height * 0.82) };
      const arrowAim = kinds.includes('arrow') ? await aimAtArrow() : null;
      if (kinds.includes('arrow') && !arrowAim) throw new Error('step "pinch": no arrowhead to press (select an item in Build first)');
      const first = { ...(kinds[0] === 'arrow' ? arrowAim : ground), id: 1 };
      const second = { ...(kinds[1] === 'arrow' ? arrowAim : ground), id: 2 };
      const read = () => page.evaluate(() => {
        const pose = window.__testBuildCameraPose?.();
        const d = pose ? Math.hypot(pose.camera.x - pose.target.x, pose.camera.y - pose.target.y, pose.camera.z - pose.target.z) : null;
        return { item: window.__testSelectedItemState?.() ?? null, cameraDistance: d, undoOn: !document.getElementById('undo-btn')?.disabled };
      });
      const before = await read();
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q) => ({ x: q.x, y: q.y, id: q.id })) });
      await touch('touchStart', [first]);
      await page.waitForTimeout(80);
      await touch('touchStart', [first, second]);
      for (let i = 1; i <= 8; i += 1) {
        await touch('touchMove', [{ x: first.x - (80 * i) / 8, y: first.y, id: 1 }, { x: second.x + (80 * i) / 8, y: second.y, id: 2 }]);
        await page.waitForTimeout(30);
      }
      await touch('touchEnd', []);
      await page.waitForTimeout(600);
      return { fingers: kinds, first: { x: first.x, y: first.y }, second: { x: second.x, y: second.y }, before, after: await read() };
    }
    case 'drag': {
      // #4489: a real mouse press at (x, y), then a drag of (dx, dy) in 20 steps; the selected item's place before and
      // after is reported (lándlet-local metres) and the selection status line. Changes what it moves: use it on the
      // fleet's own lándlet (sign in as higglehaven0) and put the item back.
      const [x, y, dx, dy] = step.args;
      const stateBefore = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 20 });
      await page.waitForTimeout(300);
      await page.mouse.up();
      await page.waitForTimeout(500);
      const stateAfter = await page.evaluate(() => window.__testSelectedItemState?.() ?? null);
      return { from: stateBefore, to: stateAfter, status: await page.evaluate(() => document.getElementById('selection-action-status-text')?.textContent ?? '') };
    }
    case 'mode': {
      const before = await page.evaluate(() => document.body.dataset.mode);
      await clickModeButton(page, a);
      // A switch reloads the page. Wait for the new document to say which mode it is in (up to 20 s;
      // a press that landed on something else never will, and is reported below) before settling,
      // or `settle` resolves on the old page and the check reads a page that is still loading.
      if (a !== before) await page.waitForFunction((m) => document.body?.dataset.mode === m, a, { timeout: 20000 }).catch(() => {});
      await settle();
      // #3935: a press that lands on something else (Build's claim sheet covers the petals of an account with
      // no lándlet) used to report success while the page stayed where it was, and every figure after it was
      // for the wrong mode. Say so instead.
      const after = await page.evaluate(() => document.body.dataset.mode);
      if (a !== before && after !== a) throw new Error(`still in ${after} after pressing ${a}: something is covering its petal (Build's claim sheet does, for an account with no lándlet; go through Shop)`);
      return null;
    }
    case 'fly':
      await doubleTapWorld();
      return null;
    case 'settings':
      await ensureMenuOpen();
      await press(await controlOrFail(LEAF_BUTTONS.settings, 'the settings leaf'));
      await page.waitForTimeout(400);
      return null;
    case 'idle':
      await settle();
      return null;
    case 'viewport':
      await page.setViewportSize({ width: a, height: b });
      await page.waitForTimeout(300);
      return null;
    case 'textsize':
      // #5300: a resize follows, as it does when the browser's own text-size setting changes, so what lays itself out from the root
      // size (the flower's petals and leaves, src/ui/bud.js layoutStem) does it again: without it a still showed the 100% layout
      // under doubled text, with words cut off that a person with large text never sees.
      await page.evaluate((percent) => {
        document.documentElement.style.setProperty('font-size', `${percent}%`, 'important');
        window.dispatchEvent(new Event('resize'));
      }, a);
      await page.waitForTimeout(300);
      return null;
    case 'wait':
      await page.waitForTimeout(a);
      return null;
    case 'focus':
      // #5685 follow-up, area 13: where keyboard focus stands now (what it is, its accessible name, whether it shows a ring), so a
      // run of `key:Tab` steps reads as the order a keyboard user meets the page in.
      return page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return { tag: 'body' };
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(), id: el.id || undefined, role: el.getAttribute('role') || undefined,
          name: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 60) || el.getAttribute('title') || '',
          ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 || style.boxShadow !== 'none',
          inView: box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth && box.width > 0,
        };
      });
    case 'probe': {
      // #5685: once a second for <seconds>, the far view's counts and how the work queue is pacing, so the arrival of a
      // large lándlet's real content (after tp:) reads as a series: when the far models stand in and when they are replaced.
      const seconds = Number(a) || 30;
      const rows = [];
      for (let i = 0; i <= seconds; i += 1) {
        rows.push(await page.evaluate(() => ({
          far: window.__shopFarViewStats?.() ?? null,
          queue: window.__worldWorkQueueStats?.() ?? null,
        })).then((row) => ({ t: i, ...row })).catch(() => ({ t: i })));
        if (i < seconds) await page.waitForTimeout(1000);
      }
      return rows;
    }
    case 'slow': {
      // Chrome's own animation clock, so CSS animations and transitions run slower and a still
      // every few hundred ms can show a leaf unfolding (#3876). slow:1 restores it.
      animationSession ||= await page.context().newCDPSession(page);
      await animationSession.send('Animation.enable');
      await animationSession.send('Animation.setPlaybackRate', { playbackRate: a });
      return null;
    }
    case 'cpuprofile': {
      // #5018: start or stop Chrome's sampling profiler (0.5 ms between samples). stop writes the profile (open it in the
      // browser's Performance panel) and reports the functions that spent the most time in themselves.
      profileSession ||= await page.context().newCDPSession(page);
      if (a === 'start') {
        await profileSession.send('Profiler.enable');
        await profileSession.send('Profiler.setSamplingInterval', { interval: 500 });
        await profileSession.send('Profiler.start');
        return null;
      }
      const { profile } = await profileSession.send('Profiler.stop');
      const file = path.join(outDir, safeShotName('cpuprofile', index).replace(/\.png$/, '.cpuprofile'));
      fs.writeFileSync(file, JSON.stringify(profile));
      return { file, ...summariseCpuProfile(profile) };
    }
    case 'fail': {
      // #4576: answer /api calls with a failure from here on (see parseStep), to read what a person sees.
      if (failHandler) await page.unroute('**/api/**', failHandler);
      const kind = String(a);
      const only = b ? String(b) : null;
      failHandler = async (route) => {
        if (only && !route.request().url().includes(only)) return route.continue();
        if (kind === 'offline') return route.abort('connectionfailed');
        const status = Number(kind);
        const body = status === 429
          ? { error: 'Too many attempts. Wait a while and try again.', limit: 20, windowSeconds: 900, retryAfterSeconds: 420 }
          : status === 401 ? { error: 'Not authenticated' }
            : status === 500 ? { error: 'Internal server error', code: 'internal_error' }
              : { error: 'Internal server error' };
        return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      };
      await page.route('**/api/**', failHandler);
      return null;
    }
    case 'unfail':
      if (failHandler) await page.unroute('**/api/**', failHandler);
      failHandler = null;
      return null;
    case 'type': {
      // #4572: a tap on the box (a finger, so the page sees focus the way it does for a person), then the text
      // typed one key at a time, which fires the page's own input events. Press Send with a tap step after it.
      const box = await controlOrFail(a, `"${a}"`);
      await press(box);
      // #3545: what is already in the box is replaced, as a person selects a prefilled number before typing (a length
      // field starts at "1.50"; typing "0.90" after it made "1.500.90").
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type(String(b), { delay: 20 });
      await page.waitForTimeout(300);
      return null;
    }
    case 'hold': {
      // #5026: a key held down for ms, then let go (see parseStep).
      const [key, ms] = step.args;
      await page.keyboard.down(key);
      await page.waitForTimeout(ms);
      await page.keyboard.up(key);
      await page.waitForTimeout(300);
      return null;
    }
    case 'key':
      // A real key press (a Playwright key name: KeyN, Escape, Shift+KeyN), for the keyboard ways
      // in (#3824). The page's own handlers see an ordinary keydown.
      await page.keyboard.press(String(a));
      await page.waitForTimeout(400);
      return null;
    case 'shot': {
      const file = path.join(outDir, safeShotName(a, index));
      // scale 'css': one image pixel per CSS pixel, so a phone shot is 390x844 whatever the screen density.
      await page.screenshot({ path: file, scale: 'css' });
      result.screenshots.push(file);
      return file;
    }
    case 'aria': {
      // #4574: the accessibility tree of one part of the page as a screen reader gets it (role, name, state, in reading
      // order), for the first element matching the selector (colons allowed: `aria:#item-card`). `aria` alone is the whole page.
      const selector = step.args[0] || 'body';
      return page.locator(selector).first().ariaSnapshot({ timeout: 10000 });
    }
    case 'rect': {
      // #4674: the first match's box in CSS pixels, the viewport, whether the whole box is in view (inside the part of the page that scrolls it), and whether it has focus.
      const selector = step.args[0];
      return page.locator(selector).first().evaluate((el) => {
        const box = el.getBoundingClientRect();
        const view = { width: window.innerWidth, height: window.innerHeight };
        // The part of the page that scrolls it (the nearest ancestor that scrolls), because a field inside a card can be
        // far below the fold and still be exactly where a person sees it once the card has scrolled to it.
        let scroller = el.parentElement;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        const frame = scroller ? scroller.getBoundingClientRect() : { top: 0, left: 0, bottom: view.height, right: view.width };
        const top = Math.max(0, frame.top);
        const bottom = Math.min(view.height, frame.bottom);
        return {
          box: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
          viewport: view,
          inView: box.top >= top && box.bottom <= bottom && box.left >= 0 && box.right <= view.width,
          scrollerBox: scroller ? { top: Math.round(top), bottom: Math.round(bottom) } : null,
          focused: document.activeElement === el,
        };
      }, null, { timeout: 10000 });
    }
    case 'stats':
      return frameStats();
    case 'lap': {
      // #3935: the figures since the last lap (or the start), then a fresh count: one row per phase of a run.
      const lap = await frameStats();
      await page.evaluate(() => window.__frameMonitor?.reset()).catch(() => {});
      return lap;
    }
    case 'budget': {
      // #3935: the figures since the last lap (or the start) against a stated limit; the run goes on either way.
      const [metric, limit] = step.args;
      return evaluateBudget(metric, limit, await frameStats());
    }
    case 'pos':
      return page.evaluate(() => ({
        avatar: window.__testShopAvatarPosition?.() ?? null,
        mode: document.body.dataset.mode,
        shopReady: document.body.classList.contains('shop-ready'),
        flying: document.body.classList.contains('shop-flying'),
        sellWorldView: window.__sellWorldViewActive?.() ?? null,
        sellBounds: window.__sellWorldGroundBounds?.() ?? null,
      }));
    case 'cover':
      return measureCover();
    case 'mem': // #4484: what the page holds right now (GPU geometries and textures, JS heap, models cached)
      return page.evaluate(() => ({ ...(window.__shopMemoryNow?.() ?? null) }));
    case 'others': // #4509: the other people this page has drawn: where, whether away (afk), and the clip each plays
      return page.evaluate(() => (window.__shopOtherAvatars ?? []).map((o) => ({ builderId: o.builderId, x: o.x, y: o.y, drawnX: o.drawnX, drawnY: o.drawnY, z: o.z, drawnZ: o.drawnZ, afk: o.afk, animState: o.animState, playingClip: o.playingClip, bodyTemplateId: o.bodyTemplateId })));
    case 'far': // #5782: how many far people this page is drawing (the far ring's one instanced mesh), the first three, and what a frame costs now
      return page.evaluate(() => ({ count: window.__shopFarPeopleCount ? window.__shopFarPeopleCount() : 0, first: (window.__shopFarPeople ? window.__shopFarPeople() : []).slice(0, 3), draw: window.__testShopDrawStats?.({ settle: false }) ?? null }));
    case 'attention': // #6084, #6083: what holds the avatar's attention (and so what it reaches toward), and what the frame's test visited
      return page.evaluate(() => ({ ...(window.__testShopAttention?.() ?? null), avatar: window.__testShopAvatarPosition?.() ?? null, animState: window.__shopAvatarAnimState ?? null }));
    case 'buildlod': // #6098: Build: how many placements show each version, how many still have no versions attached, how many are held back undrawn, and the batches drawn
      return page.evaluate(() => ({ atMs: Math.round(performance.now()), lod: window.__testBuildLodCounts?.() ?? null, batches: window.__testBuildBatchCounts?.() ?? null, quietSyncs: window.__testBuildBatchQuietSyncs?.() ?? null, partialSyncs: window.__testBuildBatchPartialSyncs?.() ?? null }));
    case 'scene': // #6093: what a frame walks whatever is drawn: the objects the matrix pass visits (and how many work their matrix out again each frame) and those the renderer's search visits, by where they hang
      return page.evaluate(() => {
        const scenes = window.__liveSiteScenes ?? [];
        if (!scenes.length) return null;
        const count = (o) => { let n = 1; for (const c of o.children) n += count(c); return n; };
        const scene = scenes.map((candidate) => ({ candidate, n: count(candidate) })).sort((a, b) => b.n - a.n)[0].candidate; // the world's, not a preview's
        const label = (o) => (o.name || o.type).replace(/[0-9a-f]{8,}|\d+/g, '#').slice(0, 40);
        const groups = new Map();
        const total = { objects: 0, matrixPass: 0, recomposed: 0, drawSearch: 0 };
        const walk = (o, key, inPass, inDraw, depth) => {
          const here = depth === 2 ? `${key} > ${label(o)}` : key;
          const g = groups.get(here) ?? { objects: 0, matrixPass: 0, recomposed: 0, drawSearch: 0 };
          groups.set(here, g);
          for (const t of [g, total]) { t.objects += 1; if (inPass) { t.matrixPass += 1; if (o.matrixAutoUpdate) t.recomposed += 1; } if (inDraw) t.drawSearch += 1; }
          // three's matrix pass goes on to every child, seen or not; only an object that replaces the pass stops it (the placement
          // handle holder, and a handle helper at rest, which say so). The renderer's search stops at what is not visible.
          const onward = inPass && !o.isPlacementHandleHolder && !(o.restsWhileHidden === true && o.visible === false);
          // #6094: a placement at rest goes into its shown children only (its hidden parts wait until it moves).
          for (const c of o.children) walk(c, here, onward && !(o.restsHiddenParts === true && c.visible === false) && !(o.restsBatchedChildren === true && c.restsInBatch === true), inDraw && o.visible !== false && c.visible !== false, depth + 1); // #6102: a group leaves the placements a batch draws out of its pass
        };
        for (const child of scene.children) walk(child, label(child), true, child.visible !== false, 1);
        const top = [...groups.entries()].sort((a, b) => b[1].matrixPass - a[1].matrixPass).slice(0, 18).map(([where, g]) => ({ where, ...g }));
        return { scenes: scenes.length, total, top };
      });
    case 'fades': // #5845: the batch fades so far (started, running, hard swaps and why), the versions the placements show, how many drawn placements show a worse version than a farther one, and (`sizes`) how large on screen the placements drawn in each version are, in view and in all
      return page.evaluate(() => ({ crossfades: window.__testShopBatchCrossfades?.() ?? null, tiers: window.__testShopBatchTierCounts?.() ?? null, orderViolations: window.__testShopBatchOrderViolations?.() ?? null, sizes: window.__testShopBatchTierSizes?.() ?? null, sets: (() => { const sets = window.__testShopSetTiers?.() ?? []; const px = sets.map((set) => set.px).filter((value) => Number.isFinite(value)); return { count: sets.length, farPictured: sets.filter((set) => set.farPictured === true).length, pxMin: px.length ? Math.min(...px) : null, pxMax: px.length ? Math.max(...px) : null }; })() }));
    case 'pictured': // #5845: the rule that judges a set whose far versions carry their sides' picture at a lone product's sizes, off or on for this page
      return page.evaluate((on) => { window.__testSetShopFarPictured?.(on); window.__testForceShopProximityCheck?.(); }, step.args[0] === 'on');
    case 'marks':
      // #3873: where the time went in this document's life (after a mode switch, the reload that
      // switch caused): the app's own start-up marks and the slowest requests, all in ms since
      // navigation start.
      return page.evaluate(() => {
        const marks = Object.fromEntries(performance.getEntriesByType('mark')
          .filter((m) => m.name.startsWith('hh:')).map((m) => [m.name.slice(3), Math.round(m.startTime)]));
        const nav = performance.getEntriesByType('navigation')[0];
        const resources = performance.getEntriesByType('resource');
        const slowest = resources.slice().sort((x, y) => y.duration - x.duration).slice(0, 8)
          .map((r) => ({ url: r.name.replace(location.origin, ''), startMs: Math.round(r.startTime), durationMs: Math.round(r.duration), kb: Math.round((r.transferSize || 0) / 1024) }));
        return {
          marks,
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          loadMs: nav ? Math.round(nav.loadEventEnd) : null,
          requests: resources.length,
          transferKb: Math.round(resources.reduce((n, r) => n + (r.transferSize || 0), 0) / 1024),
          slowest,
        };
      });
    default:
      throw new Error(`unhandled step ${step.command}`);
  }
}


// #3542: `--cover-report`. A fixed list of states, one row each, printed as a markdown table.
// A state that cannot be reached from here (needs a product in view, an item placed, an
// assistant on shift) is listed as not measured, with the reason, so the gaps are visible.
async function runCoverReport() {
  const rows = [];
  const measure = async (state, action) => {
    try {
      if (action) await action();
      // A mode switch reloads the page: wait for the title splash to be gone, or it is what gets measured.
      await page.waitForFunction(() => {
        const splash = document.getElementById('loading-screen');
        return !splash || splash.classList.contains('loading-screen-hidden') || getComputedStyle(splash).display === 'none';
      }, null, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(900);
      const cover = await measureCover();
      // One picture per state beside the table, to check the number against what is on screen.
      await page.screenshot({ path: path.join(outDir, safeShotName(`cover-${state}`, rows.length + 1)) }).catch(() => {});
      rows.push({ state, cover });
    } catch (error) {
      rows.push({ state, note: `could not reach it: ${error.message.split('\n')[0]}` });
    }
  };
  await measure('Shop, arrival (flying)');
  await measure('Shop, walking', () => doubleTapWorld());
  await measure('Settings, General tab', async () => {
    await page.click('#account-menu-toggle');
    await page.click('#settings-btn');
    await page.click('.settings-tab-btn[data-section="general"]');
  });
  for (const tab of ['shop', 'build', 'sell']) {
    await measure(`Settings, ${tab[0].toUpperCase()}${tab.slice(1)} tab`, () => page.click(`.settings-tab-btn[data-section="${tab}"]`));
  }
  await page.click('#settings-close-btn').catch(() => {});
  // Switching mode can show the title/loading screen again; measure once it has gone.
  const switchMode = async (mode) => {
    await clickModeButton(page, mode, 8000);
    await settle();
    await page.waitForSelector('#loading-screen', { state: 'hidden', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1200);
  };
  await measure('Build, no landlet (claim sheet)', () => switchMode('build'));
  // The claim sheet sits over the mode buttons; close it to reach the next mode.
  await page.click('#claim-back-btn', { timeout: 3000 }).catch(() => {});
  await measure('Sell, idle', () => switchMode('sell'));
  // #3701: My products is a leaf of the bud; open it from its petal (the old Products button is gone).
  await measure('Sell, My products open', async () => {
    await page.click('#account-menu-toggle');
    await page.click('#bud-petal-sell-my-products');
    await page.waitForSelector('#seller-modal.visible', { timeout: 10000 });
  });
  rows.push({ state: 'Shop, a product open', note: 'needs a product in view; not automated' });
  rows.push({ state: 'Build, an item selected', note: 'needs a placed item; not automated' });
  rows.push({ state: 'Assistant panel', note: 'needs an assistant on shift; not automated' });
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  console.log(`Interface cover at ${viewport.width}x${viewport.height} (${options.size ? 'touch' : options.desktop ? 'desktop' : 'phone'}), ${new Date().toISOString().slice(0, 10)}, ${baseUrl}.`);
  console.log('Share of the screen covered by anything that paints over the 3D view, overlap counted once, translucent surfaces counted by full area.');
  console.log('');
  console.log(coverTable(rows));
}

try {
  await signIn();
  const landing = await page.goto(`${baseUrl}/${options.query || ''}`, { waitUntil: 'domcontentloaded' });
  if (landing && landing.status() === 401) fail(`live-site: ${gateRefusalMessage(401)}`);
  await settle();
  if (options.login === 'local') await clearLocalVerifyModal();
  if (options.with) await openPeer();
  // #3483: what happened before the first step (the title screen and first
  // load), kept apart from the steps' own figures, which start from a reset.
  result.startup = await frameStats().catch(() => null);
  await page.evaluate(() => window.__frameMonitor?.reset()).catch(() => {});
  if (options.coverReport) {
    await runCoverReport();
    await browser.close();
    process.exit(0);
  }
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const label = [step.command, ...step.args].join(':').replace(/:+$/, '');
    try {
      const value = await runStep(step, i + 1);
      // #3483: when the step ended, in the page's own clock (ms since
      // navigation), the same one `stats.longTasks.longestAtMs` uses, so a
      // reader can tell which step a long task fell in.
      const endedAtMs = await page.evaluate(() => Math.round(performance.now())).catch(() => null);
      if (step.command === 'budget') {
        // An over-budget step fails the run (exit 2) but does not stop the steps after it, so one run can hold several phases to account.
        if (!value.within) console.error(`live-site: ${value.line}`);
        result.steps.push({ step: label, ok: value.within, endedAtMs, budget: value, ...(value.within ? {} : { error: value.line }) });
        continue;
      }
      result.steps.push({ step: label, ok: true, endedAtMs, ...(value !== null && (step.command === 'stats' || step.command === 'lap') ? { stats: value } : {}), ...(step.command === 'cover' ? { cover: value } : {}), ...(step.command === 'mem' ? { mem: value } : {}), ...(step.command === 'others' ? { others: value } : {}), ...(step.command === 'far' ? { far: value } : {}), ...(step.command === 'attention' ? { attention: value } : {}), ...(step.command === 'scene' ? { scene: value } : {}), ...(step.command === 'buildlod' ? { buildlod: value } : {}), ...(step.command === 'fades' ? { fades: value } : {}), ...(step.command === 'pos' ? { pos: value } : {}), ...(step.command === 'peer' && ['pos', 'join'].includes(step.args[0]) ? { pos: value } : {}), ...(step.command === 'marks' ? { marks: value } : {}), ...(step.command === 'aria' ? { aria: value } : {}), ...(step.command === 'rect' ? { rect: value } : {}), ...(step.command === 'savefile' ? { saved: value } : {}), ...(step.command === 'dragitem' || step.command === 'drag' || step.command === 'nudge' || step.command === 'pinch' || step.command === 'place' ? { drag: value } : {}), ...(step.command === 'fingers' || step.command === 'dbltap' ? { preview: value } : {}), ...(step.command === 'pushpeer' ? { push: value } : {}), ...(step.command === 'swipe' ? { swipe: value } : {}), ...(step.command === 'probe' ? { probe: value } : {}), ...(step.command === 'focus' ? { focus: value } : {}) });
    } catch (error) {
      // #3817: one plain line naming the step, on the screen as well as in the report.
      const line = `step "${label}" failed: ${error.message.split('\n')[0]}`;
      console.error(`live-site: ${line}`);
      result.steps.push({ step: label, ok: false, error: line });
      break;
    }
  }
  result.frame = await frameStats();
  for (const [key, samples] of timingSamples) result.timings[key] = summarizeTimings(samples);
  if (options.serverTiming) {
    result.serverTimings = {};
    for (const [key, samples] of serverTimingSamples) result.serverTimings[key] = summariseServerTimings(samples);
  }
} finally {
  await browser.close();
}
if (options.fakeStripe) result.fakeStripe = fakeStripePlan;
console.log(JSON.stringify(result, null, 2));
process.exit(result.steps.some((s) => !s.ok) ? 2 : 0);
