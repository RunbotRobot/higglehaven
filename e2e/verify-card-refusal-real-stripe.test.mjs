// #3565 (the Stripe test-key cases, the last item of that card): a card Stripe itself refuses
// must show what happened and what to do next on the sign-up card step, leave the
// government-ID way in usable, and be reported to the server (POST /api/auth/card-refusal).
// Until now only the unit test of the copy (src/account/cardVerifyCopy) covered this, because
// Stripe.js refuses in the browser and the simulated dev-mode card step never refuses.
//
// Like verify-card-real-stripe.test.mjs this skips (not fails) without
// E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY; e2e/run-all.mjs passes them through only
// for the files in its REAL_STRIPE_TEST_FILES set, which this file is in. Written without
// Stripe test keys to hand (they exist only in CI): the card number is Stripe's documented
// always-declined test card, 4000000000000002.
import { launchPage, emailForLabel, finish } from './helpers.mjs';

const LABEL = 'Real Stripe Refusal Tester';

if (!process.env.E2E_STRIPE_SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: verify-card-refusal-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await page.waitForSelector('#auth-modal.visible', { timeout: 8000 });
await page.click('.auth-tab-btn[data-auth-view="signup"]');
await page.fill('#auth-signup-username', LABEL.replace(/ /g, ''));
await page.fill('#auth-signup-email', emailForLabel(LABEL));
await page.fill('#auth-signup-password', 'e2e-test-password-123');
await page.check('#auth-signup-age-attest');
const [signupResponse] = await Promise.all([
  page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/api/auth/signup'),
    { timeout: 300000 },
  ),
  page.click('#auth-signup-form button[type="submit"]'),
]);
if (!signupResponse.ok()) throw new Error(`signup failed with HTTP ${signupResponse.status()}`);
await page.waitForSelector('#auth-modal:not(.visible)', { state: 'attached', timeout: 10000 });

await page.waitForSelector('#verify-modal.visible', { timeout: 15000 });
await page.waitForSelector('#verify-card-step:not([hidden])', { timeout: 30000 });
await page.waitForFunction(() => !document.getElementById('verify-continue-btn').disabled, null, { timeout: 30000 });

const stripeFrame = page.frameLocator('iframe[name^="__privateStripeFrame"]').first();
await stripeFrame.locator('[name="cardnumber"]').fill('4000000000000002');
await stripeFrame.locator('[name="exp-date"]').fill('12/34');
await stripeFrame.locator('[name="cvc"]').fill('123');
await stripeFrame.locator('[name="postal"]').fill('42424');

// The browser reports the refusal to the server (fail-open, so only that the call was made and answered is checked).
const [reportResponse] = await Promise.all([
  page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/api/auth/card-refusal'),
    { timeout: 60000 },
  ),
  page.click('#verify-continue-btn'),
]);

await page.waitForFunction(
  () => /declined/i.test(document.getElementById('verify-status')?.textContent || ''),
  null,
  { timeout: 30000 },
);
const status = await page.evaluate(() => {
  const el = document.getElementById('verify-status');
  return { text: el.textContent, isError: el.classList.contains('error') };
});
const idButton = await page.evaluate(() => {
  const el = document.getElementById('verify-id-instead-btn');
  const box = el.getBoundingClientRect();
  return { disabled: el.disabled, visible: box.width > 0 && box.height > 0 };
});
const continueEnabled = await page.evaluate(() => !document.getElementById('verify-continue-btn').disabled);
const stillOpen = await page.evaluate(() => document.getElementById('verify-modal').classList.contains('visible'));

console.log('refusal report status:', reportResponse.status(), '| status line:', status.text, '| id button:', JSON.stringify(idButton));

// Stripe answers the declined confirmation with a 402, which the browser logs as a failed resource;
// that one line is the refusal itself, so it is the only page error allowed.
const unexpectedErrors = errors.filter((e) => !/status of 402/.test(String(e)));

const pass = reportResponse.ok()
  && status.isError
  // What happened, that nothing was charged, and what to do next (the ID way in).
  && /declined/i.test(status.text)
  && /Nothing was charged/.test(status.text)
  && /government ID/.test(status.text)
  // The person can try another card or take the ID route.
  && continueEnabled
  && idButton.visible && !idButton.disabled
  && stillOpen
  && unexpectedErrors.length === 0;
await finish(browser, { pass, label: 'Real Stripe Elements: a declined card says what happened, keeps the ID route usable and is reported', errors: unexpectedErrors });
