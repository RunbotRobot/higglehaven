// #5613 (item 3): a seller whose identity Stripe has already verified sends the payout form again with a different bank
// account, against Stripe TEST mode. The form sends everything every time, the ID number included, and once the identity is
// verified Stripe refuses any update that carries an ID number ("ID numbers cannot be changed after identity is verified").
// Until #5616 that refusal reached the seller as a 400 and nothing was saved, so a verified seller could not change their
// bank account or address through our form at all. #5616 sends the same update again without the ID number. Only Stripe can
// say whether it accepts that second update, which is what this file asks it:
//
//   1. a seller's test account reaches "complete" (so its identity is verified);
//   2. the same form, with Stripe's other documented test bank account, answers 200 and the account is still complete;
//   3. Stripe itself now holds the new bank account (its last four digits), read with the test key;
//   4. (#5228) the bank-only route, which sends nothing about the person, changes it back and Stripe holds that.
//
// The values are Stripe Connect's documented test fixtures (https://docs.stripe.com/connect/testing), not a person's data.
// No payment and no payout is made here. It runs only with the test-mode E2E_STRIPE_* keys (e2e/run-all.mjs's
// REAL_STRIPE_TEST_FILES), and skips (not fails) without them, like the other real-Stripe files.
import { launchPage, emailForLabel, localD1 } from './helpers.mjs';

const SECRET_KEY = process.env.E2E_STRIPE_SECRET_KEY;
if (!SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: seller-payout-resubmit-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}
// This file asks Stripe itself one question, so it refuses anything but a test-mode key.
if (!/^(sk|rk)_test_/.test(SECRET_KEY)) {
  console.log('FAIL: seller-payout-resubmit-real-stripe.test.mjs was given a key that is not a Stripe test-mode key; it will not use it');
  process.exit(1);
}

const LABEL = 'ResubmitRealStripeSeller';
// Stripe's documented US test bank accounts (routing 110000000). The first is the one every other file uses. The second is
// a different account that attaches the same way; what the documentation says about it concerns a payout, and none is made here.
const FIRST_BANK = '000123456789';
const SECOND_BANK = '000111111116';

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [pathAndQuery, options]);
}

// Same sign-up and real-card step as seller-company-real-stripe.test.mjs (the server's adult gate, #5150, refuses the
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

// The last four digits of the bank account Stripe holds for a connected TEST account. Nothing else of the account is read,
// and the key is never printed.
async function bankLast4AtStripe(accountId) {
  const res = await fetch(`https://api.stripe.com/v1/accounts/${accountId}/external_accounts?object=bank_account&limit=5`, {
    headers: { authorization: `Bearer ${SECRET_KEY}` },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { status: res.status, last4: [] };
  return { status: res.status, last4: (body?.data ?? []).map((bank) => bank.last4) };
}

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await signUpAndVerifyWithRealCard(page, LABEL);

const formWith = (accountNumber) => ({
  individual: {
    firstName: 'Test',
    lastName: 'Seller',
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
  externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber },
});
const send = (accountNumber) => fetchJson(page, '/api/sellers/me/stripe-account', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(formWith(accountNumber)),
});
const read = () => fetchJson(page, '/api/sellers/me/stripe-account?refresh=1');

// 1. The account reaches "complete". The same wait as the other real-Stripe files: each round reads the status and, until
// Stripe refuses one, sends the first form again (which is what brings a new test account to "complete" quickly).
let result = await send(FIRST_BANK);
console.log('account create (status should be 200):', result.status, result.body?.status ?? result.body?.error);
const created = result.status === 200;
let resendRefused = false;
for (let attempt = 0; attempt < 19 && created && result.body?.status !== 'complete'; attempt++) {
  await page.waitForTimeout(resendRefused ? 6000 : 3000);
  const status = await read();
  let line = `read ${status.status} ${status.body?.status ?? status.body?.error ?? ''}`;
  if (status.status === 200 && status.body?.status === 'complete') { result = status; console.log(`round ${attempt + 1}: ${line}`); break; }
  if (!resendRefused) {
    const resent = await send(FIRST_BANK);
    line += `; re-sent ${resent.status} ${resent.body?.status ?? resent.body?.error ?? ''}`;
    if (resent.status === 200) result = resent;
    else if (resent.status === 400) resendRefused = true;
  }
  console.log(`round ${attempt + 1}: ${line}`, JSON.stringify(result.body?.requirementsCurrentlyDue ?? []));
}
const complete = result.body?.status === 'complete';
console.log('account reached "complete" (should be true):', complete);
// With #5616 a re-send is never refused for the ID number; if this note appears, that fix has stopped working.
if (resendRefused) console.log('NOTE: Stripe refused a re-send of the form while the account was being checked');

// The seller's connected account, from the local database (the app has no route that gives it out, on purpose).
let accountId = null;
if (complete) {
  const rows = localD1(
    `SELECT s.stripe_account_id AS id FROM sellers s JOIN users u ON u.user_id = s.user_id WHERE u.email = '${emailForLabel(LABEL)}'`,
    { json: true },
  );
  accountId = rows?.[0]?.results?.[0]?.id ?? null;
}
const before = accountId ? await bankLast4AtStripe(accountId) : { status: 0, last4: [] };
console.log('Stripe holds the first bank account before the change (should be true):', before.last4.includes(FIRST_BANK.slice(-4)), before.status);

// 2. The form again, identity verified, with the other bank account. Before #5616 this was a 400 with Stripe's sentence.
let changed = { status: 0, body: null };
let stillComplete = false;
if (complete) {
  changed = await send(SECOND_BANK);
  console.log('the form sent again with another bank account (status should be 200):', changed.status, changed.body?.status ?? changed.body?.error);
  stillComplete = changed.body?.status === 'complete';
  // Stripe may look at the account again after an update; the app's own re-read is given a minute to say "complete".
  for (let attempt = 0; attempt < 10 && changed.status === 200 && !stillComplete; attempt++) {
    await page.waitForTimeout(6000);
    const status = await read();
    stillComplete = status.status === 200 && status.body?.status === 'complete';
    console.log(`after the change, read ${attempt + 1}: ${status.status} ${status.body?.status ?? status.body?.error ?? ''}`, JSON.stringify(status.body?.requirementsCurrentlyDue ?? []));
  }
  if (changed.status === 200 && changed.body?.status !== 'complete') console.log(`NOTE: after the change the account read "${changed.body?.status}" first and ${stillComplete ? 'was complete again within a minute' : 'was not complete a minute later'}`);
}
const accepted = changed.status === 200;
console.log('a verified seller can send the form again (should be true):', accepted);
console.log('the account is complete after the change (should be true):', stillComplete);

// 3. What Stripe holds now.
const after = accountId && accepted ? await bankLast4AtStripe(accountId) : { status: 0, last4: [] };
const bankChanged = after.last4.includes(SECOND_BANK.slice(-4));
console.log('Stripe holds the new bank account after the change (should be true):', bankChanged, after.status, JSON.stringify(after.last4));

// 4. #5228 (leaf 5): only the bank account, through its own route, with nothing about the person sent. Back to the first test bank
// account: 200, the account still complete, and Stripe holds it.
let bankOnly = { status: 0, body: null };
let bankOnlyHeld = { status: 0, last4: [] };
if (accepted && stillComplete) {
  bankOnly = await fetchJson(page, '/api/sellers/me/stripe-account/bank', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ externalAccount: { routingNumber: '110000000', accountNumber: FIRST_BANK } }),
  });
  console.log('only the bank account changed, by its own route (status should be 200):', bankOnly.status, bankOnly.body?.status ?? bankOnly.body?.error);
  bankOnlyHeld = await bankLast4AtStripe(accountId);
  console.log('Stripe holds the first bank account again (should be true):', bankOnlyHeld.last4.includes(FIRST_BANK.slice(-4)), bankOnlyHeld.status, JSON.stringify(bankOnlyHeld.last4));
  if (bankOnly.status === 200 && bankOnly.body?.status !== 'complete') console.log(`NOTE: after the bank-only change the account read "${bankOnly.body?.status}"`);
}
const bankOnlyOk = bankOnly.status === 200 && bankOnly.body?.connected === true && bankOnlyHeld.last4.includes(FIRST_BANK.slice(-4));

// The same 403s the other real-Stripe files filter: the adult gate answering the world's background reads until the card
// step clears. And a re-send Stripe refused while the account was being checked answers 400 in the console.
errors.splice(0, errors.length, ...errors.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
if (resendRefused) errors.splice(0, errors.length, ...errors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
const pass = created && complete && before.last4.includes(FIRST_BANK.slice(-4)) && accepted && stillComplete && bankChanged && bankOnlyOk && errors.length === 0;
await page.close();
await browser.close();
console.log('page errors:', errors.length ? errors : 'none');
const LINE = 'a seller Stripe has verified sends the payout form again with another bank account and it is saved, and then changes only the bank account';
console.log(pass ? `PASS: ${LINE}` : `FAIL: ${LINE}`);
process.exit(pass ? 0 : 1);
