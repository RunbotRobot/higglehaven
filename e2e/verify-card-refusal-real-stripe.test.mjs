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
// Stripe's own frames can log errors of their own: after several tries in a row Stripe.js loads its captcha provider inside its
// frame, and in CI's browser that provider's request was blocked ("Access to XMLHttpRequest at 'https://api.hcaptcha.com/...' ...
// blocked by CORS policy" and the browser's "Failed to load resource: net::ERR_FAILED" for it) in one run of three, with the card
// still accepted. Those are not this page's errors. They are told apart by where they come from, counted, and said in a NOTE.
const fromStripeFrames = [];
const THIRD_PARTY = /^https:\/\/([a-z0-9-]+\.)*(hcaptcha\.com|stripe\.com|stripe\.network|stripecdn\.com)\//;
page.on('console', (msg) => {
  if (msg.type() !== 'error') return;
  if (THIRD_PARTY.test(msg.location()?.url ?? '') || /https:\/\/([a-z0-9-]+\.)*hcaptcha\.com/.test(msg.text())) fromStripeFrames.push(msg.text());
});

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

// #5646: a debit card, then a credit card. Stripe saves the debit card on the set-up, our server refuses it for its type, and
// that set-up is then used up: Stripe does not take a second card on a set-up that has succeeded. So the page fetches a fresh
// set-up for the next try. Only Stripe.js itself can say whether the credit card then goes through (the faked walk,
// e2e/fake-stripe-card-step.test.mjs, assumes how Stripe answers); this is that check, with Stripe's documented test cards.
const typeCard = async (number) => {
  await stripeFrame.locator('[name="cardnumber"]').fill(number);
  await stripeFrame.locator('[name="exp-date"]').fill('12/34');
  await stripeFrame.locator('[name="cvc"]').fill('123');
  await stripeFrame.locator('[name="postal"]').fill('42424');
};
const settled = () => page.waitForFunction(() => !document.getElementById('verify-modal').classList.contains('visible')
  || (!document.getElementById('verify-continue-btn').disabled && !/^(Verifying…)?$/.test(document.getElementById('verify-status').textContent.trim())), null, { timeout: 60000 });
let debitSaid = '';
let creditAccepted = false;
if (stillOpen && continueEnabled) {
  await typeCard('4000056655665556'); // Stripe's Visa (debit) test card
  await page.click('#verify-continue-btn');
  await settled();
  debitSaid = await page.evaluate(() => document.getElementById('verify-status')?.textContent.trim() ?? '');
  console.log('a debit card (should say it is a debit card):', debitSaid);
  if (await page.evaluate(() => document.getElementById('verify-modal').classList.contains('visible'))) {
    await typeCard('4242424242424242'); // a credit card
    await page.click('#verify-continue-btn');
    await settled();
    creditAccepted = await page.evaluate(() => !document.getElementById('verify-modal').classList.contains('visible'));
    console.log('a credit card after the debit one is accepted (should be true):', creditAccepted, creditAccepted ? '' : `| the step says: ${await page.evaluate(() => document.getElementById('verify-status')?.textContent.trim())}`);
  }
}

// What Stripe itself answers when a set-up that has succeeded is given a second card: its documentation does not say, and it is the
// reason for the fresh set-up above. First asked on 2026-12-24: 400 `setup_intent_unexpected_state`, in all three runs. Asked of Stripe's test mode directly, with its own test payment methods and no card of anyone's;
// the answer is a NOTE in the log (shown on a passing run too), not part of the verdict. Only ever a test-mode key.
const probeKey = process.env.E2E_STRIPE_SECRET_KEY;
if (/^(sk|rk)_test_/.test(probeKey)) {
  const ask = async (pathname, params) => {
    const res = await fetch(`https://api.stripe.com/v1/${pathname}`, { method: 'POST', headers: { authorization: `Bearer ${probeKey}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    const made = await ask('setup_intents', { 'payment_method_types[]': 'card', payment_method: 'pm_card_visa_debit', confirm: 'true' });
    const again = made.body?.id ? await ask(`setup_intents/${made.body.id}/confirm`, { payment_method: 'pm_card_visa' }) : { status: 0, body: null };
    console.log(`NOTE: a set-up confirmed with a debit test card read "${made.body?.status}"; a second card on it was answered ${again.status} ${again.body?.error?.code ?? again.body?.status ?? ''}`);
  } catch (err) {
    console.log(`NOTE: the second-card question could not be asked of Stripe (${String(err.message).slice(0, 80)})`);
  }
}

// Stripe answers the declined confirmation with a 402, which the browser logs as a failed resource;
// that one line is the refusal itself. Our own server's refusal of the debit card is a 400, the second line this file causes.
// Until the card step is cleared the adult gate answers the world's background reads with a 403. No other page error is allowed.
const ours = [...errors];
for (const text of fromStripeFrames) { const at = ours.indexOf(text); if (at >= 0) ours.splice(at, 1); }
if (fromStripeFrames.length > 0) console.log(`NOTE: Stripe's own frames logged ${fromStripeFrames.length} error(s) of their own (${fromStripeFrames.map((t) => t.slice(0, 60)).join(' | ')}); not counted against the page`);
const unexpectedErrors = ours.filter((e) => !/status of 40[023]/.test(String(e)));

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
  // #5646: the debit card is named as one, and a credit card typed after it gets the person in.
  && /^That is a debit card\./.test(debitSaid)
  && creditAccepted
  && unexpectedErrors.length === 0;
await finish(browser, { pass, label: 'Real Stripe Elements: a declined card says what happened, keeps the ID route usable and is reported; a credit card after a debit one is accepted', errors: unexpectedErrors });
