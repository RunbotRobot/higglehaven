// #5098 slice 3: the admin dashboard's Payouts panel shows the figures GET /api/payouts gives, offers Pay out only for a known figure
// above zero, confirms in the page's own dialog naming the amount and the bank's last four, sends the figure it showed, says plainly
// when Stripe is not set to Manual, and says so when the figure moved (409) or the balance could not be read. The routes are answered
// here with fixed bodies (the server's figure, refusals and admin-only rule are tested in worker/platform-payouts.test.js).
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

let overview = { known: true, availableCents: 150000, owedToBuildersCents: 40000, cushionCents: 5000, tabFloatCents: 2000, providerFeesCents: 238, salesTaxNotYetDueCents: 9420, safeCents: 105000, scheduleInterval: 'manual', scheduleIsManual: true, bankLast4: '6789' };
let postAnswer = { status: 200, body: { paidOutCents: 105000, payoutId: 'po_1', status: 'pending', arrivalDate: 1893456000 } };
const posts = [];
await page.route('**/api/payouts', async (route) => {
  const request = route.request();
  if (request.method() === 'POST') {
    posts.push(JSON.parse(request.postData() || '{}'));
    await route.fulfill({ status: postAnswer.status, contentType: 'application/json', body: JSON.stringify(postAnswer.body) });
    return;
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ payout: overview }) });
});

// #5272: what is held for sellers, under the figures. Answered here with one seller past the longest hold and one at a cap.
let heldSales = {
  enabled: true, capCents: 30000, capSales: 10, maxDays: 120, totals: { sellers: 2, sales: 3, cents: 31470 }, shown: 2,
  sellers: [
    { sellerId: 's1', sellerName: 'Brick Yard', username: 'brickyard', payoutStatus: 'not_started', heldCount: 2, heldCents: 1470, oldestHeldAt: '2026-08-01T10:00:00.000Z', oldestAgeDays: 145, atCap: false, pastLongestHold: true, canReturn: true, returnStarted: false,
      orders: [{ purchaseId: 'purchase-a', productName: 'Red brick', shareCents: 980, paidCents: 1065, heldAt: '2026-08-01T10:00:00.000Z' }, { purchaseId: 'purchase-b', productName: null, shareCents: 490, paidCents: null, heldAt: '2026-12-20T10:00:00.000Z' }] },
    { sellerId: 's2', sellerName: 'Lamp <b>Shop</b>', username: null, payoutStatus: 'requirements_due', refusedSales: 1, mostRefusals: 7, refusalsSlowed: true, heldCount: 1, heldCents: 30000, oldestHeldAt: '2026-12-14T10:00:00.000Z', oldestAgeDays: 10, atCap: true, pastLongestHold: false, canReturn: false, returnStarted: false, orders: [] },
  ],
};
let heldStatus = 200;
await page.route('**/api/auth/admin-held-sales', (route) => route.fulfill({ status: heldStatus, contentType: 'application/json', body: JSON.stringify(heldStatus === 200 ? { heldSales } : { error: 'The list could not be read.' }) }));
// #5815: what Stripe took on each payment beside what the model reckoned. One card from abroad (31 cents more than reckoned), one bank payment on the figure,
// and one paid order whose fee is not known yet.
const stripeFees = {
  enabled: true,
  totals: { orders: 2, stripeFeeCents: 137, modelledFeeCents: 106, differenceCents: 31, paidOrdersWithoutFee: 1, readLimit: 500 },
  shown: 2,
  orders: [
    { basketOrderId: 'order-foreign', paidAt: '2026-12-26T11:00:00.000Z', method: 'card', paidCents: 2070, stripeFeeCents: 121, modelledFeeCents: 90, differenceCents: 31 },
    { basketOrderId: 'order-bank', paidAt: '2026-12-26T09:00:00.000Z', method: 'bank', paidCents: 2000, stripeFeeCents: 16, modelledFeeCents: 16, differenceCents: 0 },
  ],
};
await page.route('**/api/auth/admin-stripe-fees', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ stripeFees }) }));
// #5815: tab sales paid to their sellers and not yet collected. Two sales from one shopper: one sent and older than 30 days, one Stripe refused twice.
const frontedTabs = {
  enabled: true, floatCents: 2000, sellerCapCents: 500, notExpectedAfterDays: 30,
  totals: {
    orders: 2, shoppers: 1, owedByShoppersCents: 19, bankPriceCents: 18, taxCents: 1, sentToSellersCents: 10, waitingForTransferCents: 8, creditedToBuildersUnits: 180000,
    notExpected: { orders: 1, owedByShoppersCents: 10, sentToSellersCents: 10, creditedToBuildersUnits: 100000 },
  },
  sellers: [{ sellerId: 's-tab', sellerName: 'Penny <i>Nails</i>', frontedUnits: 17460000 }],
  shown: 2,
  orders: [
    { purchaseId: 'basket:o2:1', createdAt: '2026-12-26T11:00:00.000Z', productName: 'Brass nail', sellerName: 'Penny <i>Nails</i>', bankPriceCents: 8, taxCents: 1, sellerCents: 8, transferred: false, transferAttempts: 2, notExpected: false },
    { purchaseId: 'basket:o1:1', createdAt: '2026-11-01T11:00:00.000Z', productName: 'Steel nail', sellerName: 'Penny <i>Nails</i>', bankPriceCents: 10, taxCents: 0, sellerCents: 10, transferred: true, transferAttempts: 0, notExpected: true },
  ],
};
await page.route('**/api/auth/admin-fronted-tabs', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ frontedTabs }) }));
// #5272: the return action. The plan is read when the button is pressed; the press sends back the count and the total it showed.
const returnPlan = { sellerId: 's1', sellerName: 'Brick Yard', maxDays: 120, refundCount: 2, refundCents: 1455, orderTotalCents: 1565, notRefundableCount: 1, notRefundableCents: 500 };
let returnAnswer = { status: 200, body: { refunded: 2, refundedCents: 1455, failed: 0, firstError: null, heldReturn: { ...returnPlan, refundCount: 0, refundCents: 0 } } };
const returnPosts = [];
const returnReads = [];
await page.route('**/api/auth/admin-held-sales-return*', async (route) => {
  const request = route.request();
  if (request.method() === 'POST') {
    returnPosts.push(JSON.parse(request.postData() || '{}'));
    await route.fulfill({ status: returnAnswer.status, contentType: 'application/json', body: JSON.stringify(returnAnswer.body) });
    return;
  }
  returnReads.push(new URL(request.url()).searchParams.get('sellerId'));
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ heldReturn: returnPlan }) });
});

await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="payouts"]');
await page.waitForFunction(() => /Safe to pay out/.test(document.getElementById('payoutsStatusLine').textContent), null, { timeout: 10000 });
const figures = (await page.textContent('#payoutsFigures')).replace(/\s+/g, ' ');
const noteHiddenWhenManual = await page.locator('#payoutsScheduleNote').isHidden();
const enabled = await page.locator('#payoutsPayBtn').isEnabled();
console.log('figures:', figures, '; schedule note hidden when Manual (should be true):', noteHiddenWhenManual, '; Pay out enabled (should be true):', enabled);

// #5272: the held list is read with the panel.
await page.waitForFunction(() => /held from/.test(document.getElementById('heldSalesStatusLine').textContent), null, { timeout: 10000 });
const heldRules = await page.textContent('#heldSalesRulesLine');
const heldStatusText = await page.textContent('#heldSalesStatusLine');
const heldTable = (await page.textContent('#heldSalesTableWrap')).replace(/\s+/g, ' ');
const heldMarkupSafe = await page.evaluate(() => !document.querySelector('#heldSalesTableWrap b'));
console.log('held rules:', heldRules, '; held status:', heldStatusText, '; held table:', heldTable);
const heldOk = /is on\./.test(heldRules) && /\$300\.00 and 10 sales/.test(heldRules) && /longest hold is 120 days/.test(heldRules)
  && /\$314\.70 held from 3 sales for 2 sellers/.test(heldStatusText)
  && /Brick Yard \(brickyard\)/.test(heldTable) && /Not started/.test(heldTable) && /145 days/.test(heldTable) && /Not selling: past the longest hold of 120 days/.test(heldTable)
  && /Red brick, \$9\.80, /.test(heldTable) && /purchase-a/.test(heldTable) && /A product, \$4\.90, /.test(heldTable)
  && /Lamp <b>Shop<\/b>/.test(heldTable) && /More information needed/.test(heldTable) && /Not selling: at a cap/.test(heldTable) && heldMarkupSafe
  // #5668: a sale Stripe keeps refusing to send is said on the seller's row, with how it is being retried.
  && /Stripe has refused to send 1 sale \(most tries: 7\); it is now tried once an hour/.test(heldTable);

// #5815: the Stripe fee list is read with the panel too: totals with the "not known" count, then one row per payment with its difference.
await page.waitForFunction(() => /Stripe took/.test(document.getElementById('stripeFeesStatusLine').textContent), null, { timeout: 10000 });
const feesLine = await page.textContent('#stripeFeesStatusLine');
const feesTable = (await page.textContent('#stripeFeesTableWrap')).replace(/\s+/g, ' ');
console.log('fees line:', feesLine, '; fees table:', feesTable);
const feesOk = /Stripe took \$1\.37 on 2 payments; the model reckoned \$1\.06\. Difference \+\$0\.31/.test(feesLine) && /1 paid order has no fee stored yet/.test(feesLine)
  && /Card/.test(feesTable) && /\$20\.70/.test(feesTable) && /\$1\.21/.test(feesTable) && /\+\$0\.31/.test(feesTable) && /Bank/.test(feesTable) && /\$0\.16/.test(feesTable);

// #5815: the float is a row of the figures while it is kept, and the Out on tabs list is read with the panel: what is out, the part not
// expected, each seller against the limit, and one row per sale. A seller's name is text, never markup.
await page.waitForFunction(() => /not collected yet/.test(document.getElementById('frontedTabsStatusLine').textContent), null, { timeout: 10000 });
const frontedLine = await page.textContent('#frontedTabsStatusLine');
const frontedTable = (await page.textContent('#frontedTabsTableWrap')).replace(/\s+/g, ' ');
const frontedMarkupSafe = await page.evaluate(() => !document.querySelector('#frontedTabsTableWrap i'));
console.log('fronted line:', frontedLine, '; fronted table:', frontedTable);
const frontedOk = /Kept for paying tab sellers at the sale\s*\$20\.00/.test(figures)
  && /Kept for the payment provider's charges on payouts sent this month and last \(until it bills them\)\s*\$2\.38/.test(figures) // #5910
  && /2 tab sales are not collected yet, from 1 shopper\. Sellers have been sent \$0\.10 and builders credited \$0\.0018/.test(frontedLine)
  && /shoppers owe \$0\.19 \(bank prices \$0\.18, sales tax \$0\.01\)/.test(frontedLine) && /\$0\.08 is still to be sent to sellers/.test(frontedLine)
  && /Older than 30 days.*1 sale: \$0\.10 sent to sellers, \$0\.0010 credited to builders/.test(frontedTable)
  && /Penny <i>Nails<\/i>\s*\$0\.1746\s*\$5\.00/.test(frontedTable) && frontedMarkupSafe
  && /Brass nail/.test(frontedTable) && /Not yet \(2 tries refused\)/.test(frontedTable) && /\(not expected\)/.test(frontedTable) && /Steel nail/.test(frontedTable);

// #5272: Return to buyers is drawn only on the row the server says can be returned. Cancel sends nothing; confirm sends what was shown.
const shotDir = process.env.E2E_SHOT_DIR; // stills for a person to look at, when asked for
if (shotDir) await page.screenshot({ path: `${shotDir}/admin-held-sales.png`, fullPage: true });
const returnButtons = await page.locator('#heldSalesTableWrap button[data-held-return]').count();
await page.click('button[data-held-return="s1"]');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
if (shotDir) await page.screenshot({ path: `${shotDir}/admin-held-sales-confirm.png` });
const returnDialog = (await page.textContent('.admin-confirm-dialog[open]')).replace(/\s+/g, ' ');
console.log('return dialog:', returnDialog);
await page.click('.admin-confirm-cancel');
await page.waitForTimeout(300);
const returnPostsAfterCancel = returnPosts.length;
await page.click('button[data-held-return="s1"]');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
await page.click('.admin-confirm-ok');
await page.waitForFunction(() => !document.getElementById('heldSalesResult').hidden, null, { timeout: 8000 });
const returnResult = await page.textContent('#heldSalesResult');
// A figure that moved (409): nothing was returned, and the reason stays on screen after the list is read again.
returnAnswer = { status: 409, body: { error: 'The orders to return changed since you looked at them. Look at the new count and total, then confirm again.' } };
await page.click('button[data-held-return="s1"]');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
await page.click('.admin-confirm-ok');
await page.waitForFunction(() => !document.getElementById('heldSalesErrLine').hidden && /changed since you looked/.test(document.getElementById('heldSalesErrLine').textContent), null, { timeout: 8000 });
await page.waitForTimeout(500);
const returnConflictStays = await page.locator('#heldSalesErrLine').isVisible();
console.log('return buttons (should be 1):', returnButtons, '; posts after cancel (should be 0):', returnPostsAfterCancel, '; posts:', JSON.stringify(returnPosts), '; result:', returnResult, '; 409 stays:', returnConflictStays);
const returnOk = returnButtons === 1 && returnReads.every((id) => id === 's1') && returnReads.length === 3
  && /2 orders bought from Brick Yard/.test(returnDialog) && /\$14\.55 goes back/.test(returnDialog) && /of \$15\.65 they paid/.test(returnDialog)
  && /within 120 days/.test(returnDialog) && /1 already refunded in part is left alone/.test(returnDialog) && /admin log/.test(returnDialog)
  && returnPostsAfterCancel === 0 && returnPosts.length === 2
  && JSON.stringify(returnPosts[0]) === JSON.stringify({ sellerId: 's1', expectedCount: 2, expectedRefundCents: 1455 })
  && /\$14\.55 went back to the buyers of 2 orders from Brick Yard\./.test(returnResult) && returnConflictStays;

// Nothing held, the setting empty and the switch off: said in words, with no table.
heldSales = { enabled: false, capCents: 30000, capSales: 10, maxDays: null, totals: { sellers: 0, sales: 0, cents: 0 }, shown: 0, sellers: [] };
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => /Nothing is held for any seller\./.test(document.getElementById('heldSalesStatusLine').textContent), null, { timeout: 8000 });
const heldEmptyRules = await page.textContent('#heldSalesRulesLine');
const heldEmptyOk = /is off\./.test(heldEmptyRules) && /not set: a hold has no end by itself\./.test(heldEmptyRules) && (await page.textContent('#heldSalesTableWrap')) === '';
// A read that fails says so, and the payout figures above still stand.
heldStatus = 500;
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => !document.getElementById('heldSalesErrLine').hidden, null, { timeout: 8000 });
const heldFailOk = /could not be read/.test(await page.textContent('#heldSalesErrLine')) && /Safe to pay out/.test(await page.textContent('#payoutsStatusLine'));
heldStatus = 200;
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => document.getElementById('heldSalesErrLine').hidden, null, { timeout: 8000 });
console.log('held list ok / empty ok / failure ok (should be true, true, true):', heldOk, heldEmptyOk, heldFailOk);

// Cancel sends nothing.
await page.click('#payoutsPayBtn');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
const dialogText = (await page.textContent('.admin-confirm-dialog[open]')).replace(/\s+/g, ' ');
console.log('dialog:', dialogText);
await page.click('.admin-confirm-cancel');
await page.waitForTimeout(300);
const postsAfterCancel = posts.length;

// Confirm sends the figure that was shown.
await page.click('#payoutsPayBtn');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
await page.click('.admin-confirm-ok');
await page.waitForFunction(() => !document.getElementById('payoutsResult').hidden, null, { timeout: 8000 });
const result = await page.textContent('#payoutsResult');
console.log('posts after cancel (should be 0):', postsAfterCancel, '; posts:', JSON.stringify(posts), '; result:', result);

// A moved figure (409) says nothing was paid.
postAnswer = { status: 409, body: { error: 'The amount that is safe to pay out changed since you looked at it. Look at the new figure, then confirm again.' } };
await page.click('#payoutsPayBtn');
await page.waitForSelector('.admin-confirm-dialog[open]', { timeout: 8000 });
await page.click('.admin-confirm-ok');
await page.waitForFunction(() => !document.getElementById('payoutsErrLine').hidden, null, { timeout: 8000 });
const conflict = await page.textContent('#payoutsErrLine');

// Not Manual: the panel says so and the dialog repeats it.
overview = { ...overview, scheduleInterval: 'daily', scheduleIsManual: false };
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => !document.getElementById('payoutsScheduleNote').hidden, null, { timeout: 8000 });
const scheduleNote = await page.textContent('#payoutsScheduleNote');

// An unread balance, or nothing safe, offers no button.
overview = { known: false, availableCents: null, owedToBuildersCents: null, cushionCents: null, safeCents: 0, scheduleInterval: 'manual', scheduleIsManual: true, bankLast4: '6789' };
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => /could not be read/.test(document.getElementById('payoutsStatusLine').textContent), null, { timeout: 8000 });
const disabledWhenUnknown = await page.locator('#payoutsPayBtn').isDisabled();
overview = { ...overview, known: true, availableCents: 3000, owedToBuildersCents: 1000, cushionCents: 5000, safeCents: 0 };
await page.click('#payoutsRefreshBtn');
await page.waitForFunction(() => /Safe to pay out: \$0\.00/.test(document.getElementById('payoutsStatusLine').textContent), null, { timeout: 8000 });
const disabledWhenZero = await page.locator('#payoutsPayBtn').isDisabled();
console.log('409 line:', conflict, '; schedule note:', scheduleNote, '; disabled when unknown / zero (should be true, true):', disabledWhenUnknown, disabledWhenZero);

const pass = /\$1,500\.00/.test(figures) && /\$400\.00/.test(figures) && /\$50\.00/.test(figures) && /\$1,050\.00/.test(figures) && /ending 6789/.test(figures)
  && /Sales tax collected, not yet due to the state[^$]*\$94\.20/.test(figures) // #5636: shown, and the safe figure above is not reduced by it
  && noteHiddenWhenManual && enabled
  && /\$1,050\.00/.test(dialogText) && /ending 6789/.test(dialogText) && /\$400\.00/.test(dialogText)
  && postsAfterCancel === 0 && posts.length === 2 && posts[0].expectedCents === 105000 && /\$1,050\.00 is on its way/.test(result)
  && /Nothing was paid out/.test(conflict) && /daily/.test(scheduleNote) && /Manual/.test(scheduleNote)
  && disabledWhenUnknown && disabledWhenZero && heldOk && feesOk && frontedOk && heldEmptyOk && heldFailOk && returnOk && errors.length === 0;
await finish(browser, { pass, label: '#5098: the admin Payouts panel shows the figures, confirms the amount and bank, and refuses to offer a payout it cannot stand behind', errors });
