// #5228 (leaf 6): a business seller whose tax number does not match, against Stripe TEST mode. Stripe documents a test tax ID that
// fails the match ("111111111", https://docs.stripe.com/connect/testing, "Test business tax IDs") and one that passes ("000000000").
// This drives the app's own routes the way the owner's first real try went (2026-12-10): the business form is sent with the number
// that fails; the app's payout status must then say what Stripe flagged in our plain words, count the EIN as something our own short
// form can settle, and still open Stripe's own page; the short form's route (POST .../stripe-account/business, leaf 4) then sends the
// name and the number that passes and nothing else, and the EIN must leave what Stripe still needs.
//
// Only Stripe can say whether it flags the account this way, takes a name and tax number sent alone, and clears the requirement
// afterwards, so each of those is a line in the log and a part of the verdict. Those are Stripe's documented test values, not real
// data, and this only ever runs with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's REAL_STRIPE_TEST_FILES gate), never a live key
// and never a live connected account. The leaf itself (the lines and buttons a seller sees) is held by e2e/payout-correct-business.test.mjs.
//
// Skips (not fails) when E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY aren't set, like the other real-Stripe files.
import { launchPage, emailForLabel } from './helpers.mjs';

if (!process.env.E2E_STRIPE_SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: seller-company-flagged-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}

const LABEL = 'Real Stripe Flagged Company';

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

const MISMATCH_TAX_ID = '111111111'; // Stripe's documented "unsuccessful business ID number match (identity mismatch)"
const MATCHING_TAX_ID = '000000000'; // Stripe's documented "successful business ID number match"
const input = {
  entityType: 'company',
  company: {
    legalName: 'Test Company LLC',
    taxId: MISMATCH_TAX_ID,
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
const jsonPost = (path, payload) => fetchJson(page, path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});
const read = () => fetchJson(page, '/api/sellers/me/stripe-account?refresh=1');
const due = (result) => result.body?.requirementsCurrentlyDue ?? [];
const EIN_LINE = /^Stripe could not match the tax number \(EIN\) to IRS records for this business name\./;

// 1. The business form with the tax number that does not match. Stripe checks it after the account is made, so the status is
// read again until the EIN is back in what Stripe needs (up to about two minutes).
const made = await jsonPost('/api/sellers/me/stripe-account', input);
console.log('company account create (status should be 200):', made.status, made.body?.status ?? JSON.stringify(made.body));
const created = made.status === 200;
let flagged = made;
for (let attempt = 0; attempt < 30 && created && !due(flagged).includes('company.tax_id'); attempt++) {
  await page.waitForTimeout(4000);
  flagged = await read();
  console.log(`after the mismatch, read ${attempt + 1}: ${flagged.status} ${flagged.body?.status ?? flagged.body?.error ?? ''}`, JSON.stringify(due(flagged)), JSON.stringify(flagged.body?.stripeStepRequirements ?? []));
}
const einDue = due(flagged).includes('company.tax_id');
const problems = flagged.body?.requirementProblems ?? [];
const plainLine = problems.some((line) => EIN_LINE.test(line));
const einIsOurs = einDue && !(flagged.body?.stripeStepRequirements ?? []).includes('company.tax_id');
console.log('Stripe needs the EIN again after the mismatch (should be true):', einDue, '; the account reads:', flagged.body?.status);
console.log('the status says what Stripe flagged in our plain words (should be true):', plainLine, JSON.stringify(problems));
console.log('the EIN is counted as something our own short form settles (should be true):', einIsOurs);
// Stripe's test mode has answered this as "requirements_due" with the failed check listed (first run, 2026-12-24); a live account
// past its deadline reads "action_needed". Both are handled alike, and the line says which was seen.
if (einDue) console.log(`NOTE: with the EIN due and the failed check listed, the account read "${flagged.body?.status}"`);

// 2. Stripe's own page is still offered for it (the IRS letter goes there): the link route answers a Stripe address.
let link = { status: 0, body: null };
if (einDue) {
  link = await jsonPost('/api/sellers/me/stripe-onboarding-link');
  console.log('the way to Stripe\'s own page opens (status should be 200):', link.status, link.status === 200 ? String(link.body?.url).slice(0, 30) : JSON.stringify(link.body));
}
const linkOk = link.status === 200 && /^https:\/\/[a-z.]*stripe\.com\//.test(link.body?.url ?? '');

// 3. The short form's route: the name and the tax number that matches, and nothing else.
let corrected = { status: 0, body: null };
let cleared = false;
let after = corrected;
if (einDue) {
  corrected = await jsonPost('/api/sellers/me/stripe-account/business', { company: { legalName: 'Test Company LLC', taxId: MATCHING_TAX_ID } });
  console.log('the name and EIN sent alone (status should be 200):', corrected.status, corrected.body?.status ?? JSON.stringify(corrected.body), JSON.stringify(due(corrected)));
  after = corrected;
  cleared = corrected.status === 200 && !due(after).includes('company.tax_id');
  for (let attempt = 0; attempt < 30 && corrected.status === 200 && !(cleared && after.body?.status === 'complete'); attempt++) {
    await page.waitForTimeout(4000);
    after = await read();
    cleared = after.status === 200 && !due(after).includes('company.tax_id');
    console.log(`after the correction, read ${attempt + 1}: ${after.status} ${after.body?.status ?? after.body?.error ?? ''}`, JSON.stringify(due(after)));
  }
}
const acceptedAlone = corrected.status === 200;
const complete = after.body?.status === 'complete';
console.log('Stripe took the name and EIN sent alone (should be true):', acceptedAlone);
console.log('the EIN left what Stripe needs (should be true):', cleared);
console.log('the account reached "complete" after the correction (reported, see the note below if not):', complete);

// The same 403s the other real-Stripe files filter: the adult gate answering the world's background reads until the card step clears.
errors.splice(0, errors.length, ...errors.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
// Reaching "complete" inside the wait is reported, not required: Stripe's docs promise the match, not how soon the whole account settles.
if (cleared && !complete) console.log(`NOTE: the EIN cleared but the account read "${after.body?.status}" at the end of the wait, with ${JSON.stringify(due(after))} due`);
const pass = created && einDue && plainLine && einIsOurs && linkOk && acceptedAlone && cleared && errors.length === 0;
await page.close();
await browser.close();
console.log('page errors:', errors.length ? errors : 'none');
const LINE = 'a business seller Stripe flags for a tax number mismatch is told so plainly, can still go to Stripe, and clears it by sending only the name and EIN';
console.log(pass ? `PASS: ${LINE}` : `FAIL: ${LINE}`);
process.exit(pass ? 0 : 1);
