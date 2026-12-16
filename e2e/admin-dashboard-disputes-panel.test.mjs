// #4651 (Disputes 3/3, part of #4648): the admin dashboard's Disputes panel lists Stripe disputes on orders, open
// ones first, with the due date, the reason, the evidence state and the purchase id; with none it says "No disputes.";
// a failed load says so and keeps the page working. The route is answered here with a fixed body (the server's ordering
// and its admin-only rule are tested in worker/stripe-dispute-record.test.js).
// #5141: under them, the same panel lists bank payments returned by the buyer's bank: what the bank took, what was and was
// not taken back from the seller, Stripe's fee, with totals, and a warning for a return that has not been handled yet. A
// bank return in the disputes list is not counted as open and needs no evidence. (Server: worker/bank-returns.test.js.)
// A row whose buyer has paying by bank off carries "Turn back on": it asks in the page's own dialog, naming the person, sends
// the one request only on yes, and reloads; a refusal is shown on the page.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const sessionCookie = await ensureAdminSession();
const [, token] = sessionCookie.split('=');
const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: token, url: BASE_URL }]);

let answer = { kind: 'rows' };
await page.route('**/api/auth/admin-purchase-disputes', async (route) => {
  if (answer.kind === 'fail') {
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The disputes could not be read.' }) });
    return;
  }
  const disputes = answer.kind === 'none' ? [] : [
    { disputeId: 'dp_a', purchaseId: 'purchase-aaa', productName: 'Garden <b>Gnome</b>', sellerName: 'Gnome Works', reason: 'product_not_received', amountCents: 2400, status: 'needs_response', evidenceDueBy: '2099-12-03T12:00:00.000Z', outcome: 'open', evidenceSent: false, evidenceError: 'Stripe did not answer', openedAt: '2026-11-28T00:00:00Z', shipped: true, hasTracking: false, isDigitalGood: false },
    { disputeId: 'dp_c', purchaseId: 'purchase-ccc', productName: 'Bank Lamp', sellerName: 'Lamp Co', reason: 'debit_not_authorized', amountCents: 941, status: 'lost', evidenceDueBy: null, outcome: 'open', evidenceSent: false, evidenceError: null, openedAt: '2026-12-01T00:00:00Z', shipped: false, hasTracking: false, isDigitalGood: false, paidByBank: true },
    { disputeId: 'dp_b', purchaseId: 'purchase-bbb', productName: 'Old Bench', sellerName: 'Bench Co', reason: 'fraudulent', amountCents: 5000, status: 'won', evidenceDueBy: '2026-11-01T12:00:00.000Z', outcome: 'won', evidenceSent: true, evidenceError: null, openedAt: '2026-10-20T00:00:00Z', shipped: true, hasTracking: true, isDigitalGood: false },
  ];
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ disputes, totalCount: disputes.length, limit: 200 }) });
});

const allowCalls = [];
let allowRefuses = false;
let turnedBackOn = false;
await page.route('**/api/auth/admin-bank-returns-allow-bank', async (route) => {
  allowCalls.push(route.request().postDataJSON());
  if (allowRefuses) {
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'The account that made this payment no longer exists, so there is nothing to turn back on.' }) });
    return;
  }
  turnedBackOn = true;
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ turnedOn: true, returnsSettled: 1 }) });
});
await page.route('**/api/auth/admin-bank-returns', async (route) => {
  if (answer.kind === 'fail') {
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The bank returns could not be read.' }) });
    return;
  }
  const none = answer.kind === 'none';
  const returns = none ? [] : [
    { purchaseId: 'purchase-ddd', productName: 'Kept <i>Chair</i>', sellerName: 'Chair Co', inCart: false, returnedCents: 941, sellerShareCents: 913, recoveredCents: 0, notRecoveredCents: 913, recoveryState: 'not_recovered', disputeFeeCents: 1500, reason: 'debit_not_authorized', returnedAt: '2026-12-02T00:00:00Z', settledAt: turnedBackOn ? '2026-12-05T00:00:00Z' : null, buyerUsername: 'ChairBuyer', bankOff: !turnedBackOn, fundsCameBack: false },
    { purchaseId: 'purchase-ccc', productName: 'Bank Lamp', sellerName: 'Lamp Co', inCart: false, returnedCents: 941, sellerShareCents: 913, recoveredCents: 913, notRecoveredCents: 0, recoveryState: 'recovered', disputeFeeCents: 1500, reason: 'debit_not_authorized', returnedAt: '2026-12-01T00:00:00Z', settledAt: null, buyerUsername: null, bankOff: false, fundsCameBack: true },
  ];
  const totals = none
    ? { count: 0, returnedCents: 0, sellerShareCents: 0, recoveredCents: 0, notRecoveredCents: 0, disputeFeeCents: 0 }
    : { count: 2, returnedCents: 1882, sellerShareCents: 1826, recoveredCents: 913, notRecoveredCents: 913, disputeFeeCents: 3000 };
  const unrecorded = none ? [] : [{ purchaseId: 'purchase-eee', productName: 'Waiting Rug', sellerName: 'Rug Co', amountCents: 2500, disputeId: 'dp_e', disputeOpenedAt: '2026-12-03T00:00:00Z' }];
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returns, totals, unrecorded, limit: 200 }) });
});

await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="disputes"]');
await page.waitForSelector('#disputesTableWrap tr[data-dispute-id="dp_a"]', { timeout: 10000 });
const status = await page.textContent('#disputesStatusLine');
const rows = await page.locator('#disputesTableWrap tbody tr').count();
const first = await page.locator('#disputesTableWrap tbody tr').first().innerText();
const injected = await page.locator('#disputesTableWrap b').count();
console.log('status:', status, '; rows (should be 3):', rows, '; first row:', first.replace(/\s+/g, ' '), '; injected tags (should be 0):', injected);

// #5141: the returns under them.
await page.waitForSelector('#bankReturnsTableWrap tr[data-return-purchase="purchase-ddd"]', { timeout: 10000 });
const bankRowInDisputes = (await page.locator('#disputesTableWrap tr[data-dispute-id="dp_c"]').innerText()).replace(/\s+/g, ' ');
const returnsStatus = await page.textContent('#bankReturnsStatusLine');
const returnRows = await page.locator('#bankReturnsTableWrap tbody tr').count();
const lossRow = (await page.locator('#bankReturnsTableWrap tbody tr').first().innerText()).replace(/\s+/g, ' ');
const backRow = (await page.locator('#bankReturnsTableWrap tr[data-return-purchase="purchase-ccc"]').innerText()).replace(/\s+/g, ' ');
const waitingText = (await page.locator('#bankReturnsUnrecordedWrap').innerText()).replace(/\s+/g, ' ');
const returnsInjected = await page.locator('#bankReturnsTableWrap i').count();
console.log('bank row in disputes:', bankRowInDisputes, '; returns status:', returnsStatus, '; return rows (should be 2):', returnRows,
  '; loss row:', lossRow, '; back row:', backRow, '; waiting:', waitingText, '; injected (should be 0):', returnsInjected);
const shotDir = process.env.E2E_SHOT_DIR;
if (shotDir) await page.screenshot({ path: `${shotDir}/admin-bank-returns.png`, fullPage: true });

// Turn back on: Cancel sends nothing; a refusal is shown; yes sends the one request and the row reads "On again since".
const turnOn = '#bankReturnsTableWrap button[data-allow-bank="purchase-ddd"]';
const deletedRow = backRow; // the buyer of purchase-ccc no longer has an account: no button, "Account deleted"
const buttonsBefore = await page.locator('#bankReturnsTableWrap button[data-allow-bank]').count();
await page.click(turnOn);
await page.waitForSelector('dialog.admin-confirm-dialog[open]', { timeout: 5000 });
const dialogText = (await page.locator('dialog.admin-confirm-dialog[open]').innerText()).replace(/\s+/g, ' ');
if (shotDir) await page.screenshot({ path: `${shotDir}/admin-bank-returns-confirm.png` });
await page.click('dialog.admin-confirm-dialog[open] button:has-text("Cancel")');
await page.waitForSelector('dialog.admin-confirm-dialog', { state: 'detached', timeout: 5000 });
const callsAfterCancel = allowCalls.length;
allowRefuses = true;
await page.click(turnOn);
await page.click('dialog.admin-confirm-dialog[open] button:has-text("Turn back on")');
await page.waitForFunction(() => !document.getElementById('bankReturnsErrLine').hidden, null, { timeout: 8000 });
const refusalShown = await page.textContent('#bankReturnsErrLine');
allowRefuses = false;
await page.click(turnOn);
await page.click('dialog.admin-confirm-dialog[open] button:has-text("Turn back on")');
await page.waitForFunction(() => /On again since/.test(document.querySelector('#bankReturnsTableWrap tr[data-return-purchase="purchase-ddd"]')?.textContent || ''), null, { timeout: 8000 });
const buttonsAfter = await page.locator('#bankReturnsTableWrap button[data-allow-bank]').count();
console.log('turn back on: buttons before', buttonsBefore, '; dialog:', dialogText, '; calls after cancel:', callsAfterCancel, '; refusal:', refusalShown,
  '; calls:', JSON.stringify(allowCalls), '; buttons after:', buttonsAfter);
const turnOnPass = buttonsBefore === 1 && /Account deleted/.test(deletedRow) && /ChairBuyer/.test(lossRow) && /Off/.test(lossRow)
  && /Turn paying by bank back on for ChairBuyer\?/.test(dialogText) && /\$9\.41/.test(dialogText) && /does not collect the returned payment/.test(dialogText)
  && callsAfterCancel === 0 && refusalShown === 'The account that made this payment no longer exists, so there is nothing to turn back on.'
  && allowCalls.length === 2 && allowCalls.every((call) => call.purchaseId === 'purchase-ddd') && buttonsAfter === 0;

answer = { kind: 'none' };
await page.click('#disputesRefreshBtn');
await page.waitForFunction(() => document.getElementById('bankReturnsStatusLine').textContent === 'No bank payment has been returned.', null, { timeout: 8000 });
const returnsEmptied = await page.locator('#bankReturnsTableWrap tbody tr').count() + await page.locator('#bankReturnsUnrecordedWrap *').count();
await page.waitForFunction(() => document.getElementById('disputesStatusLine').textContent === 'No disputes.', null, { timeout: 8000 });
const emptied = await page.locator('#disputesTableWrap tbody tr').count();

answer = { kind: 'fail' };
await page.click('#disputesRefreshBtn');
await page.waitForFunction(() => !document.getElementById('disputesErrLine').hidden, null, { timeout: 8000 });
const failure = await page.textContent('#disputesErrLine');
await page.waitForFunction(() => !document.getElementById('bankReturnsErrLine').hidden, null, { timeout: 8000 });
const returnsFailure = await page.textContent('#bankReturnsErrLine');
console.log('after none, rows (should be 0):', emptied, '; failure line:', failure);

const returnsPass = /returned by the bank/.test(bankRowInDisputes) && /Not needed/.test(bankRowInDisputes)
  && returnsStatus === '2 returned · $18.82 taken by banks · $9.13 taken back from sellers · $9.13 not taken back · $30.00 in Stripe fees'
  && returnRows === 2 && /Kept <i>Chair<\/i>/.test(lossRow) && /Chair Co/.test(lossRow) && /Not taken back/.test(lossRow) && /\$15\.00/.test(lossRow)
  && /purchase-ddd/.test(lossRow) && /Stripe says the money came back/.test(backRow)
  && /1 order has a returned bank payment that has not been handled yet/.test(waitingText) && /Waiting Rug/.test(waitingText) && /\$25\.00/.test(waitingText)
  && returnsInjected === 0 && returnsEmptied === 0 && returnsFailure === 'The bank returns could not be read.';
console.log('returns after none (should be 0):', returnsEmptied, '; returns failure line:', returnsFailure);

const pass = returnsPass && turnOnPass && /^1 open · 3 shown/.test(status) && rows === 3 && /Garden <b>Gnome<\/b>/.test(first) && /Gnome Works/.test(first)
  && /product_not_received/.test(first) && /\$24\.00/.test(first) && /Not sent: Stripe did not answer/.test(first) && /purchase-aaa/.test(first)
  && injected === 0 && emptied === 0 && failure === 'The disputes could not be read.' && errors.length === 0;
await finish(browser, { pass, label: '#4651: the admin Disputes panel lists disputes, says when there are none and when it failed', errors });
