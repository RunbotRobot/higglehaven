// #5185 (leaf 5): the business-seller path against Stripe TEST mode, so the field names and the create-then-update split the
// server sends for a company (worker/lib/seller-profile.js's toCompanyAccountParams) are checked by Stripe itself, not only by
// the faked Stripe of worker/stripe-connect.test.js. It drives the app's own real POST /api/sellers/me/stripe-account with
// entityType company and Stripe Connect's documented test-mode fixture values (https://docs.stripe.com/connect/testing):
// tax ID 000000000, a representative born 1902-01-01 with SSN last four 0000, and the address_full_match address. Those are
// not real data and this only ever runs with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate),
// never a live key and never a live connected account.
//
// A wrong field name or shape fails here with Stripe's own error text in the job log, which is the point: nothing else can
// tell us whether Stripe accepts the shape. Whether Stripe accepts a connected account with the PLATFORM's own tax ID cannot
// be tested here (the test platform has no real tax ID); that is settled by the owner's first live attempt.
//
// Skips (not fails) when E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY aren't set, like the other real-Stripe files.
import { launchPage, emailForLabel } from './helpers.mjs';

if (!process.env.E2E_STRIPE_SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: seller-company-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}

const LABEL = 'Real Stripe Company Seller';

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}

// Same sign-up and real-card step as purchase-checkout-real-stripe.test.mjs (the server's adult gate, #5150, refuses the
// seller route until the card step is cleared); each real-Stripe file is self-contained by this suite's own convention.
async function signUpAndVerifyWithRealCard(page, label, cardNumber = '4242424242424242') {
  await page.waitForSelector('#auth-modal.visible', { timeout: 15000 });
  await page.click('.auth-tab-btn[data-auth-view="signup"]');
  await page.fill('#auth-signup-username', label);
  await page.fill('#auth-signup-email', emailForLabel(label));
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

  // Real Stripe configured means verifyStripeSetup.simulated is false, so
  // #verify-card-step becomes visible with a real Stripe Elements `card`
  // Element mounted into #verify-card-element -- same real round trip
  // e2e/verify-card-real-stripe.test.mjs's own comment documents in full.
  await page.waitForSelector('#verify-modal.visible', { timeout: 15000 });
  await page.waitForSelector('#verify-card-step:not([hidden])', { timeout: 30000 });
  await page.waitForFunction(() => !document.getElementById('verify-continue-btn').disabled, null, { timeout: 30000 });

  const stripeFrame = page.frameLocator('iframe[name^="__privateStripeFrame"]').first();
  await stripeFrame.locator('[name="cardnumber"]').fill(cardNumber);
  await stripeFrame.locator('[name="exp-date"]').fill('12/34');
  await stripeFrame.locator('[name="cvc"]').fill('123');
  await stripeFrame.locator('[name="postal"]').fill('42424');

  await page.click('#verify-continue-btn');
  await page.waitForSelector('#verify-modal:not(.visible)', { state: 'attached', timeout: 60000 });
}

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await signUpAndVerifyWithRealCard(page, LABEL);

const input = {
  entityType: 'company',
  company: {
    legalName: 'Test Company LLC',
    taxId: '000000000',
    structure: 'single_member_llc',
    phone: '+14155550100',
    addressLine1: 'address_full_match',
    addressCity: 'San Francisco',
    addressState: 'CA',
    addressPostalCode: '94105',
    addressCountry: 'US',
  },
  individual: {
    firstName: 'Test',
    lastName: 'Representative',
    title: 'Owner',
    dobDay: 1,
    dobMonth: 1,
    dobYear: 1902,
    ssnLast4: '0000',
    idNumber: '000000000',
    phone: '+14155550100',
    addressLine1: 'address_full_match',
    addressCity: 'San Francisco',
    addressState: 'CA',
    addressPostalCode: '94105',
    addressCountry: 'US',
  },
  externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber: '000123456789' },
};
const post = () => fetchJson(page, '/api/sellers/me/stripe-account', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(input),
});
let result = await post();
// A refusal here carries Stripe's own words for a bad field (a 400), or the plain "not available right now" sentence for a
// platform-side one (503); either way the whole body goes in the log.
console.log('company account create (status should be 200):', result.status, JSON.stringify(result.body));
for (let attempt = 0; attempt < 10 && result.status === 200 && result.body?.status !== 'complete'; attempt++) {
  await page.waitForTimeout(2000);
  result = await post();
  console.log(`company account status poll ${attempt + 1} (should eventually be "complete"):`, result.body?.status, JSON.stringify(result.body?.requirementsCurrentlyDue));
}
const created = result.status === 200;
const complete = result.body?.status === 'complete';
console.log('company account created (should be true):', created);
console.log('company account reached "complete" (should be true):', complete);

// The same 403s the other real-Stripe files filter: the adult gate answering the world's background reads until the card step clears.
errors.splice(0, errors.length, ...errors.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
const pass = created && complete && errors.length === 0;
await page.close();
await browser.close();
console.log('page errors:', errors.length ? errors : 'none');
console.log(pass ? 'PASS: a business seller reaches a complete Stripe test-mode account' : 'FAIL: a business seller reaches a complete Stripe test-mode account');
process.exit(pass ? 0 : 1);
