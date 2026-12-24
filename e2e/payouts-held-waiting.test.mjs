// #5272: sales made before payouts were set up are held for the seller. The Payouts leaf says how much is waiting and what to do,
// from the server's own `heldWaiting` figure; with nothing waiting it says nothing. The two reads are answered here.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payouts Held Waiting Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let heldWaiting = { count: 2, cents: 1250 };
await page.route('**/api/sellers/me/stripe-account*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: false, status: 'not_started' }) }));
await page.route('**/api/sellers/me/payouts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null, heldWaiting }) }));

const leafText = () => page.evaluate(() => document.querySelector('#bud-leaf-payouts')?.textContent || '');

await openPayoutsLeaf(page);
await page.waitForFunction(() => /owed to you/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
const waitingText = await leafText();
const waitingOk = /\$12\.50 from your sales is waiting for you\. Set up payouts to receive it\./.test(waitingText);

// A cap is reached, or the oldest sale has waited past the longest hold: the same line also says the priced products are not on sale.
heldWaiting = { count: 2, cents: 1250, stopped: true };
await page.evaluate(() => document.querySelector('#bud-leaf-payouts .bud-leaf-close, #bud-leaf-payouts [aria-label="Close"]')?.click());
await openPayoutsLeaf(page);
await page.waitForFunction(() => /owed to you/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
const stoppedOk = /\$12\.50 from your sales is waiting for you\. Set up payouts to receive it and sell again\. Your priced products are not on sale until you do\./.test(await leafText());

heldWaiting = { count: 0, cents: 0 };
await page.evaluate(() => document.querySelector('#bud-leaf-payouts .bud-leaf-close, #bud-leaf-payouts [aria-label="Close"]')?.click());
await openPayoutsLeaf(page);
await page.waitForFunction(() => /owed to you/.test(document.querySelector('#bud-leaf-payouts')?.textContent || ''), null, { timeout: 15000 });
const nothingOk = !/is waiting for you/.test(await leafText());

console.log({ waitingOk, stoppedOk, nothingOk });
await finish(browser, { pass: waitingOk && stoppedOk && nothingOk && errors.length === 0, label: '#5272: Payouts says what is waiting, and nothing when nothing is', errors });
