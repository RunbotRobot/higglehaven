#!/usr/bin/env node
// Runs every e2e/*.test.mjs file against a locally-run wrangler dev, one at
// a time, each against a completely fresh D1 database.
//
// Why fresh D1 per file, not once for the whole run: a shared local D1
// instance's landlets get claimed and never released across test files —
// after a handful of claims in one run, the claim modal's map has nothing
// left to offer and #claim-confirm-btn stays permanently disabled for every
// later test. This isn't a real regression, just the shared-world dev
// database running out of greenbelt landlets — resetting between files
// avoids it entirely rather than requiring each test to clean up after
// itself (which claiming and placing don't have any real UI path to do
// anyway; that's not a feature builders need).
//
// Usage:
//   node e2e/run-all.mjs                  # run every *.test.mjs file
//   node e2e/run-all.mjs smoke.test.mjs    # run just this one
//
// Each file's own output (migration-apply table, the test's own console
// output, and on failure its wrangler-dev tail) is captured rather than
// streamed live, and only a failing file's buffer gets printed — at the very
// end of the whole run, after every other file has already finished (#2134).
// Why: CI's log-retrieval tools truncate to roughly the last ~500KB of a
// job's log regardless of how far back they're asked to go, so on a large
// shard a file positioned early (e.g. 11th of 40) had its own diagnostics
// pushed outside that window by everything printed after it, making a real
// failure undiagnosable from CI output alone. Printing failing files' full
// detail last, in a run whose own total output this suite's current shard
// sizes keep well under that ceiling, guarantees it survives instead.
import { execSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const PORT = process.env.E2E_PORT || '8787';
// #2859: unlike every other .dev.vars value above (written once, shared by
// every file in this job), real Stripe test-mode credentials are only ever
// wanted by the one file that specifically exercises the non-simulated
// Stripe Elements path -- every other file's own coverage already assumes
// `stripeConfigured(env)` is false (see worker/lib/purchase-creation.js's
// own E2E_SIMULATE_PAID_PURCHASES comment) and would silently start
// exercising real Stripe code paths it was never written against if these
// leaked into a shared .dev.vars instead. `wrangler dev --var KEY:VALUE`
// injects a binding for one spawn only, without touching the file every
// other test file's own wrangler dev also reads. Sourced from
// E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY (CI: the
// E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY repo secrets, wired into
// this job's own env by .github/workflows/ci.yml; locally: export the same
// two vars before running `node e2e/run-all.mjs`) -- deliberately separate
// names from STRIPE_SECRET_KEY/STRIPE_PUBLISHABLE_KEY themselves, which are
// live production Worker secrets this job must never see.
// #2861: purchase-checkout-real-stripe.test.mjs added alongside
// verify-card-real-stripe.test.mjs -- the other real-Stripe-Elements call
// site #2859 asked for coverage of, see that file's own header comment.
const REAL_STRIPE_TEST_FILES = new Set(['verify-card-real-stripe.test.mjs', 'verify-card-refusal-real-stripe.test.mjs', 'purchase-checkout-real-stripe.test.mjs', 'seller-company-real-stripe.test.mjs', 'bank-payment-real-stripe.test.mjs', 'taxed-refund-real-stripe.test.mjs', 'tab-real-stripe.test.mjs', 'seller-payout-resubmit-real-stripe.test.mjs', 'seller-company-flagged-real-stripe.test.mjs', 'cart-avatar-real-stripe.test.mjs', 'price-model-real-stripe.test.mjs', 'held-sale-real-stripe.test.mjs', 'seller-payout-real-stripe.test.mjs', 'earnings-real-stripe.test.mjs']);
function realStripeWranglerVars(testFile) {
  if (!REAL_STRIPE_TEST_FILES.has(testFile)) return [];
  const { E2E_STRIPE_SECRET_KEY, E2E_STRIPE_PUBLISHABLE_KEY } = process.env;
  if (!E2E_STRIPE_SECRET_KEY || !E2E_STRIPE_PUBLISHABLE_KEY) return [];
  return [
    '--var', `STRIPE_SECRET_KEY:${E2E_STRIPE_SECRET_KEY}`,
    '--var', `STRIPE_PUBLISHABLE_KEY:${E2E_STRIPE_PUBLISHABLE_KEY}`,
  ];
}
// #5140: paying by bank is built behind PAYMENT_CHOICE_ENABLED. The one file that proves it against Stripe's test mode gets the
// switch on its own throwaway server (together with the test-mode keys above, which it skips without).
// #5143: the live Worker has had the switch on since the owner's yes of 2026-12-25 (wrangler.jsonc, which this server reads too).
// Every other file was written against a sale at 2% with no choice of how to pay, so each gets the switch off, said outright:
// the suite keeps testing what it tested, and a file about paying by bank says so by being in the set below.
const PAYMENT_CHOICE_TEST_FILES = new Set(['bank-payment-real-stripe.test.mjs', 'price-model-real-stripe.test.mjs', 'seller-payout-real-stripe.test.mjs', 'earnings-real-stripe.test.mjs']); // #5817: the price model needs paying by bank on beside it; #5910: the payout walk sells as the live site does
function paymentChoiceWranglerVars(testFile) {
  // #5141: the same file can hand the local server the real events Stripe made for a returned bank payment (a leg it runs only
  // when asked to, see the file). Stripe cannot reach a server on this machine, so the file reads them from Stripe and delivers
  // them itself, signed with this throwaway secret (a fixed test value, never a real signing secret; the file carries the same one).
  return PAYMENT_CHOICE_TEST_FILES.has(testFile) ? ['--var', 'PAYMENT_CHOICE_ENABLED:true', '--var', 'STRIPE_WEBHOOK_SECRET:whsec_e2e_local_not_a_secret'] : ['--var', 'PAYMENT_CHOICE_ENABLED:false'];
}
// #5317, #1402: sales tax is built behind SALES_TAX_ENABLED, which wrangler.jsonc has switched on for the live Worker (the owner's yes, 2026-12-25); every other file's server is pinned off here, as for paying by bank. The one file that
// refunds a taxed order against Stripe's test mode gets the switch on its own throwaway server only (and only together with the
// test-mode keys above, which it skips without). Nothing here touches the live Worker's variable.
const SALES_TAX_TEST_FILES = new Set(['taxed-refund-real-stripe.test.mjs', 'tab-real-stripe.test.mjs']);
function salesTaxWranglerVars(testFile) {
  return ['--var', SALES_TAX_TEST_FILES.has(testFile) ? 'SALES_TAX_ENABLED:true' : 'SALES_TAX_ENABLED:false'];
}
// #5135: the tab is built behind TAB_PURCHASES_ENABLED, which is off on the live Worker until the owner's yes. The one file that
// collects a tab against Stripe's test mode gets the switch on its own throwaway server only (with sales tax on beside it, above,
// and only together with the test-mode keys, which it skips without). Nothing here touches the live Worker's variable.
const TAB_TEST_FILES = new Set(['tab-real-stripe.test.mjs']);
function tabWranglerVars(testFile) {
  return TAB_TEST_FILES.has(testFile) ? ['--var', 'TAB_PURCHASES_ENABLED:true'] : [];
}
// #5272: selling before payouts is built behind HELD_SALES_ENABLED, which is off on the live Worker until the owner's yes. The one file
// that makes a held sale against Stripe's test mode gets the switch on its own throwaway server only (and only together with the
// test-mode keys, which it skips without). Nothing here touches the live Worker's variable.
const HELD_SALES_TEST_FILES = new Set(['held-sale-real-stripe.test.mjs']);
function heldSalesWranglerVars(testFile) {
  return HELD_SALES_TEST_FILES.has(testFile) ? ['--var', 'HELD_SALES_ENABLED:true'] : [];
}
// #5910: the seller payout rule (a manual payout schedule, one free payout a month at the break-even floor, a payout sooner at the
// provider's charge) is behind SELLER_PAYOUT_SCHEDULE_ENABLED, which wrangler.jsonc switches on for the live Worker (the owner's own
// merge). Every other file was written against a seller who presses Cash out, so each gets the switch off, said outright; the one file
// that takes a payout against Stripe's test mode gets it on, on its own throwaway server (and only together with the test-mode keys,
// which it skips without). The faked walk runs its own server (e2e/fake-stripe-payout.test.mjs, through scripts/local-fake-stripe.mjs).
const SELLER_PAYOUT_TEST_FILES = new Set(['seller-payout-real-stripe.test.mjs']);
function sellerPayoutWranglerVars(testFile) {
  return ['--var', SELLER_PAYOUT_TEST_FILES.has(testFile) ? 'SELLER_PAYOUT_SCHEDULE_ENABLED:true' : 'SELLER_PAYOUT_SCHEDULE_ENABLED:false'];
}
// #5924 (#5994): a seller spending their earnings is built behind SELLER_SPEND_EARNINGS_ENABLED, which is off on the live Worker until the
// owner's yes. The one file that pays a cart from earnings against Stripe's test mode gets the switch on its own throwaway server only (and
// only together with the test-mode keys, which it skips without). Nothing here touches the live Worker's variable. The faked walk runs its
// own server (e2e/fake-stripe-earnings.test.mjs, through scripts/local-fake-stripe.mjs).
const SPEND_EARNINGS_TEST_FILES = new Set(['earnings-real-stripe.test.mjs']);
function spendEarningsWranglerVars(testFile) {
  return SPEND_EARNINGS_TEST_FILES.has(testFile) ? ['--var', 'SELLER_SPEND_EARNINGS_ENABLED:true'] : [];
}
// #3430: the one file that drives scripts/live-site.mjs through the real fleet
// login (#3429) needs the fleet key set on its own wrangler dev; every other
// file runs with fleet access off, as production does until the owner sets the
// secret. A throwaway test value, never a real key.
const FLEET_KEY_TEST_FILES = new Set(['live-site-script.test.mjs', 'assistant-shift-scripts.test.mjs']);
const E2E_FLEET_ACCESS_KEY = 'e2e-fleet-key-not-a-secret';
function fleetWranglerVars(testFile) {
  return FLEET_KEY_TEST_FILES.has(testFile) ? ['--var', `FLEET_ACCESS_KEY:${E2E_FLEET_ACCESS_KEY}`] : [];
}
// #4603: wrangler.jsonc switches shipping costs on for the live Worker (the owner's yes); the e2e files mean "off unless a file
// answers GET /api/shipping-config as on itself" (upload-shipping-costs does), so every file starts with it off, as the unit suite does.
function shippingWranglerVars() {
  // #5160: payouts are required to charge on the live Worker; the e2e fixtures price products for sellers with no payout account, so every file starts with that off.
  return ['--var', 'SHIPPING_COSTS_ENABLED:false', '--var', 'PAYOUTS_REQUIRED_TO_CHARGE:false', '--var', 'SIGNED_OUT_WORLD_CLOSED:false', '--var', 'SHOP_INSTANCES_CACHE_TTL_S:0'];
}
// #5817: the price model (BANK_PRICE_MODEL_ENABLED) is pinned off for every file's server, ahead of the day wrangler.jsonc turns it on: each
// file was written against the prices of before it. The one file that asks Stripe's test mode about the model gets it on, on its own
// throwaway server only (with paying by bank on beside it, above, and only together with the test-mode keys, which it skips without).
// The faked walk of the model runs its own server (e2e/fake-stripe-price-model.test.mjs, through scripts/local-fake-stripe.mjs).
const PRICE_MODEL_TEST_FILES = new Set(['price-model-real-stripe.test.mjs', 'seller-payout-real-stripe.test.mjs', 'earnings-real-stripe.test.mjs']); // #5910: the payout walk sells under the model, as the live site does
function priceModelWranglerVars(testFile) {
  return ['--var', PRICE_MODEL_TEST_FILES.has(testFile) ? 'BANK_PRICE_MODEL_ENABLED:true' : 'BANK_PRICE_MODEL_ENABLED:false'];
}
// A literal IP, not the "localhost" hostname — Node/Chromium's dual-stack
// DNS resolution can intermittently try ::1 first (Happy Eyeballs), and a
// request that lands there gets refused outright if wrangler dev is only
// actually listening on the IPv4 loopback (or vice versa). Locally this
// never seems to bite, but on GitHub's runners it shows up as sporadic,
// otherwise-inexplicable "Failed to fetch" errors on an unpredictable file
// each run (seen hitting both a raw e2e-helper fetch and the real app's
// own fetch calls) — a literal address sidesteps the resolution race
// entirely rather than trying to win it. --ip below pins the server side
// to match.
const BASE_URL = `http://127.0.0.1:${PORT}`;

function sh(cmd) {
  execSync(cmd, { stdio: 'inherit', cwd: repoRoot });
}

// Like sh(), but captures the command's combined stdout+stderr instead of
// streaming it straight to this process's own output — see this file's own
// top comment (#2134) for why. `2>&1` merges stderr into the same pipe as
// stdout at the shell level, so the two interleave in their real
// chronological order rather than arriving as two separately-ordered
// buffers.
// #2728: defense-in-depth alongside helpers.mjs's own emergencyShutdown —
// that fix makes a test file itself close its browser and exit on an
// uncaught error, but this timeout is what bounds the damage if some other,
// not-yet-seen way for a file to hang ever turns up: without it, a stuck
// child here has hung the *entire* shard indefinitely (every other file
// queued behind it too) rather than just failing the one file, since this
// execSync previously had no timeout at all. 10 minutes comfortably clears
// every real test file's actual runtime (including the slowest individual
// waits this suite uses, e.g. the 300000ms signup-under-load margin in
// chooseIdentity) while still bounding a genuine hang to a single-digit
// number of minutes instead of CI's own multi-hour job ceiling.
const TEST_FILE_TIMEOUT_MS = 10 * 60 * 1000;
// #5141: the one file whose walk of a returned bank payment waits on Stripe several times over gets thirty minutes, and only
// while that walk is asked for (E2E_BANK_RETURN_LEG, set on a branch for one run: see the file).
// #5628: without that walk the same file still settles two or three test bank payments at Stripe, each of which it now gives up
// to seven minutes (one took just over four on 2026-12-23), so it gets twenty-five minutes; every other file keeps ten.
const fileTimeoutMs = (testFile) => {
  if (testFile !== 'bank-payment-real-stripe.test.mjs') return TEST_FILE_TIMEOUT_MS;
  return process.env.E2E_BANK_RETURN_LEG ? 30 * 60 * 1000 : 25 * 60 * 1000;
};

function execCapture(cmd, timeoutMs) {
  try {
    // Node's own default maxBuffer (1MB) is comfortably under a single
    // file's typical output but not a guaranteed ceiling (the migration
    // table alone is tens of KB) — raised well above anything one file is
    // expected to print, so a verbose file gets ERR_CHILD_PROCESS_STDIO_
    // MAXBUFFER instead of this capture silently losing the real failure.
    const output = execSync(`${cmd} 2>&1`, {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, ...(timeoutMs ? { timeout: timeoutMs } : {}),
    });
    return { output, failed: false };
  } catch (err) {
    const output = typeof err.stdout === 'string' ? err.stdout : '';
    // execSync's own timeout kills the child (SIGTERM, err.killed === true)
    // rather than the child exiting on its own — flagged explicitly so this
    // reads as "still hung after Nms" rather than an ordinary assertion
    // failure when skimming a failing file's captured output.
    const timeoutNote = err.killed && timeoutMs
      ? `\n[run-all.mjs] killed after exceeding its ${timeoutMs}ms timeout — likely hung rather than failed normally\n`
      : '';
    return { output: output + timeoutNote, failed: true };
  }
}

// Killing only `workerd serve` isn't enough — the wrangler-dev parent
// process notices its child died and immediately respawns a fresh one,
// leaving the port bound and the next test's D1 reset unable to take
// effect. Both layers need killing together.
function killWranglerFamily() {
  try {
    execSync("pkill -f 'wrangler dev' || true", { cwd: repoRoot });
  } catch { /* no matching process — fine */ }
  try {
    execSync("pkill -f 'workerd serve' || true", { cwd: repoRoot });
  } catch { /* no matching process — fine */ }
  // #5543: e2e/fake-stripe-bank-payment.test.mjs runs its own server on this port (scripts/local-fake-stripe.mjs) and stops it
  // itself; if that file is ever killed on its timeout the server would outlive it and hold the port for every later file.
  try {
    execSync("pkill -f 'scripts/local-fake-stripe.mjs' || true", { cwd: repoRoot });
  } catch { /* no matching process — fine */ }
}

// #2673: when `wrangler dev` itself crashes mid-test (as opposed to the
// Worker returning an ordinary error response), the real error text never
// reaches the stdout/stderr tail captured below at all -- wrangler prints
// only "✘ [ERROR]" plus a pointer to a log file on disk
// (~/.config/.wrangler/logs/wrangler-<timestamp>.log) and writes the actual
// message there instead. CI doesn't upload that file as an artifact, so a
// server crash like this previously left nothing to diagnose from beyond
// the ANSI-code remnants that survive in stdout. Snapshotting this
// directory's contents before each test file's own `wrangler dev` starts,
// then diffing after a failure, finds exactly the log file(s) that run's
// own crash (if any) wrote, without needing to know wrangler's own naming
// scheme or timestamp format up front.
const WRANGLER_LOG_DIR = path.join(os.homedir(), '.config', '.wrangler', 'logs');
const WRANGLER_CRASH_LOG_MAX_CHARS = 50_000;

function listWranglerLogFiles() {
  try {
    return new Set(readdirSync(WRANGLER_LOG_DIR));
  } catch {
    // Directory doesn't exist yet (e.g. wrangler has never crashed/logged
    // on this machine) -- same as "no new files", not an error.
    return new Set();
  }
}

// #2673 follow-up: a plain tail-cap (the original #2682 fix) turned out not
// to work in practice -- wrangler's on-disk debug log is always written at
// full debug verbosity regardless of console log level, and routine entries
// (isolate-heartbeat polling every ~10s, a full bundled-source/migration-
// manifest JSON dump on startup) are each individually far larger than the
// 50k-char cap. On every real crash sampled from CI since #2682 shipped, the
// tail was either still mid-heartbeat-polling or mid-dump, with the actual
// crash reason (if logged at all) already pushed out of the window. Search
// for lines that look like an actual error first, with surrounding context,
// and only fall back to a plain tail when nothing matches -- that way a
// crash that genuinely logs nothing recognizable still shows *something*,
// but a crash that does log a real message no longer has it drowned out.
const WRANGLER_LOG_ERROR_LINE_PATTERN = /error|exception|panic|crash(ed)?|fatal|uncaught/i;
const WRANGLER_LOG_ERROR_CONTEXT_LINES = 20;

function extractWranglerLogExcerpt(content) {
  const lines = content.split('\n');
  const matchedLineIndexes = [];
  lines.forEach((line, index) => {
    if (WRANGLER_LOG_ERROR_LINE_PATTERN.test(line)) matchedLineIndexes.push(index);
  });
  if (matchedLineIndexes.length === 0) {
    return content.length > WRANGLER_CRASH_LOG_MAX_CHARS
      ? content.slice(content.length - WRANGLER_CRASH_LOG_MAX_CHARS)
      : content;
  }
  const ranges = matchedLineIndexes
    .map((index) => [Math.max(0, index - WRANGLER_LOG_ERROR_CONTEXT_LINES), Math.min(lines.length - 1, index + WRANGLER_LOG_ERROR_CONTEXT_LINES)])
    .sort((a, b) => a[0] - b[0]);
  const mergedRanges = [];
  for (const [start, end] of ranges) {
    const last = mergedRanges[mergedRanges.length - 1];
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      mergedRanges.push([start, end]);
    }
  }
  let excerpt = mergedRanges.map(([start, end]) => lines.slice(start, end + 1).join('\n')).join('\n...\n');
  if (excerpt.length > WRANGLER_CRASH_LOG_MAX_CHARS) {
    excerpt = `${excerpt.slice(0, WRANGLER_CRASH_LOG_MAX_CHARS)}\n... [truncated]`;
  }
  return excerpt;
}

// Reads whatever log file(s) appeared in WRANGLER_LOG_DIR since
// `before` was snapshotted. Best-effort: a file that's gone, unreadable, or
// mid-write by the time this runs just gets skipped rather than failing the
// whole diagnostic attempt.
function readNewWranglerLogFiles(before) {
  const after = listWranglerLogFiles();
  const newFiles = [...after].filter((name) => !before.has(name)).sort();
  const sections = [];
  for (const name of newFiles) {
    try {
      const content = readFileSync(path.join(WRANGLER_LOG_DIR, name), 'utf8');
      sections.push(`--- ${name} ---\n${extractWranglerLogExcerpt(content)}`);
    } catch {
      // Skip unreadable/already-cleaned-up files -- nothing more to do.
    }
  }
  return sections;
}

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/catalog?limit=1`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`wrangler dev did not become ready within ${timeoutMs}ms`);
}

// #3727: see runOneTest. Per process, so a retried shard (a new process) rebuilds it.
const MIGRATED_STATE_TEMPLATE = path.join(os.tmpdir(), `hh-e2e-migrated-state-${process.pid}`);
let migratedStateReady = false;
process.on('exit', () => { try { rmSync(MIGRATED_STATE_TEMPLATE, { recursive: true, force: true }); } catch { /* best effort */ } });

async function runOneTest(testFile) {
  const startedAt = Date.now();
  let log = `\n=== ${testFile} ===\n`;
  killWranglerFamily();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  sh('rm -rf .wrangler/state');
  // #3727: applying all the migrations to a fresh local D1 took ~83 s of the ~93 s a file with
  // no test in it costs, i.e. nearly all of the suite's time. The first file of a run applies
  // them and keeps a copy of the migrated, still-empty state; every later file starts from a
  // copy of that. Each file still gets its own pristine database (the copy is taken before any
  // wrangler dev has touched it), and the template is made from this checkout's own
  // migrations in this same process, so it cannot be stale.
  if (migratedStateReady) {
    sh(`cp -a "${MIGRATED_STATE_TEMPLATE}" .wrangler/state`);
  } else {
    // wrangler prints the whole table of migrations again after each one it applies, so its output grows with the square of
    // their number: at 266 migrations it was 21 MB, over execCapture's 20 MB, and the capture itself failed with every migration
    // applied ("migration apply itself failed" on every file of every shard). The output goes to a file instead, and the log
    // keeps its end, which is where the last table and any error are.
    const migrationLogPath = path.join(os.tmpdir(), `higglehaven-e2e-migrations-${process.pid}.log`);
    const migrationResult = execCapture(`npx wrangler d1 migrations apply higglehaven-db --local > "${migrationLogPath}"`);
    try {
      const whole = readFileSync(migrationLogPath, 'utf8');
      const KEEP = 60000;
      log += whole.length > KEEP ? `[run-all.mjs] the last ${KEEP} characters of ${whole.length} of migration output:\n${whole.slice(-KEEP)}` : whole;
    } catch (error) {
      log += `\n(could not read the migration output: ${error.message})\n`;
    }
    rmSync(migrationLogPath, { force: true });
    log += migrationResult.output;
    if (migrationResult.failed) {
      log += `\nFAILED: ${testFile} (migration apply itself failed, before the test ever ran)\n`;
      return { passed: false, log, elapsedMs: Date.now() - startedAt };
    }
    try {
      rmSync(MIGRATED_STATE_TEMPLATE, { recursive: true, force: true });
      sh(`cp -a .wrangler/state "${MIGRATED_STATE_TEMPLATE}"`);
      migratedStateReady = true;
    } catch (error) {
      log += `\n(could not keep a migrated-state copy, applying migrations for each file: ${error.message})\n`;
    }
  }

  const wranglerLogFilesBefore = listWranglerLogFiles();
  const wrangler = spawn('npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', PORT, ...realStripeWranglerVars(testFile), ...fleetWranglerVars(testFile), ...paymentChoiceWranglerVars(testFile), ...heldSalesWranglerVars(testFile), ...sellerPayoutWranglerVars(testFile), ...spendEarningsWranglerVars(testFile), ...salesTaxWranglerVars(testFile), ...tabWranglerVars(testFile), ...shippingWranglerVars(), ...priceModelWranglerVars(testFile)], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  // Kept only so a failure can show wrangler dev's own server-side output
  // (a stack trace behind a 500, a D1 lock error, etc.) — previously
  // discarded entirely via stdio: 'ignore', which left a real backend
  // error in a test run with nothing but "failed with HTTP 500" and no way
  // to see why. Capped and rolling so a long-running file's full request
  // log doesn't balloon memory; only the tail end (closest to the actual
  // failure) matters for diagnosis.
  const WRANGLER_LOG_MAX_CHARS = 50_000;
  let wranglerLog = '';
  const captureWranglerOutput = (chunk) => {
    wranglerLog += chunk.toString();
    if (wranglerLog.length > WRANGLER_LOG_MAX_CHARS) {
      wranglerLog = wranglerLog.slice(wranglerLog.length - WRANGLER_LOG_MAX_CHARS);
    }
  };
  wrangler.stdout.on('data', captureWranglerOutput);
  wrangler.stderr.on('data', captureWranglerOutput);

  let passed = false;
  try {
    await waitForServer();
    const testResult = execCapture(`node ${JSON.stringify(path.join(__dirname, testFile))}`, fileTimeoutMs(testFile));
    log += testResult.output;
    passed = !testResult.failed;
    if (!passed) log += `\nFAILED: ${testFile}\n`;
  } catch (err) {
    log += `\nFAILED: ${testFile} (${err.message})\n`;
  }
  if (!passed) {
    // wrangler dev relays the Worker's own runtime console.* calls back to
    // its CLI output asynchronously (over the inspector protocol, not a
    // direct pipe from the request handler) — reading the captured buffer
    // in the same tick as the failure risked missing a console.error the
    // Worker had already made but wrangler hadn't relayed yet (confirmed:
    // a real HTTP 500 in a run showed nothing here but the startup banner,
    // even though worker/index.js's own catch-all does console.error every
    // unclassified error). A short grace period lets it land first.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    log += `\n--- wrangler dev server output for ${testFile} (tail, may explain the failure above) ---\n`;
    log += wranglerLog || '(no server output captured)';
    log += `\n--- end wrangler dev server output for ${testFile} ---\n`;
    const crashLogSections = readNewWranglerLogFiles(wranglerLogFilesBefore);
    if (crashLogSections.length > 0) {
      log += `\n--- wrangler dev crash log file(s) for ${testFile} (${WRANGLER_LOG_DIR}, written when wrangler itself errors out -- see this file's own #2673 comment) ---\n`;
      log += crashLogSections.join('\n');
      log += `\n--- end wrangler dev crash log file(s) for ${testFile} ---\n`;
    }
  }
  try {
    // Negative pid signals the whole detached process group, not just
    // the immediate wrangler-dev process — see killWranglerFamily above
    // for why the child (workerd) needs killing too either way.
    process.kill(-wrangler.pid, 'SIGTERM');
  } catch { /* already gone */ }
  killWranglerFamily();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return { passed, log, elapsedMs: Date.now() - startedAt };
}

const args = process.argv.slice(2);
const allTestFiles = readdirSync(__dirname)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();
const testsToRun = args.length > 0 ? args : allTestFiles;

if (testsToRun.length === 0) {
  console.error('No e2e test files found (expected e2e/*.test.mjs).');
  process.exit(1);
}

console.log('Building the frontend once for this run (wrangler dev serves dist/, not raw src/)...');
sh('npm run build');

console.log(`\nRunning ${testsToRun.length} e2e test file(s), fresh D1 per file:\n${testsToRun.join('\n')}`);

const failures = [];
const failureLogs = [];
for (const testFile of testsToRun) {
  const { passed, log, elapsedMs } = await runOneTest(testFile);
  // A one-line progress indicator per file, printed live — the full
  // diagnostics (buffered above, not streamed) only get printed for a
  // failing file, and only at the very end of the whole run (#2134).
  // #3003: elapsedMs is what scripts/update-shard-weights.mjs scrapes back
  // out of a green run's own job log to rebuild e2e/shard-weights.json —
  // per-file duration is the one thing count-based alphabetical sharding
  // (discover-e2e-files in ci.yml) had no way to see.
  console.log(passed
    ? `PASS: ${testFile} (${elapsedMs}ms)`
    : `FAIL: ${testFile} (${elapsedMs}ms) (full output printed at the end of this run)`);
  // A passing file's output is not printed (#2134), which also hides anything it measured on the way. A line a test prints
  // that starts "NOTE: " is shown under its PASS line, so a green run's log can still say it (#5140: on which try Stripe's
  // test mode made a cart seller's transfer).
  if (passed) {
    for (const line of log.split('\n')) {
      if (line.startsWith('NOTE: ')) console.log(`  ${testFile} ${line}`);
    }
  }
  if (!passed) {
    failures.push(testFile);
    failureLogs.push({ testFile, log });
  }
}

console.log('\n=== e2e summary ===');
console.log(`${testsToRun.length - failures.length}/${testsToRun.length} passed`);
if (failures.length > 0) {
  console.log('Failed:', failures.join(', '));
  // #3022: lets ci.yml's in-job retry re-run only the files that failed
  // instead of the whole shard (a single flaky file otherwise doubled a
  // ~80 min shard to ~170 min). A file list rather than scraping the
  // PASS:/FAIL: lines out of this script's stdout from shell. Not written
  // at all if this process dies before reaching here (a build failure, a
  // crash) -- ci.yml treats a missing/empty file as "retry everything".
  if (process.env.E2E_FAILED_FILES_OUT) {
    writeFileSync(process.env.E2E_FAILED_FILES_OUT, `${failures.join('\n')}\n`);
  }
  console.log('\n=== full diagnostics for the failing file(s) above, printed last so CI\'s log-truncation keeps them (#2134) ===');
  for (const { testFile, log } of failureLogs) {
    console.log(log);
  }
  process.exit(1);
}
