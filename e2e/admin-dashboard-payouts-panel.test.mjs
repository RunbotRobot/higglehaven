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

let overview = { known: true, availableCents: 150000, owedToBuildersCents: 40000, cushionCents: 5000, salesTaxNotYetDueCents: 9420, safeCents: 105000, scheduleInterval: 'manual', scheduleIsManual: true, bankLast4: '6789' };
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

await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="payouts"]');
await page.waitForFunction(() => /Safe to pay out/.test(document.getElementById('payoutsStatusLine').textContent), null, { timeout: 10000 });
const figures = (await page.textContent('#payoutsFigures')).replace(/\s+/g, ' ');
const noteHiddenWhenManual = await page.locator('#payoutsScheduleNote').isHidden();
const enabled = await page.locator('#payoutsPayBtn').isEnabled();
console.log('figures:', figures, '; schedule note hidden when Manual (should be true):', noteHiddenWhenManual, '; Pay out enabled (should be true):', enabled);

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
  && disabledWhenUnknown && disabledWhenZero && errors.length === 0;
await finish(browser, { pass, label: '#5098: the admin Payouts panel shows the figures, confirms the amount and bank, and refuses to offer a payout it cannot stand behind', errors });
