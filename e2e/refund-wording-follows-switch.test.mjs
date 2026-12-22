// #5143 (part of #5126): what the app says a refund returns is worded for the state the payment switch is in. With the switch
// on, an order's price is what it costs by bank and a card payment carries the card companies' charge on top, which a refund
// does not return; "99% of what you paid" would then promise a card payer more than comes back. The page learns the state
// from GET /api/basket-config (the one request every page already makes) and the Refund policy window and the payment
// sheet's line follow it. This server has the switch off, so the answer is given here for each state in turn, and what a
// person reads is what is walked: off (as it always was), on, and a page that could not learn which.
import path from 'node:path';
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Refund Wording Shopper';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

// What the server says of the switch: true, false, or 'down' (the request fails). Every ask is counted.
let state = false;
let asks = 0;
await page.route('**/api/basket-config', async (route) => {
  asks += 1;
  if (state === 'down') { await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) }); return; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ checkoutEnabled: true, paymentChoice: state }) });
});

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });

const WAYS = { card: { totalCents: 1000, taxCents: 0 }, bank: { offered: true, totalCents: 941, savingCents: 59, taxCents: 0 }, shippingCents: 0 };
// The paragraphs of the Refund policy window a person can see, in order.
const policyShown = () => page.evaluate(() => [...document.querySelectorAll('#refund-policy-modal-content p')]
  .filter((p) => !p.hidden && p.offsetParent !== null).map((p) => p.textContent.replace(/\s+/g, ' ').trim()));
async function openPolicy() {
  await page.evaluate(() => window.__testOpenRefundPolicy());
  await page.waitForSelector('#refund-policy-modal.visible', { timeout: 10000 });
  await page.waitForTimeout(200);
}
async function closePolicy() {
  await page.click('#refund-policy-close-btn');
  await page.waitForFunction(() => !document.getElementById('refund-policy-modal').classList.contains('visible'), null, { timeout: 5000 });
}
// The payment sheet's refund line as a person sees it ('' when it is not shown).
async function sheetNote() {
  await page.evaluate((ways) => { window.__testChooseHowToPay({ name: 'Refund Widget', ways }).catch(() => {}); }, WAYS);
  await page.waitForSelector('#checkout-modal.visible', { timeout: 10000 });
  await page.waitForTimeout(300);
  const note = await page.evaluate(() => { const el = document.getElementById('checkout-refund-note'); return el.hidden || el.offsetParent === null ? '' : el.textContent.trim(); });
  await page.click('#checkout-cancel-btn');
  await page.waitForFunction(() => !document.getElementById('checkout-modal').classList.contains('visible'), null, { timeout: 5000 });
  return note;
}
async function loadWith(next) {
  state = next;
  await page.reload();
  await page.waitForSelector('body.shop-ready', { timeout: 30000 });
  await page.waitForTimeout(500);
}
const shot = async (name) => { if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: path.join(process.env.E2E_SHOT_DIR, `${name}.png`) }); };

const OFF_FIRST = "When you return a purchase, you'll get back 99% of what you paid — not the full 100%.";
const ON_FIRST = 'When you return a purchase, you get back 99% of what it costs by bank, not the full 100%. If you paid by card, what the card companies charged on the payment is not returned either: they keep it whether or not the purchase is returned.';

// Switch off: everything as it always was.
await loadWith(false);
await openPolicy();
let shown = await policyShown();
check(shown[0] === OFF_FIRST, `switch off: the policy opens on the sentence it always had (${shown[0]})`);
check(shown.length === 4, `switch off: its other three paragraphs follow (${shown.length} shown)`);
check(!shown.some((p) => /by bank|card companies/.test(p)), 'switch off: nothing about paying by bank or the card companies');
await closePolicy();
check((await sheetNote()) === 'Refunds return 99% of the price.', 'switch off: the sheet says refunds return 99% of the price');

// Switch on: what comes back is 99% of what it costs by bank, and the card companies' charge is not returned.
await loadWith(true);
await openPolicy();
shown = await policyShown();
check(shown[0] === ON_FIRST, `switch on: the policy says what a refund returns by bank and by card (${shown[0]})`);
check(shown.length === 4 && !shown.includes(OFF_FIRST), 'switch on: the old sentence is not shown, and the other three paragraphs are');
const fits = await page.evaluate(() => {
  const box = document.getElementById('refund-policy-modal-content').getBoundingClientRect();
  return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
});
check(fits, 'switch on: the window fits the phone screen');
await shot('refund-policy-on');
await closePolicy();
const noteOn = await sheetNote();
check(noteOn === 'A refund returns 99% of what this costs by bank. What the card companies charge on a card payment is not returned.', `switch on: the sheet's line says the same (${noteOn})`);

// The page could not learn the state: neither wording is shown, and the window says the policy cannot be shown.
await loadWith('down');
const asksBefore = asks;
await openPolicy();
shown = await policyShown();
check(shown.length === 1 && shown[0] === "The refund policy can't be shown right now. Close this and try again in a moment.", `unknown: the window says only that it cannot be shown (${JSON.stringify(shown)})`);
check(asks > asksBefore, 'unknown: the window asked the server again before saying so');
await shot('refund-policy-unknown');
await closePolicy();
check((await sheetNote()) === '', 'unknown: the sheet says nothing about refunds, not a sentence that might be the wrong one');

// The server answers again: the next open has the wording, with no reload.
state = true;
await openPolicy();
shown = await policyShown();
check(shown[0] === ON_FIRST && shown.length === 4, `once the server answers, the window shows the wording in force (${shown[0]})`);
await closePolicy();

// The 503s above are the test's own doing; anything else in the console is a failure.
const real = errors.filter((e) => !/503|basket-config|Failed to load resource/.test(e));
await finish(browser, { pass: pass && real.length === 0, label: 'refund-wording-follows-switch (#5143)', errors: real });
