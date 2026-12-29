// #5924 (leaf 4, #5993): the payment sheet when the server offers paying from the buyer's own seller earnings.
//
// Drives the real sheet (src/shop/productCheckout.js) through its e2e-only hook, as e2e/checkout-pay-by-bank.test.mjs does, with the
// server's answers stubbed: the row beside card and bank, the step it opens (what is taken, in dollars; the agreement the first time;
// the button that pays), that nothing is chosen by the row itself, and that the agreement is recorded before the sheet answers. The
// payment itself is the server's (worker/earnings-checkout.test.js); the whole path on a faked local world is leaf 5's walk.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Checkout Pay From Earnings Suite Shopper';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });

// The consent route, stubbed: records what the page sent, and refuses when the test says so.
const consentCalls = [];
let consentFails = false;
await page.route('**/api/sellers/me/spend-earnings', async (route) => {
  if (route.request().method() !== 'POST') return route.fallback();
  consentCalls.push(JSON.parse(route.request().postData() || '{}'));
  if (consentFails) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'raw upstream text' }) });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ consentVersion: 1, consentedAt: '2026-12-29T12:00:00.000Z' }) });
});

const BASE = { card: { totalCents: 2070, taxCents: 0 }, bank: { offered: true, totalCents: 2000, savingCents: 70, taxCents: 0 }, shippingCents: 0 };
const earnings = (extra = {}) => ({ offered: true, totalCents: 2000, spendableCents: 3000, consentNeeded: true, consentVersion: 1, ...extra });
const visible = (selector) => page.evaluate((s) => { const el = document.querySelector(s); return Boolean(el) && !el.hidden && el.offsetParent !== null; }, selector);
const text = (selector) => page.evaluate((s) => document.querySelector(s).textContent.trim(), selector);
const sheetHeight = () => page.evaluate(() => Math.round(document.getElementById('checkout-modal-content')?.getBoundingClientRect().height ?? document.querySelector('#checkout-modal > *').getBoundingClientRect().height));
const startChoice = (ways) => page.evaluate((w) => {
  window.__choice = null;
  window.__testChooseHowToPay({ name: 'Your cart', ways: w }).then((method) => { window.__choice = { method }; }, (err) => { window.__choice = { error: err.message }; });
}, ways);
const choice = () => page.evaluate(() => window.__choice);
const abandon = async () => {
  await page.evaluate(() => window.__testAbandonCheckoutSheet());
  await page.waitForFunction(() => !document.getElementById('checkout-modal').classList.contains('visible'), null, { timeout: 5000 });
};
const rowsShown = () => page.evaluate(() => [...document.querySelectorAll('.checkout-way-row')].filter((el) => !el.hidden).map((el) => ({ id: el.id, height: Math.round(el.getBoundingClientRect().height) })));

// 1. Not offered (the switch off, or an account that has never sold): the sheet is the two rows it always was.
await startChoice(BASE);
await page.waitForSelector('#checkout-modal.visible', { timeout: 10000 });
const twoRows = { rows: await rowsShown(), height: await sheetHeight() };
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 5000 });
const notOfferedOk = twoRows.rows.map((r) => r.id).join() === 'checkout-pay-by-card,checkout-pay-by-bank';

// Offered and too little to spend is `offered: false`: still no row (a control is not drawn for a person it can only refuse).
await startChoice({ ...BASE, earnings: { offered: false, totalCents: 2000, spendableCents: 1500, consentNeeded: false, consentVersion: 1 } });
await page.waitForSelector('#checkout-modal.visible', { timeout: 10000 });
const shortRows = await rowsShown();
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 5000 });
const shortOk = shortRows.length === 2;

// 2. Offered, first use: a third row, saying the amount and what there is to spend.
await startChoice({ ...BASE, earnings: earnings() });
await page.waitForSelector('#checkout-pay-by-earnings:not([hidden])', { timeout: 10000 });
const threeRows = { rows: await rowsShown(), height: await sheetHeight(), row: await text('#checkout-pay-by-earnings') };
const rowOk = threeRows.rows.length === 3 && threeRows.rows.every((r) => r.height >= 44)
  && threeRows.row === 'Pay from your earnings: $20.00. You have $30.00 to spend.';

// The row opens the step; it chooses nothing and asks the server nothing.
await page.locator('#checkout-pay-by-earnings').click();
await page.waitForSelector('#checkout-earnings:not([hidden])', { timeout: 5000 });
const step = {
  summary: await text('#checkout-summary'),
  takes: await text('#checkout-earnings-takes'),
  consent: await text('#checkout-earnings-consent'),
  consentShown: await visible('#checkout-earnings-consent'),
  pay: await text('#checkout-pay-btn'),
  payShown: await visible('#checkout-pay-btn'),
  rowsGone: !(await visible('#checkout-pay-ways')),
  cardField: await visible('#checkout-card-element'),
  chosen: await choice(),
  calls: consentCalls.length,
  height: await sheetHeight(),
  focusOnPay: await page.evaluate(() => document.activeElement?.id === 'checkout-pay-btn'),
};
console.log('the earnings step, first use:', JSON.stringify(step));
const stepOk = /\$20\.00/.test(step.summary)
  && step.takes === 'This takes $20.00 of the $30.00 of your earnings that you can spend now. No card or bank is charged.'
  && step.consentShown && /^By paying this way you agree that higglehaven takes the amount of this purchase/.test(step.consent)
  && step.pay === 'Agree and pay $20.00 from earnings' && step.payShown && step.rowsGone && !step.cardField
  && step.chosen === null && step.calls === 0 && step.focusOnPay;

// The agreement cannot be recorded: the sheet says so in our words, nothing is chosen, and the button can be pressed again.
consentFails = true;
await page.locator('#checkout-pay-btn').click();
await page.waitForFunction(() => document.getElementById('checkout-status').classList.contains('error'), null, { timeout: 5000 });
const failed = { status: await text('#checkout-status'), chosen: await choice(), payEnabled: await page.evaluate(() => !document.getElementById('checkout-pay-btn').disabled) };
const failedOk = failed.status === "We couldn't record your agreement just now, so nothing was taken. Try again in a moment."
  && failed.chosen === null && failed.payEnabled && !/raw upstream/.test(failed.status);

// It can: the agreement is sent with the number of the words shown, and only then does the sheet answer `earnings`.
consentFails = false;
await page.locator('#checkout-pay-btn').click();
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 5000 });
const agreed = { chosen: await choice(), last: consentCalls.at(-1), status: await text('#checkout-status'), payDisabled: await page.evaluate(() => document.getElementById('checkout-pay-btn').disabled) };
const agreedOk = agreed.chosen?.method === 'earnings' && agreed.last?.agree === true && agreed.last?.version === 1
  && agreed.status === 'Paying from your earnings…' && agreed.payDisabled;
await abandon();

// 3. Consent already on record: no agreement text, a plain button, and the server is not asked to record anything.
const callsBefore = consentCalls.length;
await startChoice({ ...BASE, earnings: earnings({ consentNeeded: false }) });
await page.waitForSelector('#checkout-pay-by-earnings:not([hidden])', { timeout: 10000 });
await page.locator('#checkout-pay-by-earnings').click();
await page.waitForSelector('#checkout-earnings:not([hidden])', { timeout: 5000 });
const later = { consentShown: await visible('#checkout-earnings-consent'), pay: await text('#checkout-pay-btn'), height: await sheetHeight() };
await page.locator('#checkout-pay-btn').click();
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 5000 });
const laterOk = !later.consentShown && later.pay === 'Pay $20.00 from earnings'
  && (await choice())?.method === 'earnings' && consentCalls.length === callsBefore;
await abandon();

// 4. The bank is not offered and earnings are: card and earnings, and the bank row is not drawn.
await startChoice({ ...BASE, bank: { offered: false, totalCents: 2000, savingCents: 70, taxCents: 0 }, earnings: earnings({ consentNeeded: false }) });
await page.waitForSelector('#checkout-pay-by-earnings:not([hidden])', { timeout: 10000 });
const noBank = await rowsShown();
await page.locator('#checkout-pay-by-card').click();
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 5000 });
const noBankOk = noBank.map((r) => r.id).join() === 'checkout-pay-by-card,checkout-pay-by-earnings' && (await choice())?.method === 'card';
await abandon();

console.log(`NOTE: sheet height at 390x844: two rows ${twoRows.height} px, three rows ${threeRows.height} px, the earnings step with the agreement ${step.height} px, without it ${later.height} px`);
console.log(JSON.stringify({ notOfferedOk, shortOk, rowOk, stepOk, failedOk, agreedOk, laterOk, noBankOk, threeRows, failed, agreed, later, noBank }));
await finish(browser, {
  pass: notOfferedOk && shortOk && rowOk && stepOk && failedOk && agreedOk && laterOk && noBankOk
    // The one 503 is the stubbed consent failure itself: the browser logs it.
    && errors.every((e) => /status of 503/.test(e)),
  label: '#5924: the payment sheet offers paying from earnings only when the server does, takes the agreement at first use, and chooses nothing until its button is pressed',
  errors,
});
