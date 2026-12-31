// Shared flows for the e2e suite (see e2e/README.md). Extracted from the
// same handful of steps every test needs — launching a browser page against
// a running `wrangler dev`, picking/creating a builder or seller identity,
// and claiming a landlet — so individual test files read as "what's
// actually being verified" rather than repeating this boilerplate each time.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';

// #2728: a test file that throws an uncaught error (most often a
// page.waitForSelector/waitForFunction that genuinely times out, with
// nothing catching it) before reaching its own finish() call below never
// calls browser.close(), which can leave the Playwright-launched browser's
// connection open and the process sitting there instead of exiting. Since
// run-all.mjs's execCapture runs each test file via a plain, timeout-less
// execSync, a file stuck like this hangs the *entire* CI shard (every other
// file queued behind it, too), not just itself — confirmed twice already
// (shop-submit-feedback.test.mjs, shop-idle-sit-randomization.test.mjs, both
// patched locally for PR #2725) before this systemic fix. Every e2e test
// file imports from this module, and both of the two ways a test file gets
// a browser — launchPage() below, or a file that calls chromium.launch()
// itself (see e.g. admin-action-log-page.test.mjs) — go through this same
// chromium object, so patching its launch() here once, process-wide, tracks
// every browser any test file opens without needing to touch all ~190
// individual test files. A multi-browser test (e.g.
// multiplayer-presence.test.mjs) closes its extra browsers itself before
// calling finish() with the last one; wrapping close() too keeps the set
// accurate as each one is closed, manually or by finish().
const activeBrowsers = new Set();
const originalChromiumLaunch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  const browser = await originalChromiumLaunch(...args);
  activeBrowsers.add(browser);
  const originalClose = browser.close.bind(browser);
  browser.close = async (...closeArgs) => {
    activeBrowsers.delete(browser);
    return originalClose(...closeArgs);
  };
  return browser;
};

// Registering these listeners is itself what matters here, independent of
// exactly why a given uncaught error previously left the process hanging
// instead of crashing outright: Node only skips its own default
// crash-and-exit behavior once something is listening, so leaving these
// unregistered is never safer. closes whatever browsers this process still
// has open, then force-exits — the same cleanup finish() below does on the
// success/expected-failure path, just reached from an unexpected one.
async function emergencyShutdown(err, source) {
  console.error(`e2e: ${source} before finish() — closing ${activeBrowsers.size} open browser(s) and exiting`, err);
  for (const browser of activeBrowsers) {
    try {
      await browser.close();
    } catch { /* best effort */ }
  }
  process.exit(1);
}
process.on('uncaughtException', (err) => emergencyShutdown(err, 'uncaught exception'));
process.on('unhandledRejection', (err) => emergencyShutdown(err, 'unhandled rejection'));

// #6077: a walk's own requests to the local server each go out on a connection of their own. The dev server closes a
// connection that has stood idle, and a request sent on a kept one in the moment before this side hears of it is dropped with
// nothing answered ("fetch failed: other side closed"). A walk that reads the local database between requests is busy, and
// deaf, for seconds at a time, which is when that happens; and a POST that put a product in a cart cannot simply be asked
// again. #6061 sent "connection: close" on one walk's own calls, and the failure came back on main (run 52967276720), because
// that header only closes the connection afterwards: the request itself still goes out on whatever connection an earlier
// request without the header left open (measured against a small local server: a plain GET, then a POST with the header, left
// from the same local port). So every request this process makes to this machine carries it, and none is ever kept. All but
// five walks import this module, so this is the one place (not reached: fake-stripe-card-step, -dispute and -payout, which do
// not import it and send most of theirs through the browser library's own client; see steadyGet below for that one). Requests
// to anywhere else (a provider's test service) are left alone.
const plainFetch = globalThis.fetch;
const toThisMachine = (input) => {
  try {
    const { hostname } = new URL(typeof input === 'string' ? input : (input?.url ?? String(input)));
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  } catch { return false; }
};
globalThis.fetch = (input, init) => {
  if (!toThisMachine(input)) return plainFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('connection', 'close');
  return plainFetch(input, { ...init, headers });
};

// Only overridden when PLAYWRIGHT_CHROMIUM_PATH is explicitly set — e.g. a
// sandbox with a pre-installed, version-pinned browser at a nonstandard
// path (skipping `playwright install`'s own download). Left unset,
// chromium.launch() finds the browser on its own via Playwright's normal
// resolution (honoring PLAYWRIGHT_BROWSERS_PATH when that's set too),
// which is what makes this portable to a plain `npx playwright install`
// environment like CI, instead of only ever working against one sandbox's
// specific directory layout.
const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
// Literal IP, not "localhost" — see run-all.mjs's own comment on the
// intermittent dual-stack DNS resolution race this sidesteps.
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
// Matches the value this repo's own .dev.vars sets for local `wrangler
// dev` (see worker/index.js's handleAdminBootstrap and migrations/
// 0055_admin_role.sql) — overridable for a CI/CD environment that
// provisions its own secret instead of committing one.
const ADMIN_BOOTSTRAP_SECRET = process.env.E2E_ADMIN_BOOTSTRAP_SECRET || 'local-dev-admin-secret';

// Plain Node-side fetch, deliberately not page.evaluate(fetch(...)) —
// running this inside the browser page would share (and overwrite) the
// cookie jar of whichever real player identity that page is mid-test as,
// clobbering their session. A bare fetch here has its own, entirely
// separate cookie state.
async function adminApi(path, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...options.headers,
    },
  });
  return { response, body: await response.json() };
}

function extractSessionCookie(response) {
  const setCookie = response.headers.get('set-cookie');
  const match = setCookie?.match(/hh_session=([^;]+)/);
  return match ? `hh_session=${match[1]}` : null;
}

// #5150: a test that fakes the card step on the client (patches the sign-up response to read id_verified) must also clear it on
// the server, which now refuses every world route until it is. Call it with the real sign-up response; with no session
// cookie in it (any other call) it does nothing. Stripe is never configured here, so confirm-card's simulated fallback grants it.
export async function grantCardOnServer(response) {
  const setCookie = response.headers()['set-cookie'] ?? '';
  const match = setCookie.match(/hh_session=([^;]+)/);
  if (!match) return;
  await fetch(`${BASE_URL}/api/auth/confirm-card`, { method: 'POST', headers: { cookie: `hh_session=${match[1]}` } });
}

// One throwaway admin account, reused for the lifetime of this process
// (each e2e test file runs as its own process — see run-all.mjs — so this
// caches per file, not across the whole suite).
let adminCookiePromise = null;
export async function ensureAdminSession() {
  if (adminCookiePromise) return adminCookiePromise;
  adminCookiePromise = (async () => {
    const email = `e2e-admin-${crypto.randomUUID()}@e2e.test`;
    const signedUp = await adminApi('/auth/signup', null, {
      method: 'POST',
      body: JSON.stringify({
        email, password: 'e2e-admin-password-123', username: `e2e-admin-${crypto.randomUUID().slice(0, 8)}`,
        ageAttested: true,
      }),
    });
    const cookie = extractSessionCookie(signedUp.response);
    // #5150: the server refuses every world route (the admin's world and landlet calls included) until the card step is
    // cleared; Stripe is never configured here, so confirm-card's simulated fallback grants it, as a real signup's modal does.
    await adminApi('/auth/confirm-card', cookie, { method: 'POST' });
    const bootstrapped = await adminApi('/auth/admin-bootstrap', cookie, {
      method: 'POST',
      body: JSON.stringify({ secret: ADMIN_BOOTSTRAP_SECRET }),
    });
    if (bootstrapped.response.status !== 200) {
      throw new Error(`ensureAdminSession: admin-bootstrap failed (${bootstrapped.response.status}) — `
        + 'does .dev.vars configure ADMIN_BOOTSTRAP_SECRET for this wrangler dev instance?');
    }
    return cookie;
  })();
  return adminCookiePromise;
}

// The exact email chooseIdentity derives from a label for its own signup
// call below — exported so a test that needs to act on that same account
// from outside the page (grantAdmin below, or a raw adminApi/fetchJson
// call keyed by email) never risks drifting from chooseIdentity's own
// derivation by keeping a second copy of this regex.
export function emailForLabel(label) {
  return `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}@e2e.test`;
}

// #653: grants admin to an already-signed-up account by email, via the
// real POST /api/auth/grant-admin endpoint — for a test whose own in-world
// browser-session account (not ensureAdminSession's separate throwaway
// one) needs to be an admin, e.g. to keep exercising the now-admin-only
// simulated-purchase path (handleInstancePurchase's own #653 comment)
// without losing whatever in-world state (a claimed landlet, an uploaded
// product) that session already built up under its own cookie jar.
// is_admin takes effect on this account's very next request — currentUser
// (worker/lib/auth.js) re-joins the live users row every time, nothing
// about it is cached in the session token itself.
export async function grantAdmin(email) {
  const adminCookie = await ensureAdminSession();
  const granted = await adminApi('/auth/grant-admin', adminCookie, {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
  if (granted.response.status !== 200) {
    throw new Error(`grantAdmin: grant-admin failed (${granted.response.status}) for ${email}`);
  }
  return granted.body;
}

const GROW_WORLD_MAX_STEPS = 20;

// The real growth mechanism is now automatic (worker/index.js's scheduled()
// export, on a Cron Trigger) — nothing a real player's browser does
// anymore, and Cron Triggers don't fire inside a plain `wrangler dev`
// process the way this suite runs one. This is the e2e suite's own stand-in
// for that: log in as an admin (see ensureAdminSession above) and drive the
// exact same admin-gated endpoints the scheduled job itself calls, so a
// fresh test world always has something claimable. Ported from the removed
// growTheWorld/expandToEncloseGenerating/generateRingAtBoundary in
// src/main.js — same two-phase shape (expand to enclose what's already
// generating, then generate+complete a fresh ring at the boundary if
// nothing's greenbelt yet), just driven from Node instead of a browser.
export async function growWorldAsAdmin() {
  const cookie = await ensureAdminSession();
  const hasGreenbelt = async () => (await adminApi('/landlets?status=greenbelt&limit=1', cookie)).body.landlets.length > 0;
  const hasGenerating = async () => (await adminApi('/landlets?status=generating&limit=1', cookie)).body.landlets.length > 0;

  for (let i = 0; i < GROW_WORLD_MAX_STEPS; i++) {
    if (await hasGreenbelt()) return;
    if (!(await hasGenerating())) break;
    const expanded = await adminApi('/world/expand', cookie, { method: 'POST' });
    if (expanded.response.status !== 200) break; // ratio gate refused — nothing more to enclose this way
  }
  if (await hasGreenbelt()) return;

  let world = (await adminApi('/world', cookie)).body.world;
  let innerRadiusM = world.radiusM;
  let ring = null;
  for (let attempt = 0; attempt < GROW_WORLD_MAX_STEPS && !ring; attempt++) {
    const prefix = `e2e-ring-${Math.round(innerRadiusM)}-${Date.now().toString(36)}`;
    const generated = await adminApi('/land-candidates/generate-ring', cookie, {
      method: 'POST',
      body: JSON.stringify({ prefix, count: 12, innerRadiusM }),
    });
    if (generated.response.status === 201) {
      ring = { ringId: prefix, outerRadiusM: generated.body.outerRadiusM };
    } else if (generated.body.error === 'Generated ring would overlap existing land candidates') {
      innerRadiusM += world.expansionIncrementM;
    } else {
      throw new Error(`growWorldAsAdmin: generate-ring failed — ${generated.body.error}`);
    }
  }
  if (!ring) throw new Error('growWorldAsAdmin: could not find clear room to generate a new ring');

  for (let i = 0; i < GROW_WORLD_MAX_STEPS; i++) {
    world = (await adminApi('/world', cookie)).body.world;
    if (world.radiusM >= ring.outerRadiusM) break;
    await adminApi('/world/expand', cookie, { method: 'POST' });
  }
  const completed = await adminApi(`/land-candidate-rings/${ring.ringId}/generation-complete`, cookie, { method: 'POST' });
  if (completed.response.status !== 200) {
    throw new Error(`growWorldAsAdmin: generation-complete failed — ${completed.body.error}`);
  }
}

// POST /api/landlets is admin-gated (an anonymous caller could otherwise
// insert a landlet pre-assigned to any real builder ID, bypassing every
// invariant the real claim flow enforces) — this is the e2e suite's own
// way of seeding a landlet directly for a test that only cares about what
// happens after claiming it, not about claim-map UI/generation itself
// (which claimLandlet and growWorldAsAdmin above already exercise).
export async function createGreenbeltLandletAsAdmin(landletId, { areaM2 = 1000 } = {}) {
  const cookie = await ensureAdminSession();
  const created = await adminApi('/landlets', cookie, {
    method: 'POST',
    body: JSON.stringify({ landletId, name: landletId, areaM2, status: 'greenbelt' }),
  });
  if (created.response.status !== 201) {
    throw new Error(`createGreenbeltLandletAsAdmin: create failed — ${created.body.error}`);
  }
}

// Same admin-gated seeding shape as createGreenbeltLandletAsAdmin above, but
// for a landlet stuck in 'generating' -- lets a test control whether the
// world circle already encloses it (center near the origin) or not (a
// center far enough out that landletMaxWorldRadius exceeds any real test
// world's own radiusM, worker/geometry.js's own formula with no polygon:
// hypot(center) + sameAreaRadius(areaM2)) without needing to drive the real
// generate-ring/world-expand flow growWorldAsAdmin above already exercises.
export async function createGeneratingLandletAsAdmin(landletId, { areaM2 = 1000, center = { x: 0, y: 0 } } = {}) {
  const cookie = await ensureAdminSession();
  const created = await adminApi('/landlets', cookie, {
    method: 'POST',
    body: JSON.stringify({ landletId, name: landletId, areaM2, status: 'generating', center }),
  });
  if (created.response.status !== 201) {
    throw new Error(`createGeneratingLandletAsAdmin: create failed — ${created.body.error}`);
  }
}

// #489: land cap now actually gates vertical construction and auction
// bidding, and every fresh builder's owned area already equals their
// default cap exactly — so a suite whose real point is something *else*
// (the level-controls UI, a second bid on top of an already-owned
// landlet, ...) needs a way to give its test builder real cap headroom
// first, the same "admin-gated escape hatch, same reasoning as
// createGreenbeltLandletAsAdmin" story POST /api/landlets already has.
export async function grantLandCapHeadroomAsAdmin(builderId, amountCents = 1000000) {
  const cookie = await ensureAdminSession();
  const granted = await adminApi(`/builders/${builderId}/land-cap-grants`, cookie, {
    method: 'POST',
    body: JSON.stringify({ amountCents }),
  });
  if (granted.response.status !== 201) {
    throw new Error(`grantLandCapHeadroomAsAdmin: grant failed — ${granted.body.error}`);
  }
}

// POST /api/credit-orbs is admin-gated the same "escape hatch" reasoning as
// grantLandCapHeadroomAsAdmin above — the real spawn cadence
// (spawnCreditOrbIfDue, ~70min apart by default) is far too slow for a
// test that only cares about what happens once an orb exists. x/y are
// landlet-local (matching placed_instances' own position shape, per
// docs/API.md's "Credit orbs"), not world coordinates — add the landlet's
// own center.x/y to get the world position window.__testTeleportShopAvatar
// expects, the same conversion e2e/community-sign-edit-char-limit-guard.test.mjs
// already does for a sign instance's own x/y.
export async function seedCreditOrbAsAdmin(landletId, { x = 0, y = 0 } = {}) {
  const cookie = await ensureAdminSession();
  const seeded = await adminApi('/credit-orbs', cookie, {
    method: 'POST',
    body: JSON.stringify({ landletId, x, y }),
  });
  if (seeded.response.status !== 201) {
    throw new Error(`seedCreditOrbAsAdmin: seed failed — ${seeded.body.error}`);
  }
  return seeded.body.orbId;
}

// #629: auction bidding now requires the bidder to actually hold enough
// higgles_balance_cents to cover their bid — independent of land cap (see
// grantLandCapHeadroomAsAdmin just above), so a suite whose real point is
// something else needs this too whenever its test bidder places a real bid.
export async function grantHigglesAsAdmin(builderId, amountCents = 1000000) {
  const cookie = await ensureAdminSession();
  const granted = await adminApi(`/builders/${builderId}/higgles-grants`, cookie, {
    method: 'POST',
    body: JSON.stringify({ amountCents }),
  });
  if (granted.response.status !== 201) {
    throw new Error(`grantHigglesAsAdmin: grant failed — ${granted.body.error}`);
  }
}

// Launches a fresh browser + page against the running dev server, with
// console/page errors collected (callers should assert `errors.length === 0`
// at the end) and window.prompt() dialogs (used throughout for naming a new
// builder/seller identity — there's no real text-input modal for it) always
// answered with `promptAnswer`.
// #1916: same transient-dev-server-crash class as #1881 (ci.yml's own
// shard-retry comment: GitHub's shared runners stalling under concurrent
// load can push a request past workerd's own internal error threshold,
// leaving a dead connection for everything after). #1881 fixed this one
// test-script fetch() call at a time (multiplayer-presence.test.mjs's own
// fetchJson wrapper) -- but most tests never call fetch() directly the way
// that one does; they drive the real UI, whose OWN internal fetch calls
// (login, claim, settings data, etc.) are just as exposed to the same
// crash. Intercepting at the network layer here covers every API call any
// test makes, from either source, in one place, matching the issue's own
// suggestion of a shared helper rather than patching each affected file's
// fetch calls one at a time as they turn up. Only a genuine failure (a
// thrown network error, or a 5xx -- never a deliberate 4xx a test might be
// asserting on) gets the one retry; a second failure propagates as the
// real net::ERR_CONNECTION_REFUSED/500 a caller would otherwise have seen,
// so a repeatable regression still fails loudly. Scoped to /api/* only, not
// every static asset too -- routing every single request (JS bundle,
// images, etc.) through route.fetch()/route.fulfill() measurably added
// enough per-request overhead, under this suite's own CPU-constrained CI
// load, to push an unrelated UI-timing assertion elsewhere in the suite
// past its own timeout; API calls are both the actual failure mode
// reported in #1881/#1916 and a small fraction of a page's total requests.
async function installTransientFailureRetry(page) {
  await page.route(`${BASE_URL}/api/**`, async (route) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await route.fetch();
        if (response.status() < 500 || attempt > 0) {
          await route.fulfill({ response });
          return;
        }
      } catch (err) {
        if (attempt > 0) {
          await route.abort();
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  });
}

export async function launchPage({ promptAnswer = 'E2E Tester', viewport = { width: 420, height: 860 } } = {}) {
  const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // #5150: while a fresh account's card step is open the server's adult gate answers the world's background reads with a
    // 403 (the browser logs each as "Failed to load resource"). That is the gate working, not a page error; a 403 from
    // anywhere else, and every other error, still counts.
    if (/Failed to load resource: the server responded with a status of 403/.test(msg.text()) && /\/api\//.test(msg.location().url ?? '')) return;
    // Stripe's frames (the card box, the payment sheet) load their captcha provider inside the frame after several tries in a row, and
    // in CI's browser that provider's own request is sometimes blocked: "Access to XMLHttpRequest at 'https://api.hcaptcha.com/...' from
    // origin 'https://newassets.hcaptcha.com' ... blocked by CORS policy" and the browser's "Failed to load resource: net::ERR_FAILED" for it,
    // with the card still accepted (seen in verify-card-refusal-real-stripe, which filtered it itself, and in tab-real-stripe on #5887's run,
    // where every check of the test was right). It is told apart by where it comes from (a frame of hcaptcha.com or Stripe's own hosts, the same set as that test), or an hcaptcha.com address in the message, so a
    // failure of this page's own is still an error; it is said in a NOTE, which run-all shows under a PASS, and not counted.
    if (/^https:\/\/([a-z0-9-]+\.)*(hcaptcha\.com|stripe\.com|stripe\.network|stripecdn\.com)\//.test(msg.location().url ?? '') || /https:\/\/([a-z0-9-]+\.)*hcaptcha\.com/.test(msg.text())) {
      console.log(`NOTE: a frame of Stripe's (or its captcha provider's) logged an error that is not this page's, not counted: ${msg.text().slice(0, 160)}`);
      return;
    }
    errors.push(msg.text());
  });
  page.on('dialog', async (dialog) => {
    if (dialog.type() === 'prompt') await dialog.accept(promptAnswer);
    else await dialog.accept();
  });
  // #1360: the app now serves an enforcing Content-Security-Policy, so a
  // blocked resource is a real functional break, not a log line. Record every
  // securitypolicyviolation event (it fires in the page, so it also catches
  // violations the console message would clip) as a tagged page error, which
  // any test that asserts "no page errors" then fails on.
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error(`CSP-VIOLATION ${event.effectiveDirective} blocked=${event.blockedURI} source=${event.sourceFile || ''}:${event.lineNumber || 0}`);
    });
  });
  await installTransientFailureRetry(page);
  budAware(page);
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  return { browser, page, errors };
}

// #3688 (part of #3654): Build's Add product is a petal of the bud (it kept the id add-item-btn), so it
// is only drawn while the bud is open. A test that clicks it, or waits for it as the sign that Build
// is ready, goes through these two wrappers instead of knowing about the bud. Any other page a test
// makes for itself can be passed through budAware too.
const BUD_PETALS = new Set(['#add-item-btn', '#my-lands-btn']);
// #3760: a place's tools are in that place's own menu, one open at a time: the bud opens on the
// general menu, and a tap on the petal of the place you are in opens that place's stem. Which menu a
// selector lives in: Build's, or Sell's, or (anything else) the general one.
export function budMenuOf(selector) {
  if (['#add-item-btn', '#my-lands-btn'].includes(selector) || selector.startsWith('#bud-petal-build-')) return 'build';
  if (selector.startsWith('#bud-petal-sell-')) return 'sell';
  if (selector.startsWith('#bud-petal-shop-')) return 'shop'; // Chat
  return null;
}
// Open the bud and then the stem of `menu` ('build' or 'sell'): the ring petal of the place the page is in.
export async function openBudMenuOf(page, menu, click = page.click.bind(page)) {
  await settleBudFold(page);
  if (!(await page.locator('#account-menu-panel.expanded').count())) {
    if (await page.locator('.bud-leaf-close').count()) await click('.bud-leaf-close');
    await click('#account-menu-toggle');
    await page.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
  }
  if (menu) {
    if ((await page.locator(`#account-menu-panel [data-bud-menu="${menu}"]:not([data-menu-off]):not([hidden])`).count()) === 0) {
      await click(`#bud-modes .mode-nav-btn[data-mode="${menu}"]`);
      await page.waitForSelector(`#account-menu-panel [data-bud-menu="${menu}"]:not([data-menu-off])`, { state: 'attached', timeout: 5000 });
    }
  }
}
// #3691: Multi-Select, its Brush slider, Measure and Paste are lent to the Tools petal's leaf, so
// they are only drawn while it is open. Reaching one is bud -> Tools -> the control.
const TOOL_CONTROLS = new Set(['#toggle-multiselect', '#toggle-measure', '#toggle-ghosts', '#paste-btn', '#multiselect-brush-size-input']);
// #3693: Community sign, Community calendar and Backup chain sit in the item card's More, so they
// are only drawn while the card is open with More expanded.
const CARD_MORE_CONTROLS = new Set(['#toggle-community-sign', '#toggle-community-calendar', '#toggle-backup-chain']);
// #4012: for a moment after the bud closes its panel is still drawn, folding (not tappable). A test that
// judges a petal visible then would click it as it goes, so the helpers below wait for the fold to finish.
export async function settleBudFold(page) {
  await page.waitForFunction(() => !document.getElementById('account-menu-panel')?.classList.contains('bud-folding'), null, { timeout: 3000 }).catch(() => {});
}
export function budAware(page) {
  // #3702: a product's per-row settings are folded under "More settings". Whenever an action is stuck waiting
  // (a setting that is not drawn yet) and a closed More settings control is on screen, open it and let the action
  // go on; an action that can already run never triggers this. Covers every way a test reaches a setting
  // (page.click, locator clicks, fills), not only the ones that go through this wrapper.
  if (typeof page.addLocatorHandler === 'function') {
    page.addLocatorHandler(
      page.locator('.seller-more-settings-toggle[aria-expanded="false"]:visible').first(),
      async (toggle) => { await toggle.click(); },
      { noWaitAfter: true },
    ).catch(() => {});
    // #5415: the avatar and animation choices wait behind "An avatar or an animation?" for a plain product.
    page.addLocatorHandler(
      page.locator('#upload-kind-details:not([open]) > summary:visible').first(),
      async (summary) => { await summary.click(); },
      { noWaitAfter: true },
    ).catch(() => {});
    // #3652: the General tab keeps its tax and account fields in a closed disclosure.
    page.addLocatorHandler(
      page.locator('.settings-account-fold:not([open]) > summary:visible').first(),
      async (summary) => { await summary.click(); },
      { noWaitAfter: true },
    ).catch(() => {});
  }
  const click = page.click.bind(page);
  page.click = async (selector, options) => {
    // #4025: Friends and My purchases are Shop's menu, so in Build or Sell their buttons are not drawn. A test
    // whose subject is the friends or purchases panel (not the menu) opens it from there by pressing the
    // button in the page; the menu tests (bud-menus) cover where the buttons are.
    if ((selector === '#friends-btn' || selector === '#my-purchases-btn')
      && !(await page.locator(selector).isVisible())
      && (await page.evaluate(() => document.body.dataset.mode)) !== 'shop') {
      await page.evaluate((sel) => document.querySelector(sel).click(), selector);
      return;
    }
    const menuOf = typeof selector === 'string' ? budMenuOf(selector) : null;
    if (BUD_PETALS.has(selector) || menuOf || TOOL_CONTROLS.has(selector)) await settleBudFold(page);
    if ((BUD_PETALS.has(selector) || menuOf) && !(await page.locator(selector).isVisible())) {
      // #3690: an open leaf (Levels) sits over the bud and swallows the tap on it; put it away first.
      await openBudMenuOf(page, menuOf, click);
    }
    if (TOOL_CONTROLS.has(selector) && !(await page.locator(selector).isVisible())) {
      // The leaf may be open already (with the control not drawn: Paste before a Copy); a leaf
      // that is not the Tools one sits over the bud and swallows the tap on it.
      if (!(await page.locator('#bud-leaf-tools').count())) {
        await openBudMenuOf(page, 'build', click);
        await click('#bud-petal-build-tools');
        await page.waitForSelector('#bud-leaf-tools', { timeout: 5000 });
      }
    }
    if (CARD_MORE_CONTROLS.has(selector)) await ensureCardMoreOpen();
    return click(selector, options);
  };
  async function ensureCardMoreOpen() {
    if (await page.locator('#item-card-more-btn').isVisible()
      && (await page.getAttribute('#item-card-more-btn', 'aria-expanded')) !== 'true') {
      await click('#item-card-more-btn');
    }
  }
  // A test that holds the control as a locator and clicks it gets the same help.
  const locator = page.locator.bind(page);
  page.locator = (selector, options) => {
    const found = locator(selector, options);
    if (typeof selector === 'string' && CARD_MORE_CONTROLS.has(selector)) {
      const clickFound = found.click.bind(found);
      found.click = async (clickOptions) => {
        await ensureCardMoreOpen();
        return clickFound(clickOptions);
      };
    }
    return found;
  };
  const wait = page.waitForSelector.bind(page);
  page.waitForSelector = async (selector, options = {}) => {
    if (CARD_MORE_CONTROLS.has(selector) && !options.state) return wait(selector, { ...options, state: 'attached' });
    if (TOOL_CONTROLS.has(selector) && !options.state) return wait(selector, { ...options, state: 'attached' });
    if (BUD_PETALS.has(selector) && !options.state) return wait(`${selector}:not([hidden])`, { ...options, state: 'attached' });
    const handle = await wait(selector, options);
    return handle;
  };
  return page;
}

// Drives entry into Build or Sell mode, which now requires a real account
// (docs/API.md's "Authentication") rather than the old free-text dev-mode
// identity picker. Clicking the mode-nav tab opens #auth-modal only if
// nobody's logged in yet (see ensureBuilderIdentity/ensureSellerIdentity
// in src/main.js) — already being logged in (e.g. Sell right after Build
// for the same account in one test, since both now share one login; or
// re-entering after a `page.reload()`, since the session cookie persists)
// skips straight past it, matching bootstrap()'s own silent auto-
// provisioning. `isNew`/`label` only matter for that first, actually-
// unauthenticated call: `label` becomes the account's display name (and,
// slugified, its email's local part — real inboxes are never involved,
// see worker/index.js's sendEmail dev-mode fallback), and `isNew: false`
// is for re-entry cases where nothing needs signing up again.
export async function chooseIdentity(page, { mode, label, isNew = true, openProducts = true }) {
  await signInForMode(page, { mode, label, isNew });
  if (mode === 'sell' && openProducts) await showMyProductsAfterEntry(page);
}

async function signInForMode(page, { mode, label, isNew }) {
  // N44: Shop mode now gates its own entry the same way Build/Sell already
  // did, and a fresh page load already lands on Shop by default — so the
  // auth modal it opens can already be showing before this function ever
  // clicks anything. Skip the click entirely in that case: clicking the
  // mode-nav button for the mode already active is a no-op on its own
  // (see its click handler's own `if (target === currentMode) return`) —
  // skipping it is just avoiding a pointless click, not working around an
  // unclickable button; #1596 raised #mode-nav above every modal's own
  // z-index, the same tier #auth-modal sits at, so this click would now
  // actually land either way.
  const authModalAlreadyShown = (await page.locator('#auth-modal.visible').count()) > 0;
  if (!authModalAlreadyShown) {
    await goToMode(page, mode, { openProducts: false });
    // #540 gave Sell the same real currentMode/reload treatment Build and
    // Shop already had (src/main.js's #mode-nav click handler no longer
    // special-cases it) — all three now always reload the page first;
    // bootstrap() only decides whether a login prompt is needed once that
    // reload has actually landed, so checking for the modal before it
    // finishes would race an in-flight navigation.
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  }
  const authModalShown = authModalAlreadyShown
    || (await page.waitForSelector('#auth-modal.visible', { timeout: 8000 }).then(() => true).catch(() => false));
  if (!authModalShown) return; // already logged in — entry proceeds on its own

  if (!isNew) {
    throw new Error(`chooseIdentity: isNew:false but no session is active — expected to already be logged in as "${label}"`);
  }
  const email = emailForLabel(label);
  await page.click('.auth-tab-btn[data-auth-view="signup"]');
  await page.fill('#auth-signup-username', label);
  await page.fill('#auth-signup-email', email);
  await page.fill('#auth-signup-password', 'e2e-test-password-123');
  await page.check('#auth-signup-age-attest');
  // #2400: this used to be a single flat page.waitForSelector margin on
  // '#auth-modal:not(.visible)' right after the click below, mechanically
  // bumped six times as fleet-wide CI concurrency grew (#1388 -> #1896 ->
  // #2048 -> #2087 -> #2360, each escalation outpaced within 1-2 days, the
  // last one within under 3 hours -- see that history preserved on #2360's
  // own closing comment). The actual variable cost was almost entirely one
  // network round trip, POST /api/auth/signup (src/api.js's signUp): its
  // handler (worker/index.js's handleSignup) does ~5 D1 round trips plus a
  // CPU-bound PBKDF2 hash, confirmed via #2400's own investigation to be
  // the dominant, CI-load-sensitive cost -- everything after that resolves
  // (set currentAuthUser, notifyAuthResult, closeAuthModal) is synchronous/
  // in-memory and shouldn't scale with CI load the way the network request
  // does. Splitting the wait into those two stages means only the real
  // network wait needs a large margin (the one actually exposed to runner
  // contention), set once, generously, rather than needing the same
  // repeated-escalation treatment every time contention grows a bit
  // further -- fleet-wide contention would have to grow by multiples of
  // anything observed so far (the largest single jump, #2360's, was still
  // well under a minute) to threaten this one. The modal-close wait right
  // after stays tight, so a genuine new bug (the modal failing to close at
  // all) still fails fast instead of hiding behind the same oversized
  // margin the network wait needs.
  const [signupResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url() === `${BASE_URL}/api/auth/signup`,
      { timeout: 300000 },
    ),
    page.click('#auth-signup-form button[type="submit"]'),
  ]);
  if (!signupResponse.ok()) {
    throw new Error(`chooseIdentity: POST /api/auth/signup failed with HTTP ${signupResponse.status()}`);
  }
  // The signup handler only auto-closes the modal once there's no dev-mode
  // verify-link status to show (see its own comment) — the test env never
  // configures RESEND_API_KEY, so that status always appears here. Either
  // way, ensureBuilderIdentity/ensureSellerIdentity's own requireLogin
  // closes the modal itself once login succeeds, so waiting for it to
  // disappear is the reliable signal regardless of which path fired.
  // state: 'attached' (not the default 'visible') — the modal element
  // itself is always attached to the DOM and this selector specifically
  // matches it once it's HIDDEN (no .visible class, so display:none),
  // which Playwright's default "wait for visible" can never satisfy. The
  // response above already absorbed the real network+hash cost, so this
  // only needs to cover the synchronous continuation after it.
  await page.waitForSelector('#auth-modal:not(.visible)', { state: 'attached', timeout: 10000 });
  await clearVerifyModalIfShown(page);

  // N44: an already-showing modal (the branch above that skipped the
  // mode-nav click) is Shop's own gate, not necessarily the requested
  // mode's — Shop is the default landing mode, so it's what a fresh page
  // load always shows first, regardless of which mode this call actually
  // wants. Login/verification just cleared it, but that only satisfies
  // Shop's own entry; still sitting in Shop mode, so actually switch into
  // the requested mode now (a no-op reload for mode: 'shop' itself, since
  // enterShopMode already picked back up and finished loading on its own).
  // Once authenticated and verified, ensureBuilderIdentity/
  // ensureSellerIdentity resolve silently with no further prompt.
  if (authModalAlreadyShown && mode !== 'shop') {
    await goToMode(page, mode, { openProducts: false });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  }
}

// #556 (docs/SPEC.md §6): age attestation + credit-card verification,
// required to build/sell — clears #verify-modal if it's currently showing,
// a no-op otherwise. Needed after ANY route into Build/Sell for an account
// that hasn't cleared this gate yet, not just chooseIdentity's own signup
// flow above — see auth.test.mjs's own Sell-mode visits, which log in/sign
// up through the auth modal directly rather than through chooseIdentity.
// A fresh signup always attests age via its own checkbox first, so this
// usually opens straight into the card step — simulated (Stripe is never
// configured in this e2e environment, see handleCardSetupIntent's own
// comment in worker/index.js), never a real Stripe Elements card form. The
// age-step branch below only matters for a session that reached this
// modal without ever attesting.
export async function clearVerifyModalIfShown(page) {
  // #1896: called immediately after chooseIdentity's own just-bumped
  // 30000ms wait, under the same signup round-trip and the same CI-wide
  // contention -- bumped these two alongside it rather than leaving them on
  // the older, tighter margins.
  const verifyModalShown = await page.waitForSelector('#verify-modal.visible', { timeout: 15000 }).then(() => true).catch(() => false);
  if (!verifyModalShown) return;

  // #2544: the real cost here was never the click() action itself -- it's
  // the button's own click handler (src/main.js's verifyContinueBtn
  // listener) awaiting a network round trip (POST /auth/age-attest, then
  // conditionally /auth/card-setup-intent) before re-enabling itself.
  // Playwright's click() auto-waits for the target to become actionable,
  // which includes "enabled", so a flat click() timeout (#2153/#2416) was
  // quietly absorbing that same network cost disguised as "waiting to be
  // clickable" -- every escalation was really just re-widening a margin
  // around the wrong operation, same #1388/#1896/#2048/#2360-class shape as
  // chooseIdentity's own signup wait before #2400's fix. Polling the real
  // end state directly (the button actually re-enabled, or the modal having
  // closed outright for an already-trusted user) needs setting generously
  // only once, and keeps the click() calls themselves on a short, tight
  // timeout -- a genuine new bug (the button never re-enabling at all)
  // still fails in 15s instead of hiding behind the same oversized margin
  // the network wait needs.
  const verifyButtonReady = () => page.waitForFunction(
    () => {
      const modalEl = document.getElementById('verify-modal');
      if (!modalEl.classList.contains('visible')) return true;
      return !document.getElementById('verify-continue-btn').disabled;
    },
    { timeout: 120000 },
  );

  if (await page.locator('#verify-age-step').isVisible()) {
    await page.check('#verify-age-attest');
    await page.click('#verify-continue-btn', { timeout: 15000 });
    await verifyButtonReady();
  }
  if (await page.locator('#verify-modal.visible').count() > 0) {
    // Reached directly (age step never shown -- user.ageAttested was
    // already true) means enterVerifyCardStep() started as part of opening
    // the modal, before this helper ever ran; its own card-setup-intent
    // request is what the button is waiting on here. Reached after the
    // block above, the button is already ready and this resolves at once.
    await verifyButtonReady();
    await page.click('#verify-continue-btn', { timeout: 15000 });
  }
  await page.waitForSelector('#verify-modal:not(.visible)', { state: 'attached', timeout: 15000 });
}

// Claims whatever landlet the claim-modal's overhead map offers first —
// grows the world as an admin if nothing's claimable yet (see
// growWorldAsAdmin's own comment on why this can no longer be a player-
// facing button click), tries a handful of candidate points until one
// reads "Available," and confirms.
export async function claimLandlet(page) {
  // #2582: '#claim-modal.visible' appearing is gated behind
  // resolveLandletId's own fetchLandlets() round trip (src/main.js) --
  // that request starts before this helper ever runs and isn't anything a
  // click here triggers, same already-in-flight-or-already-resolved shape
  // #2544 hit for the verify modal. Playwright's selector wait already
  // polls for the real end state here (no click()-actionability trap like
  // #2544's). #2654: 60000ms stopped being enough under further CI-load
  // growth -- widened again to 120000ms, same mitigation shape as
  // #2570/#2589/#2643's own margin bumps elsewhere in this file/suite.
  await page.waitForSelector('#claim-modal.visible', { timeout: 120000 });
  // loadLandletMap's own real cost (fetchWorld + two fetchAllLandlets calls,
  // then building the flyover scene -- src/claim/flow.js) was hidden behind
  // a flat 2000ms sleep here. #claim-status starts as the synchronous
  // 'Loading the world…' placeholder loadLandletMap itself sets before any
  // of that work begins, and only changes once it actually finishes -- poll
  // for that transition directly instead of guessing how long it takes.
  const claimMapLoaded = () => page.waitForFunction(
    () => document.getElementById('claim-status').textContent !== 'Loading the world…',
    { timeout: 60000 },
  );
  await claimMapLoaded();
  const status = await page.textContent('#claim-status');
  if (status?.includes('check back again shortly')) {
    await growWorldAsAdmin();
    await page.click('#claim-refresh-btn');
    await claimMapLoaded();
  }
  const canvasBox = await page.locator('#claim-map-canvas').boundingBox();
  const candidatePoints = [[0.5, 0.5], [0.4, 0.4], [0.4, 0.3], [0.5, 0.3], [0.2, 0.4], [0.1, 0.4]];
  for (const [fx, fy] of candidatePoints) {
    await page.mouse.click(canvasBox.x + canvasBox.width * fx, canvasBox.y + canvasBox.height * fy);
    await page.waitForTimeout(250);
    const selection = await page.textContent('#claim-selection-name');
    if (selection && selection.includes('Available')) break;
  }
  // #2582: unlike the modal-open wait above, this click is what fires the
  // real request (claimConfirmBtn's own onclick -> claimSelectedLandlet ->
  // POST /landlets/:id/claim), so pairing page.waitForResponse with the
  // click itself is safe here -- same #2400/chooseIdentity pattern, no race
  // on an already-in-flight request.
  const [claimResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && /\/api\/landlets\/[^/]+\/claim$/.test(new URL(response.url()).pathname),
      { timeout: 60000 },
    ),
    page.click('#claim-confirm-btn'),
  ]);
  if (!claimResponse.ok()) {
    throw new Error(`claimLandlet: POST .../claim failed with HTTP ${claimResponse.status()}`);
  }
  // #1368: #account-menu-toggle is unconditionally present/visible in
  // #topbar-left from the moment the page loads -- #claim-modal only dims
  // it visually with a higher z-index overlay, which Playwright's default
  // "visible" check doesn't account for. Waiting for it here never actually
  // verified the claim succeeded. #claim-modal:not(.visible) (same pattern
  // as #auth-modal/#verify-modal above) is the real "did the modal close"
  // signal -- short margin is enough now that the response above already
  // absorbed the real network cost, leaving only the synchronous
  // disposeClaimFlyover()/class-removal that follows it.
  await page.waitForSelector('#claim-modal:not(.visible)', { state: 'attached', timeout: 10000 });
}

// #5021 leaf c: the account is the first row of Settings, so reaching it is the open menu's Settings petal first, then the row.
// Opens the menu if it is shut; a Settings sheet that is open is used as it is.
export async function clickAccountEntry(page, options = {}) {
  if ((await page.locator('#settings-modal.visible').count()) === 0) {
    await openAccountMenu(page);
    await page.click('#settings-btn', options);
    await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
  }
  await page.click('#account-auth-btn', options);
}

// Identity/Notices/Friends/Settings live inside the collapsed account menu
// (#account-menu-toggle/#account-menu-panel in index.html) rather than as
// independent always-visible pills — open it before clicking any of the
// four rows inside. The panel auto-collapses again once a row is clicked
// (see main.js), so callers don't need to close it themselves.
// #3649: in Shop the Build and Sell buttons are petals of the bud (hidden until it is open);
// in Build and Sell they are still the top row. Click the mode's button wherever it is.
async function clickModeButton(page, mode) {
  // Clicking the mode you are already in was always a no-op; in Shop its button is not drawn.
  if (await page.evaluate(() => document.body.dataset.mode) === mode) return false;
  const nav = page.locator(`.mode-nav-btn[data-mode="${mode}"]`);
  // #3752: the petals are still drawn for the short fold after the bud closes (Escape, a leaf opening);
  // judging them visible then and clicking would land as they vanish. Let the fold finish first. #4012:
  // the fold has stages now (leaves, then the stem, with the petals held out: "staged", then "folding").
  await page.waitForFunction(() => !['folding', 'staged'].includes(document.body.dataset.budRing), null, { timeout: 5000 }).catch(() => {});
  if (!(await nav.isVisible())) await openAccountMenu(page);
  await nav.click();
  return true;
}

// #3700 (Sell in the bud, 2/6): Sell opens on the showroom and My products is one tap of the bud
// away, where it used to open over the showroom by itself. Most tests entering Sell want the list
// (they drive the products in it), so entering Sell here opens it through the petal, once, in the
// one place; a test that is about the showroom itself passes { openProducts: false }.
export async function showMyProductsAfterEntry(page) {
  await page.waitForFunction(() => document.body.dataset.mode === 'sell', null, { timeout: 30000 });
  await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });
  await openMyProducts(page);
  await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
}

export async function goToMode(page, mode, { openProducts = true } = {}) {
  const clicked = await clickModeButton(page, mode);
  if (clicked && mode === 'sell' && openProducts) {
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    // Not signed in yet (or not verified): the auth or verify modal is what Sell shows first, and
    // the petal is behind it. The caller signs in and the list is not part of that path.
    const gated = await page.waitForSelector('#auth-modal.visible, #verify-modal.visible', { timeout: 4000 }).then(() => true).catch(() => false);
    if (!gated) await showMyProductsAfterEntry(page);
  }
}

// #3699 (Sell in the bud): My products is a petal of the bud in Sell; the bottom-right Products
// button it replaces is gone. Opens the bud and taps the petal.
export async function openMyProducts(page) {
  await openAccountMenu(page);
  await page.click('#bud-petal-sell-my-products');
}

// #3703 (Sell in the bud, 5/6): every way of adding a product starts at the bud's Add a product
// petal, which opens one leaf asking which way. `way` is 'upload' (the steps for a model file the
// seller already has), 'video' (the steps open on making a model from a video, #4078: the first way
// offered) or 'sell-this-too' (the catalog grid). Replaces clicking #upload-model-btn / #sell-this-too-btn.
// #4076: the e2e Worker has no video-to-model provider key, so the profile says video is off and the
// Add a product steps open on the file way. A test of the video way makes the profile say it is on.
export async function videoGenerationOn(page) {
  await page.route('**/api/builders/me', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.builder) body.builder.videoGenerationAvailable = true;
    await route.fulfill({ response, json: body });
  });
}

export async function openAddProductLeaf(page, way = 'upload') {
  const expanded = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!expanded) await openAccountMenu(page);
  await page.click('#bud-petal-sell-add-product');
  await page.waitForSelector('#upload-step-choose:not([hidden])', { timeout: 5000 });
  if (way === 'sell-this-too') {
    await page.click('#add-product-sell-too-btn');
    await page.waitForSelector('#sell-this-too-modal.visible', { timeout: 5000 });
  } else {
    await page.click('#add-product-upload-btn');
    await page.waitForSelector('#upload-step-file:not([hidden])', { timeout: 5000 });
    if (way === 'upload') {
      // The steps open on the video way (or on the file way when video-to-model is off, #4076); most
      // callers want the file picker, one tap away.
      await page.waitForFunction(() => {
        const shown = (id) => { const el = document.getElementById(id); return !!el && el.getClientRects().length > 0; };
        return shown('upload-file-field-row') || shown('upload-mode-file-btn');
      }, null, { timeout: 15000 });
      if (!(await page.isVisible('#upload-file-field-row'))) await page.click('#upload-mode-file-btn');
      await page.waitForSelector('#upload-file-field-row:not([hidden])', { timeout: 5000 });
    }
  }
}

// #3704 (Sell in the bud, 6/6, slice 1): the payout account, balance and Cash out are the bud's
// Payouts leaf, not the bottom of Settings > Sell. Replaces
// `#settings-btn` then `.settings-tab-btn[data-section="sell"]` for anything about payouts.
export async function openPayoutsLeaf(page) {
  const expanded = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!expanded) await openAccountMenu(page);
  await page.click('#bud-petal-sell-payouts');
  await page.waitForSelector('#bud-leaf-payouts', { timeout: 5000 });
}

// #4042: the payout form is behind one button in every state (the leaf opens on what is owed). A test that
// is about the form opens the leaf and then presses that button.
export async function openPayoutsForm(page) {
  await openPayoutsLeaf(page);
  await page.waitForSelector('#bud-leaf-payouts .payout-open, #bud-leaf-payouts .payout-form:not([hidden])', { timeout: 30000 });
  const open = page.locator('#bud-leaf-payouts .payout-open');
  if (await open.isVisible()) await open.click();
  await page.waitForSelector('#bud-leaf-payouts .payout-form', { state: 'visible', timeout: 5000 });
}

// #3704 (6/6, slice 2): the shop name, Rename and Reset Profile are the bud's Storefront leaf, not
// the Sell tab of Settings (which is gone).
export async function openStorefrontLeaf(page) {
  const expanded = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!expanded) await openAccountMenu(page);
  await page.click('#bud-petal-sell-storefront');
  await page.waitForSelector('#bud-leaf-storefront', { timeout: 5000 });
}

export async function openAccountMenu(page) {
  // #3650: a toggle click can be lost while the page is still re-laying out after a mode change
  // (saved-layout-preview failed twice on CI at this wait, never locally), and a panel that is
  // already open must not be toggled shut. So: skip if open, and re-click once if the first
  // click did not open it.
  const isOpen = () => page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded') === true);
  await settleBudFold(page);
  if (await isOpen()) return;
  await page.click('#account-menu-toggle');
  if (!(await page.waitForSelector('#account-menu-panel.expanded', { timeout: 3000 }).then(() => true, () => false))) {
    if (!(await isOpen())) await page.click('#account-menu-toggle');
    await page.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
  }
}

// #3762: "Ask an assistant" is under the "?" petal of the bud (it left Settings): open the bud, the
// "?" leaf, then the way to an assistant. Works in every mode; the window it opens is the same one.
export async function openAssistantFromHelp(page) {
  await openAccountMenu(page);
  // The petal is registered once per mode and only the current mode's is drawn.
  await page.locator('#bud-petal-row-help:visible').first().click();
  await page.waitForSelector('#help-ask-assistant-btn', { state: 'visible', timeout: 5000 });
  await page.click('#help-ask-assistant-btn');
}

// #3690: in Build the level controls are the Levels petal's leaf, not a "Ground" pill. Open
// the bud, tap Levels, and wait for the leaf. Unlike a petal's own click, the leaf does not
// close on an inner button click (see src/build/budPetals.js), so callers only need this once
// per page load, not before every click.
export async function openLevelMenu(page) {
  if (await page.locator('#bud-leaf-levels').count()) return;
  await budClick(page, '#bud-petal-build-levels');
  await page.waitForSelector('#bud-leaf-levels #level-menu-panel', { timeout: 5000 });
}

// #3690: Build's tools are in the bud, so they are only there while it is open. (#4411: Undo and Redo are the
// exception: they stand in a row of their own, always drawn.) Opens the bud when it is closed, then clicks the control.
export async function budClick(page, selector) {
  // #4411: Undo and Redo stand in a small row of their own now, not in the bud.
  if (selector === '#undo-btn' || selector === '#redo-btn') { await page.click(selector); return; }
  await settleBudFold(page);
  const open = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!open) await openAccountMenu(page);
  // #3760: a place's tool is in that place's own menu, so on a page the budAware wrapper was not put on
  // (a second page a test opens for itself) this opens the place's menu first.
  const menu = budMenuOf(selector);
  if (menu && !(await page.locator(selector).isVisible())) await openBudMenuOf(page, menu);
  await page.click(selector);
}

// #4201: "Removed products" lives in the Tools leaf now, so to see it (or tap it) the Tools petal is opened first.
// Returns whether the button is drawn; leaves the leaf open so the caller can tap it.
export async function removedItemsButtonShown(page) {
  await budClick(page, '#bud-petal-build-tools');
  await page.waitForTimeout(500);
  return page.locator('#pending-restoration-btn').isVisible();
}

// Whether `selector` is drawn right now, with the bud opened first when it is closed.
export async function budShows(page, selector) {
  const open = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!open) await openAccountMenu(page);
  return page.locator(selector).isVisible();
}

// Clicks down a vertical strip of screen points around (x, yStart..yEnd)
// until the item card's title includes `expectedText`, returning whatever
// text was showing when it stopped (a match, or the last attempt's text if
// none matched). A placed item's own clickable footprint can be
// meaningfully smaller once it's no longer wearing the selection
// gizmo/highlight that made a wider area hit it right after placing it —
// most visibly right after a reload, when nothing starts selected — so
// retrying the exact same point that worked once can miss forever; a small
// scan is more robust than a single fixed pixel.
export async function clickUntilSelected(page, { x, yStart, yEnd, yStep = 10, expectedText, waitAfterClick = 400 }) {
  let info = '';
  for (let y = yStart; y <= yEnd; y += yStep) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(waitAfterClick);
    info = (await page.textContent('#item-card-name')) || '';
    if (info.includes(expectedText)) return info;
  }
  return info;
}

// Polls `selector`'s textContent until it includes `expectedSubstring` or
// `timeout` elapses, returning whatever text was showing when it stopped —
// same "poll instead of guess a fixed delay" shape as clickUntilSelected
// above. Several UI updates this suite checks (account-button label after
// login/logout, the account panel's trust-tier line) are the client side of
// an async network round trip rather than a synchronous DOM write, so a
// single fixed waitForTimeout before reading them is a real flake source
// under variable load (e.g. several matrix runners hitting one CI host at
// once) even though the underlying app logic is correct — this trades that
// fixed guess for "wait until it's actually true, up to a generous cap."
export async function waitForText(page, selector, expectedSubstring, { timeout = 5000, interval = 100 } = {}) {
  const start = Date.now();
  let text = '';
  while (Date.now() - start < timeout) {
    text = (await page.textContent(selector)) || '';
    if (text.includes(expectedSubstring)) return text;
    await page.waitForTimeout(interval);
  }
  return text;
}

// #2761: Save bundle and the bundle-tile rename (✎) button used to be the
// app's last native prompt()/confirm() holdouts — both now open the real
// #bundle-name-modal (src/ui/bundleNameModal.js) instead, so driving them
// from a test means filling that modal's own fields directly rather than
// going through launchPage's dialog handler or monkey-patching
// window.prompt the way every bundle test used to.
// #3359: "+ Add friend" asks for the friend's name in the shared in-app name
// modal (it used to be a native prompt() the dialog handler answered). Expects
// the Friends modal to be open already.
export async function addFriendByName(page, name) {
  await page.click('#friends-add-btn');
  await fillBundleNameModal(page, name);
}

export async function fillBundleNameModal(page, name) {
  await page.waitForSelector('#bundle-name-modal.visible', { timeout: 10000 });
  await page.fill('#bundle-name-input', name);
  await page.click('#bundle-name-save-btn');
}

// Covers the common case — click Save bundle, then fill the modal it
// opens. A rename (opened from a specific bundle tile's own ✎ button
// instead) has too many different ways callers locate that tile to cover
// here too; those call fillBundleNameModal directly after their own click.
export async function saveBundleAs(page, name, { shared = false } = {}) {
  await page.click('#save-bundle-item');
  await page.waitForSelector('#bundle-name-modal.visible', { timeout: 10000 });
  await page.check(shared ? '#bundle-name-share-public' : '#bundle-name-share-private');
  await page.fill('#bundle-name-input', name);
  await page.click('#bundle-name-save-btn');
}

// Standard end-of-test report + exit, matched by run-all.mjs (which reads
// the child process's exit code) and by running a single file directly with
// `node e2e/whatever.test.mjs`.
// #5676: a person alone asks who is near inside the report of where they stand (POST /api/presence with "nearby": true) and
// sends no GET of their own, so a test that rewrites the answer to "who is near" has to catch both. True for the GET poll and
// for a report that asks; false for a plain report and for /api/presence/me.
export function asksWhoIsNear(request) {
  if (new URL(request.url()).pathname !== '/api/presence') return false;
  if (request.method() === 'GET') return true;
  if (request.method() !== 'POST') return false;
  try { return JSON.parse(request.postData() || '{}').nearby === true; } catch { return false; }
}

export async function finish(browser, { pass, label, errors = [] }) {
  console.log('page errors:', errors.length ? errors : 'none');
  // #1360: a blocked resource under the enforcing CSP fails the test even if
  // the test's own assertions never looked at page errors.
  const cspViolations = errors.filter((message) => typeof message === 'string' && message.startsWith('CSP-VIOLATION'));
  if (cspViolations.length) {
    console.log('CSP violations (fail the test):', cspViolations);
    pass = false;
  }
  console.log(pass ? `PASS: ${label}` : `FAIL: ${label}`);
  // #6077: a walk that answers a route itself (57 of them pass the real answer on with route.fetch(), most for a poll that never
  // stops) can have one in hand when the browser closes. Its call then fails with "Request context disposed", nobody is
  // waiting on it, and the handler for stray rejections above ends the walk with a failure after it has printed PASS
  // (shop-other-avatar-animation on main, run 52976126868). Every route is let go first, and what was in hand is dropped quietly.
  // Four walks open no browser and hand this a stand-in that only has close() (assistant-environment-setup and three more),
  // so nothing here may assume more of `browser` than that.
  for (const context of (typeof browser?.contexts === 'function' ? browser.contexts() : [])) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await context.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
  }
  await browser.close();
  process.exit(pass ? 0 : 1);
}

// #3278: destructive actions confirm in the shared in-app modal
// (src/ui/confirmModal.js), not a native confirm(). Waits for it, optionally
// returns its message text, and presses its confirm button.
export async function acceptConfirmModal(page, { timeout = 10000 } = {}) {
  await page.waitForSelector('#confirm-modal.visible', { timeout });
  const message = await page.textContent('#confirm-modal-message');
  await page.click('#confirm-modal-confirm-btn');
  return message;
}

// #3359: the Build sync-failure and suspended-seller messages are an in-app
// notice modal (src/ui/noticeModal.js), not window.alert(). This records each
// notice's text into window.__alerts and closes it as it appears (as the
// earlier window.alert stub did, so later clicks are not blocked by the
// overlay), so a test reads what the builder was told the same way as before.
export async function captureNotices(page) {
  await page.evaluate(() => {
    window.__alerts = [];
    const modal = document.getElementById('notice-modal');
    new MutationObserver(() => {
      if (!modal.classList.contains('visible')) return;
      window.__alerts.push(String(document.getElementById('notice-modal-message').textContent));
      document.getElementById('notice-modal-ok-btn').click();
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  });
}

// #3650: the on-screen sticks the e2e suite used to find by id are gone; moving is
// a drag on the world. These boxes are where a stick used to sit, in the lower
// left (walk) and lower right (look) of the page, so a test that held a mouse
// drag there to give navigation input still does (the canvas is under both; an
// automated browser's mouse counts as a finger, see bindWorldGestures).
export async function shopStickBox(page) {
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  return { x: 20, y: height - 24 - 108, width: 108, height: 108, pageWidth: width };
}
export async function shopLookStickBox(page) {
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  return { x: width - 20 - 108, y: height - 24 - 108, width: 108, height: 108 };
}

// #4105: flight is level; height changes by a thumb along the right edge, and on a keyboard by Page Up
// (rise) and Page Down (sink). Hold the height key and forward (W) together for moveMs, so the avatar
// climbs or dives along its path. An automated browser has a keyboard, so this is the keyboard way of
// the same gesture. The view is left where it was.
export async function flyWithHeight(page, direction, { moveMs = 3000 } = {}) {
  const heightKey = direction === 'up' ? 'PageUp' : 'PageDown';
  await page.keyboard.down(heightKey);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(moveMs);
  await page.keyboard.up('KeyW');
  await page.keyboard.up(heightKey);
}

// #3889: the orb messages (and the other things said out of turn) are a word beside the flower's
// head. A word that is a door shows in #bud-note; a plain word (a success that fades) shows in the
// head's own .bud-word. Both return '' when nothing is shown.
export async function budNoteText(page) {
  return page.evaluate(() => {
    const note = document.getElementById('bud-note');
    return note && !note.hidden && document.body.hasAttribute('data-bud-note') ? note.textContent.trim() : '';
  });
}
export async function budWordText(page) {
  return page.evaluate(() => {
    if (!document.body.hasAttribute('data-bud-word')) return '';
    return document.querySelector('#account-menu-toggle .bud-word')?.textContent.trim() ?? '';
  });
}
// Opens the leaf behind the word beside the head and returns its sentence.
export async function readSaying(page, key) {
  await page.click('#bud-note');
  await page.waitForSelector(`#bud-leaf-saying-${key}`, { timeout: 5000 });
  return page.locator(`#bud-leaf-saying-${key} .bud-leaf-body`).innerText();
}
export async function closeSaying(page, key) {
  await page.click(`#bud-leaf-saying-${key} .bud-leaf-close`);
}

// #4019: the Build tab keeps the username, lándlet cap, low stock and sold-out markers in one closed
// "Profile, lándlet cap and stock" row, and the earlier versions in a closed "Earlier versions" row.
// Open them before looking at (not just clicking) something inside; the row is drawn as soon as the tab is.
export async function openBuildMoreFold(page) {
  await page.waitForSelector('.settings-more-fold', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => document.querySelector('.settings-more-fold')?.setAttribute('open', ''));
}
export async function openEarlierVersions(page) {
  await page.waitForSelector('.settings-earlier-versions:not([hidden])', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => document.querySelectorAll('.settings-earlier-versions').forEach((el) => el.setAttribute('open', '')));
}

// #4117: a test reaches into the local D1 with `wrangler d1 execute --local`, a second process opening
// the same SQLite file the running `wrangler dev` has open. When the server writes during that
// process's snapshot it fails with SQLITE_BUSY ("database is locked"), which once ended
// assistant-shift-scripts on both in-job attempts. Every e2e that shells out to the local database goes
// through here: a busy database is tried again after a short, growing pause (about 6 s in all), and any
// other failure throws as before. `json: true` parses the `--json` output.
const LOCAL_D1_REPO_ROOT = new URL('..', import.meta.url).pathname;
const D1_BUSY = /SQLITE_BUSY|database is locked/i;
export function localD1(sql, { json = false, attempts = 8 } = {}) {
  const args = ['wrangler', 'd1', 'execute', 'higglehaven-db', '--local', ...(json ? ['--json'] : []), '--command', sql];
  for (let attempt = 1; ; attempt += 1) {
    try {
      const out = execFileSync('npx', args, { cwd: LOCAL_D1_REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
      return json ? JSON.parse(out) : out;
    } catch (error) {
      const text = `${error.stderr || ''}${error.stdout || ''}${error.message || ''}`;
      if (attempt >= attempts || !D1_BUSY.test(text)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * attempt);
    }
  }
}

// #4281 (from #4274): start a fresh idle episode with the avatar standing at (x, y) and wait until it has picked a
// target of `kind` ('lean' or 'sit'). The episode looks for its target once, when the idle delay is crossed, at
// wherever the avatar then stands, and keeps that answer. A joystick deflection keeps carrying the avatar for a
// moment after release (more frames of walking the slower the machine), so a teleport made while it still moves
// lets it drift out of reach and the episode starts empty. So: `deflect` (the test's own real-input helper), wait
// until the avatar stands still, put it back, and wait for the target; if the episode began empty anyway, start
// another. Returns true when the target was picked.
export async function startIdleEpisodeAt(page, { deflect, x, y, kind, tries = 6, waitMs = 15000 }) {
  // #4802: three first-attempt failures in one day ended with only "never picked a target in 6 tries", which does not say whether
  // the wall was never findable from here or was found and the episode still chose nothing. Each try now keeps what it saw, and
  // the final error carries them all.
  const seen = [];
  for (let attempt = 0; attempt < tries; attempt += 1) {
    await deflect(page);
    let last = await page.evaluate(() => window.__testShopAvatarPosition());
    for (let i = 0; i < 40; i += 1) {
      await page.waitForTimeout(300);
      const now = await page.evaluate(() => window.__testShopAvatarPosition());
      const still = Math.hypot(now.x - last.x, now.y - last.y) < 0.005;
      last = now;
      if (still) break;
    }
    // The view is turned to face away from the world's centre before the avatar is put down. At the world's edge the avatar and
    // the camera stay inside as one pair (#3385), so with the camera on the outer side the avatar is slid inward at once: put at
    // (10, 8) in the walks' small world (12.8 m out, the limit 13.7 m) with the view facing 90 to 180 degrees, it stood at
    // (9.21, 7.39), out of the wall's 3 m reach, and every try ended there (CI on #5862 and #5975, both in-job attempts; measured
    // facing each way for #5975). Which way the view faces when a walk gets here is left over from the arrival, so it was chance.
    // Facing outward puts the camera on the inner side, where the pair is not moved. View direction is (-sin yaw, cos yaw).
    await page.evaluate(([px, py]) => {
      window.__testSetShopYaw?.(Math.atan2(-px, py));
      window.__testTeleportShopAvatar(px, py, 0);
      window.__testForceShopProximityCheck();
    }, [x, y]);
    // Where the avatar stands the moment after the teleport, to be compared with where it stands when the try ends: on CI both in-job
    // attempts of shop-idle-lean-pose ended every try about a metre from the point, at the same spot, and nothing said whether it was
    // moved after the teleport or never arrived (#5862's run, 2026-12-27).
    const afterTeleport = await page.evaluate(() => (({ x: ax, y: ay }) => ({ x: Math.round(ax * 100) / 100, y: Math.round(ay * 100) / 100 }))(window.__testShopAvatarPosition()));
    // #4802 (again): the idle delay is counted in frames, each at most 0.1 s of simulated time, so a runner drawing a few
    // frames a second needs more than the real wait below to cross it (the lean-randomization test failed all six tries on
    // CI after its wall was findable). Wait until the target can be found where the avatar now stands (the landlet's items
    // arrive over several frames), then run the idle clock forward in test time (#3016), in steps of 0.1 s that stop the
    // moment the episode has its target, so a test reading the settle clock right after selection finds it unspent.
    const found = await page.waitForFunction(([k, px, py]) => window.__testFindShopIdleInteractionTarget(px, py)?.kind === k, [kind, x, y], { timeout: waitMs })
      .then(() => true, () => false);
    if (found) {
      await page.evaluate((k) => {
        for (let i = 0; i < 80 && window.__testShopIdleInteractionTarget()?.kind !== k; i += 1) window.__testAdvanceShopIdle(0.1);
      }, kind);
    }
    const picked = found && await page.waitForFunction((k) => window.__testShopIdleInteractionTarget()?.kind === k, kind, { timeout: waitMs })
      .then(() => true, () => false);
    if (picked) return true;
    seen.push(await page.evaluate(([k, px, py]) => ({
      avatar: (({ x: ax, y: ay }) => ({ x: Math.round(ax * 100) / 100, y: Math.round(ay * 100) / 100 }))(window.__testShopAvatarPosition()),
      findableNow: window.__testFindShopIdleInteractionTarget(px, py)?.kind ?? null,
      episodeTarget: window.__testShopIdleInteractionTarget()?.kind ?? null,
      wanted: k,
    }), [kind, x, y]).then((state) => ({ try: attempt + 1, foundWithinWait: found, picked, afterTeleport, ...state }), (error) => ({ try: attempt + 1, foundWithinWait: found, picked, unreadable: String(error.message).slice(0, 80) })));
  }
  throw new Error(`#4281: the idle episode never picked a ${kind} target at (${x}, ${y}) in ${tries} tries. What each try saw: ${JSON.stringify(seen)}`);
}

// A press that happens exactly once. A card follows its product on screen, so its button can be moving: a walk tries a real
// click first and, if the button would not hold still for it, dispatches the button's own click. The real click can still land
// just as its wait runs out, and the dispatched one was then a second press: on main (run 52829138684) that put two benches in
// a cart and the walk read a payment of twice the price. So the page itself is asked whether the click arrived (a capturing
// listener set before the try), and the second way is used only when it did not.
export async function pressOnce(page, selector, { timeout = 4000 } = {}) {
  const target = page.locator(selector).first();
  const mark = `__walkPress${Date.now()}${Math.floor(Math.random() * 1e9)}`;
  await target.evaluate((el, key) => {
    el.addEventListener('click', () => { window[key] = true; }, { capture: true, once: true });
  }, mark);
  try {
    await target.click({ timeout });
  } catch {
    await page.waitForTimeout(300); // a click sent as the wait ran out has arrived by now
    if (await page.evaluate((key) => window[key] === true, mark).catch(() => false)) return;
    await target.dispatchEvent('click');
  }
}

// #5784: the card has one way to buy, Add to cart; paying is then the cart's own Pay button. Walks from an open product card to
// the point where Buy used to leave a person (the address step or the payment sheet). `press` clicks a selector (a card that follows
// its product can be moving, so a walk may pass its own click that falls back to dispatching it).
export async function payFromCard(page, press = async (selector) => { await page.locator(selector).first().click({ timeout: 4000 }); }) {
  await openCartFromCard(page, press);
  await press('#bud-leaf-basket .basket-pay-button');
}
// A GET from the walk's own side of a page's session, asked again once when the connection it went out on had just been
// closed. The dev server closes a connection that has been idle for 15 s, and a request that goes out on it in the couple
// of milliseconds before the walk's side hears of that is reset with nothing answered ("socket hang up", ECONNRESET):
// measured for #5804 as about 1 request in 150 sent at that moment, and met once in six CI runs of fake-stripe-tab's read of the
// cart. A GET changes nothing, so asking again is safe; any other failure is thrown.
export async function steadyGet(context, url, get = (u) => context.request.get(u)) {
  try {
    return await get(url);
  } catch (error) {
    if (!/ECONNRESET|socket hang up/i.test(String(error?.message ?? error))) throw error;
    return get(url);
  }
}

// #5804: the one confirmation after a purchase. Waits for it and answers what it says, whether the cart and the product's card have closed,
// its delivery link if it carries one, and whether it offers to wear what was bought; then closes it (unless `close` is false) so the world can
// be touched again. `came` is false, with no words, when none appeared in time.
export async function readPurchaseConfirmation(page, { timeout = 30000, close = true, wear = false } = {}) {
  const came = await page.waitForFunction(() => { const el = document.getElementById('purchase-confirmation'); return !!el && !el.hidden; }, null, { timeout }).then(() => true).catch(() => false);
  if (!came) return { came: false, text: '', cartOpen: null, cardOpen: null, noticeOpen: null, link: '', wearOffered: false, held: false };
  await page.waitForTimeout(400); // the cart's leaf folds away
  const read = await page.evaluate(() => ({
    text: [document.getElementById('purchase-confirmation-title').textContent, ...[...document.querySelectorAll('#purchase-confirmation-lines p')].map((p) => p.textContent)].join(' ').replace(/\s+/g, ' ').trim(),
    cartOpen: !!document.querySelector('#bud-leaf-basket:not(.bud-leaf-folding)'),
    cardOpen: !document.getElementById('product-card').hidden,
    noticeOpen: document.getElementById('notice-modal').classList.contains('visible'),
    link: document.getElementById('purchase-confirmation-copy').hidden ? '' : document.getElementById('purchase-confirmation-copy').value,
    wearOffered: !document.getElementById('purchase-confirmation-wear-btn').hidden,
    // While it carries a delivery link nothing else can be tapped: the flower's head, a tap away from a reload, is under the clear sheet.
    held: (() => {
      const head = document.getElementById('account-menu-toggle')?.getBoundingClientRect();
      const top = head ? document.elementFromPoint(head.left + head.width / 2, head.top + head.height / 2) : null;
      return !document.getElementById('purchase-confirmation-hold').hidden && top?.id === 'purchase-confirmation-hold';
    })(),
  }));
  // `wear`: press "Wear it now" and answer what the panel then says (its status line), '' when it said nothing in time.
  if (wear && read.wearOffered) {
    await pressOnce(page, '#purchase-confirmation-wear-btn');
    await page.waitForFunction(() => document.getElementById('purchase-confirmation-status').textContent.trim() !== '', null, { timeout: 20000 }).catch(() => {});
    read.wearSaid = await page.evaluate(() => document.getElementById('purchase-confirmation-status').textContent.trim());
  }
  if (close) {
    await pressOnce(page, '#purchase-confirmation-close-btn');
    await page.waitForFunction(() => document.getElementById('purchase-confirmation').hidden, null, { timeout: 4000 }).catch(() => {});
    read.heldAfterClose = await page.evaluate(() => !document.getElementById('purchase-confirmation-hold').hidden);
  }
  return { came: true, ...read };
}
// The same walk up to the cart's pay button, ready and not yet pressed, for a walk that reads what the button says first. Answers
// what the button and the lines under it say.
export async function openCartFromCard(page, press = async (selector) => { await page.locator(selector).first().click({ timeout: 4000 }); }) {
  await page.waitForFunction(() => { const b = document.getElementById('product-card-basket-btn'); return b && !b.hidden && !b.disabled; }, null, { timeout: 20000 });
  // A product already in the cart is not added again (the same button would take it out): Open cart shows when it is there.
  if (!(await page.evaluate(() => document.getElementById('product-card-opencart-btn')?.classList.contains('visible')))) await press('#product-card-basket-btn');
  await page.waitForFunction(() => document.getElementById('product-card-opencart-btn')?.classList.contains('visible'), null, { timeout: 20000 });
  await press('#product-card-opencart-btn');
  await page.waitForSelector('#bud-leaf-basket .basket-pay-button:not([disabled])', { timeout: 30000 });
  return page.evaluate(() => ({
    pay: document.querySelector('#bud-leaf-basket .basket-pay-button')?.textContent.trim() ?? '',
    tabNote: document.querySelector('#bud-leaf-basket .basket-tab-note')?.textContent.trim() ?? '',
  }));
}

// #6031: Build leaves its Prompt entry out while the server cannot answer a prompt (the image provider's key is not set, as in
// every local world here). A walk that goes through the Prompt tab says the server can, before the page asks: the answer is
// the real /api/basket-config with that one field turned on, so nothing else about the page changes.
export async function pretendPromptBuildIsOn(page) {
  await page.route('**/api/basket-config', async (route) => {
    const response = await route.fetch();
    const body = await response.json().catch(() => ({}));
    await route.fulfill({ response, json: { ...body, promptBuild: true } });
  });
}
