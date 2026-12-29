// #5910 (leaf 7): the Payouts leaf offers a payout on request for the payment provider's charge, named as the provider's, in dollars, before
// anything is confirmed; it draws nothing while the server says it is closed. The server's answers are given here.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payouts Take Now Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let quote = { available: true, floorCents: 28906, balanceCents: 5000, chargeCents: 238, sendCents: 4762 };
const posts = [];
await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: true, status: 'complete' }) }));
// With the rule on the server also says what the seller's balance with the provider holds (`payoutRule`); the figures worked out from the
// orders are deliberately different here ($99.00), so the walk can tell which of the two the screen says.
let payouts = { availableCents: 9900, heldCents: 0, nextEligibleAt: null, payoutRule: { balance: { availableCents: 5000, pendingCents: 0 } } };
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payouts) }));
await page.route('**/api/sellers/me/payout-now', async (route) => {
  if (route.request().method() === 'POST') {
    posts.push(JSON.parse(route.request().postData() || '{}'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sentCents: 4762, chargeCents: 238 }) });
  }
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(quote) });
});

const leafText = () => page.evaluate(() => document.querySelector('#bud-leaf-payouts')?.textContent || '');
const closeLeaf = () => page.evaluate(() => document.querySelector('#bud-leaf-payouts .bud-leaf-close, #bud-leaf-payouts [aria-label="Close"]')?.click());

await openPayoutsLeaf(page);
await page.waitForFunction(() => /payment provider charges/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
const ruleOk = /paid out once a month, free, when it reaches \$289\.06\./.test(await leafText());
const lineOk = /Your balance is \$50\.00\. You can take a payout now: the payment provider charges \$2\.38 to send it, so \$47\.62 is sent\./.test(await leafText());
// One way to be paid while the rule is on: what is owed is the provider's balance, and the old Cash out is not drawn.
const cashOutShown = () => page.evaluate(() => [...document.querySelectorAll('#bud-leaf-payouts button')].some((b) => b.textContent.trim() === 'Cash out' && !b.hidden));
const owedByRuleOk = /\$50\.00 owed to you so far/.test(await leafText()) && !/Available to cash out|\$99\.00/.test(await leafText()) && !(await cashOutShown());

await page.click('#bud-leaf-payouts .payout-now button');
await page.waitForSelector('#confirm-modal.visible', { timeout: 10000 });
const modalText = await page.evaluate(() => document.getElementById('confirm-modal-message')?.textContent || '');
const modalOk = /The payment provider charges \$2\.38 for this payout\. \$47\.62 is sent to your bank, out of your balance of \$50\.00\./.test(modalText);
await page.click('#confirm-modal-confirm-btn');
await page.waitForFunction(() => /Payout requested\./.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 10000 });
const postOk = posts.length === 1 && posts[0].expectedChargeCents === 238;

// #6011: part of the balance stays where it is (card sales inside the dispute days). The leaf says how much can be paid out and why,
// in the server's sentence, and never calls that part "your balance".
const HELD_NOTE = 'Of your balance of $500.00, $380.00 can be taken now: the money from card sales is held for 14 days in case of a dispute.';
quote = { available: true, floorCents: 28906, balanceCents: 38000, chargeCents: 320, sendCents: 37680, wholeBalanceCents: 50000, heldCents: 12000, cappedCents: 0, heldNote: HELD_NOTE };
payouts = { availableCents: 9900, heldCents: 0, nextEligibleAt: null, payoutRule: { balance: { availableCents: 50000, pendingCents: 0 } } };
await closeLeaf();
await openPayoutsLeaf(page);
await page.waitForFunction(() => /can be taken now/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
const heldText = await leafText();
const heldLineOk = heldText.includes(`${HELD_NOTE} You can take a payout now: the payment provider charges $3.20 to send it, so $376.80 is sent.`)
  && /\$500\.00 owed to you so far/.test(heldText) && !/Your balance is \$380\.00/.test(heldText);
await page.click('#bud-leaf-payouts .payout-now button');
await page.waitForSelector('#confirm-modal.visible', { timeout: 10000 });
const heldModalOk = /\$376\.80 is sent to your bank, out of the \$380\.00 of your balance that can be paid out now\./.test(await page.evaluate(() => document.getElementById('confirm-modal-message')?.textContent || ''));
await page.click('#confirm-modal-close-btn');
await page.waitForSelector('#confirm-modal:not(.visible)', { state: 'attached', timeout: 5000 });

// Closed (the switch is off): nothing is drawn.
quote = { available: false, closed: true };
payouts = { availableCents: 5000, heldCents: 0, nextEligibleAt: null };
await closeLeaf();
await openPayoutsLeaf(page);
await page.waitForFunction(() => /owed to you/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
await page.waitForTimeout(500);
const closedOk = (await page.$('#bud-leaf-payouts .payout-now:not([hidden])')) === null && (await page.$('#bud-leaf-payouts .payout-now')) !== null;
// ...and the screen is as it was before the rule: the figures from the orders, and Cash out.
const beforeRuleOk = /\$50\.00 owed to you so far/.test(await leafText()) && /Available to cash out: \$50\.00/.test(await leafText()) && (await cashOutShown());

console.log({ ruleOk, lineOk, owedByRuleOk, modalOk, postOk, heldLineOk, heldModalOk, closedOk, beforeRuleOk });
await finish(browser, { pass: ruleOk && lineOk && owedByRuleOk && modalOk && postOk && heldLineOk && heldModalOk && closedOk && beforeRuleOk && errors.length === 0, label: '#5910: a payout on request names the provider\'s charge with no Cash out beside it, and is not drawn while closed', errors });
