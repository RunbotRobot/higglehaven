// #723: #624/#625 shipped GET/POST /api/builders/me/stripe-account and
// .../redeem — a builder's own exit from higgles to real cash — but
// nothing in src/main.js ever called either. This test exercises the real
// "Redeem higgles" field (Settings > Build, alongside Land Cap) end to
// end: the available balance reflects the account's real higgles_balance_
// cents (granted via the same admin-only escape hatch grantHigglesAsAdmin
// already uses elsewhere), the account-status note reflects Stripe not
// being configured on this dev server (no STRIPE_SECRET_KEY in .dev.vars,
// same as every other Stripe-touching suite in this repo — see docs/
// API.md's own testing-limitation note), and clicking Redeem surfaces that
// same "not configured" 503 (#653: redemption is no longer paused — see
// handleBuilderRedeem's own #653 comment and worker/stripe-connect.test.js's
// "falls through to the Stripe-not-configured check" test — so this is now
// the first real check the click can actually hit).
//
// Not covered here (same limitation this repo's other Stripe-adjacent
// tests already document): actually submitting the onboarding form and a
// real transfers/payouts round trip, since neither is reachable without a
// real STRIPE_SECRET_KEY. The Redeem button's behavior is fully
// deterministic and testable regardless, since this suite never configures
// STRIPE_SECRET_KEY.
import { launchPage, chooseIdentity, claimLandlet, grantHigglesAsAdmin, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Higgles Cashout Suite Tester';
const GRANT_CENTS = 4200;

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function fetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

const { builders } = (await fetchJson('/api/builders')).body;
const builder = builders.find((b) => b.label === LABEL);
await grantHigglesAsAdmin(builder.builderId, GRANT_CENTS);

// #5492: Redeem is drawn only for a payout account that can be paid into, so the real answer (no account here) is shown as a complete
// one for the click below; e2e/redeem-higgles-not-ready.test.mjs covers the account that is not ready.
await page.route('**/api/builders/me/redeem', async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  const real = await route.fetch();
  return route.fulfill({ response: real, json: { ...(await real.json()), status: 'complete' } });
});

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');

// The "Redeem higgles" label/balance and the actual form + Redeem button
// live in separate sibling .settings-field divs (same multi-field split
// renderSellSettingsSection's own Payout Account/Payouts sections already
// use), so the button is found by its own exact text page-wide rather
// than scoped under the label's field.
// #1870: same timing-margin flake class as #1388 -- the status note only
// appears after a real fetchBuilderRedeemStatus() round trip, which can
// exceed a 10s margin under CI's concurrent-suite load. #1388 established
// 20s as the working margin for this same kind of post-identity async
// wait; match it here.
//
// #2145 (sub-issue of #2138): waitForFunction's signature is (pageFunction,
// arg, options) -- the 2-argument call this used to be put the options
// object in the `arg` slot instead, so `options` stayed undefined and the
// real applied timeout was always Playwright's actual default (30000ms),
// never the 20000ms written above -- meaning that 10s->20s bump never
// actually took effect. The explicit `null` arg reaches the options slot,
// and the timeout itself is widened to 60000ms for real headroom under CI
// load, same as e2e/helpers.mjs's own account-menu-modal wait.
await page.waitForFunction(
  () => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('Redeem higgles') && f.textContent.includes('Available to redeem')),
  null,
  { timeout: 60000 },
);

// #3652: Redeem higgles sits in the closed "Higgles and auctions" row; open it before looking at the button.
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
const statusText = await page.locator('.settings-field', { hasText: 'Redeem higgles' }).locator('.settings-empty-note').first().textContent();
console.log('Redeem Higgles status note (should show the granted balance and that Stripe isn\'t configured here):', statusText);

const redeemBtn = page.getByRole('button', { name: 'Redeem', exact: true });
const redeemBtnVisible = await redeemBtn.isVisible();
console.log('Redeem button visible (should be true, since the granted balance is > 0):', redeemBtnVisible);

// The button's own parent .settings-field also holds the status note that
// its click handler updates.
const redeemFormField = page.locator('.settings-field').filter({ has: redeemBtn });
await redeemBtn.click();
await page.waitForFunction(
  () => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('available right now')),
  null,
  { timeout: 60000 },
);
const afterClickText = await redeemFormField.locator('.settings-empty-note').last().textContent();
// #1954: the 503 "not configured" text is internal; the player sees src/errorCopy.js's service_unavailable copy instead.
console.log('Status after clicking Redeem (should surface the real 503 as the calm "not available right now" copy):', afterClickText);

// The Redeem click above deliberately triggers a real 503 (Stripe isn't
// configured on this dev server) — Chromium logs any non-2xx fetch
// response as "Failed to load resource" independent of whether the app
// handled it gracefully, the same reason e2e/didit-verification.test.mjs
// and e2e/saved-layout-paste.test.mjs already filter this out of their own
// errors.length === 0 check.
const unexpectedErrors = errors.filter((e) => !e.includes('Failed to load resource'));

const pass = statusText.includes(`$${(GRANT_CENTS / 100).toFixed(2)}`) &&
  statusText.includes("Stripe payouts aren't set up on this server yet") &&
  redeemBtnVisible &&
  afterClickText.includes('available right now') && !afterClickText.includes('not configured') &&
  unexpectedErrors.length === 0;
await finish(browser, { pass, label: 'Settings > Build "Redeem higgles" field shows real balance and surfaces the real Stripe-not-configured 503 (#723, #653)', errors });
