// #5492 (owner, 2026-12-21): while Stripe still needs a step that only it collects, Sell's Payouts leaf shows one door (Continue with
// Stripe) with our own form behind a quiet "Change payout details", and no Cash out (a payout would only be refused); a complete
// account keeps Cash out. The two account reads are answered here.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payouts One Door Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let account = { configured: true, connected: true, status: 'requirements_due', requirementsCurrentlyDue: ['business_profile.url'], stripeStepRequirements: ['business_profile.url'] };
await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(account) }));
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 49, heldCents: 0, nextEligibleAt: null }) }));

const read = () => page.evaluate(() => {
  const leaf = document.querySelector('#bud-leaf-payouts');
  const texts = Array.from(leaf.querySelectorAll('button')).filter((b) => !b.hidden && b.offsetParent).map((b) => b.textContent.trim());
  return { texts, text: leaf.textContent };
});

await openPayoutsLeaf(page);
await page.waitForSelector('#bud-leaf-payouts .payout-open', { timeout: 30000 });
await page.waitForFunction(() => /owed to you/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 10000 });
const due = await read();
console.log(due.texts);
const dueOk = due.texts.includes('Continue with Stripe') && !due.texts.includes('Continue setup') && !due.texts.includes('Cash out')
  && due.texts.includes('Change payout details') && /paid out once your payout account is set up/.test(due.text);

account = { configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [], stripeStepRequirements: [] };
await page.evaluate(() => document.querySelector('#bud-leaf-payouts .bud-leaf-close, #bud-leaf-payouts [aria-label="Close"]')?.click());
await openPayoutsLeaf(page);
await page.waitForFunction(() => Array.from(document.querySelectorAll('#bud-leaf-payouts button')).some((b) => b.textContent.trim() === 'Cash out' && !b.hidden), null, { timeout: 15000 });
const done = await read();
console.log(done.texts);
const doneOk = done.texts.includes('Cash out') && done.texts.includes('Change payout details') && !done.texts.includes('Continue with Stripe');

await finish(browser, { pass: dueOk && doneOk && errors.length === 0, label: '#5492: one door and no Cash out while Stripe needs a step; Cash out for a complete account', errors });
