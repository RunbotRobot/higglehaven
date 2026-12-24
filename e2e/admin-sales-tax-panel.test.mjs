// #5117 (Washington sales tax 9/9): the Admin Dashboard's Sales tax panel. The two reports' own contracts are worker/admin-sales-tax-report.test.js
// and worker/admin-sales-by-state.test.js; this checks the page: it loads when opened, draws the quarter's rows and the two state windows (the
// endpoints answer with worked figures here, so the drawing is read with real-looking data), offers a CSV for each, and says so on a failure.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const adminCookie = await ensureAdminSession();
const [, adminToken] = adminCookie.split('=');

const anon = await fetch(`${BASE_URL}/api/auth/admin-sales-tax-report`);
const anonState = await fetch(`${BASE_URL}/api/auth/admin-sales-by-state`);
console.log('signed-out refused on both (401):', anon.status === 401 && anonState.status === 401);

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: adminToken, url: BASE_URL }]);

const taxBody = {
  quarter: '2026Q4', totals: { orders: 3, taxableSalesCents: 6000, taxCollectedCents: 545, refundedOrders: 1, refundedTaxableSalesCents: 2000, taxRefundedCents: 300, netTaxCents: 245 },
  rows: [{ locationCode: 1726, rateBps: 1055, orders: 2, taxableSalesCents: 4000, taxCollectedCents: 317, refundedOrders: 1, refundedTaxableSalesCents: 2000, taxRefundedCents: 300, netTaxCents: 17 },
    { locationCode: 1700, rateBps: 890, orders: 1, taxableSalesCents: 2000, taxCollectedCents: 228, refundedOrders: 0, refundedTaxableSalesCents: 0, taxRefundedCents: 0, netTaxCents: 228 }],
  note: 'Quarters are cut at midnight UTC.',
};
const stateReport = (rows) => ({ rows, totals: { orders: rows.reduce((n, r) => n + r.orders, 0), salesCents: rows.reduce((n, r) => n + r.salesCents, 0), refundedOrders: 0, refundedCents: 0 } });
const stateBody = {
  windows: { calendarYear: { year: 2026 } },
  rolling12Months: stateReport([{ destination: 'WA', kind: 'us', orders: 2, salesCents: 4000, refundedOrders: 0, refundedCents: 0 },
    { destination: 'Unrecognised US state', kind: 'unrecognised', orders: 1, salesCents: 700, refundedOrders: 0, refundedCents: 0, typedValues: ['Wasington'] }]),
  calendarYear: stateReport([]),
  note: 'A free product is not counted.',
};
let failTax = false;
const requested = [];
await page.route('**/api/auth/admin-sales-tax-report**', (route) => {
  requested.push(new URL(route.request().url()).searchParams.get('quarter'));
  return failTax ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Report failed (test)' }) })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...taxBody, quarter: new URL(route.request().url()).searchParams.get('quarter') }) });
});
await page.route('**/api/auth/admin-sales-by-state**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stateBody) }));

await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
console.log('nothing is fetched until the panel is opened (should be 0):', requested.length);
await page.click('button[data-panel="sales-tax"]');
await page.waitForSelector('#salesTaxTableWrap tbody tr', { timeout: 15000 });

const quarters = await page.$$eval('#salesTaxQuarterSelect option', (o) => o.map((x) => x.value));
console.log('the quarter picker offers eight quarters, newest first (should be true):', quarters.length === 8 && /^\d{4}Q[1-4]$/.test(quarters[0]));
const taxCells = await page.$$eval('#salesTaxTableWrap tbody tr', (rows) => rows.map((r) => [...r.cells].map((c) => c.textContent)));
console.log('the tax rows are drawn with a total (should be true):', taxCells.length === 3 && taxCells[0][0] === '1726' && taxCells[0][1] === '10.55%' && taxCells[0][4] === '$3.17' && taxCells[2][0] === 'Total' && taxCells[2][7] === '$2.45');
const stateCells = await page.$$eval('#salesByStateWrap tbody tr', (rows) => rows.map((r) => [...r.cells].map((c) => c.textContent)));
console.log('the state rows are drawn, a typo shown as typed (should be true):', stateCells.length === 3 && stateCells[0][0] === 'WA' && stateCells[0][2] === '$40.00' && stateCells[1][0].includes('Wasington'));
console.log('an empty window says so (should be true):', (await page.textContent('#salesByStateYearWrap')).includes('Nothing in this window'));
console.log('the year heading names the year (should be true):', (await page.textContent('#salesByStateYearHeading')) === 'Calendar year 2026');
const hrefs = await page.$$eval('#salesTaxCsvLink, #salesByStateCsvLink, #salesByStateYearCsvLink', (as) => as.map((a) => a.getAttribute('href')));
console.log('each report has its CSV link (should be true):', hrefs[0].includes(`quarter=${quarters[0]}`) && hrefs[0].endsWith('format=csv') && hrefs[1].includes('admin-sales-by-state') && hrefs[2].includes('window=year'));

await page.selectOption('#salesTaxQuarterSelect', quarters[1]);
await page.waitForFunction((q) => document.getElementById('salesTaxCsvLink').getAttribute('href').includes(`quarter=${q}`), quarters[1], { timeout: 5000 });
console.log('choosing another quarter asks for it (should be true):', requested.at(-1) === quarters[1]);

failTax = true;
await page.click('#salesTaxRefreshBtn');
await page.waitForFunction(() => !document.getElementById('salesTaxErrLine').hidden, null, { timeout: 5000 });
console.log('a failure is said, in words (should be true):', (await page.textContent('#salesTaxErrLine')).includes('Report failed (test)') && (await page.textContent('#salesTaxStatusLine')) === 'Failed to load.');

// #5617: "Ask the state now". The route is answered here (this file never asks the state's own service): an answer, then none.
let stateAnswer = { address: { line1: '416 Sid Snyder Ave SW', city: 'Olympia', postalCode: '98504' }, salesTaxOn: false, answered: true, ms: 212, tries: 1, rateBps: 1000, locationCode: 3403, resultCode: 2 };
await page.route('**/api/auth/admin-sales-tax-state-check', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stateAnswer) }));
await page.click('#salesTaxStateCheckBtn');
await page.waitForFunction(() => /^The state/.test(document.getElementById('salesTaxStateCheckLine').textContent), null, { timeout: 5000 });
const answeredLine = await page.textContent('#salesTaxStateCheckLine');
console.log('the state\'s answer is said in a sentence:', answeredLine);
const answeredOk = answeredLine === 'The state answered in 212 ms: for 416 Sid Snyder Ave SW, Olympia, location code 3403, rate 10.00%. Sales tax is off, so nothing is being charged.';
stateAnswer = { ...stateAnswer, answered: false, ms: 4002, tries: 2, why: 'timeout', rateBps: undefined, locationCode: undefined, resultCode: undefined };
await page.click('#salesTaxStateCheckBtn');
await page.waitForFunction(() => /did not answer/.test(document.getElementById('salesTaxStateCheckLine').textContent), null, { timeout: 5000 });
const silentLine = await page.textContent('#salesTaxStateCheckLine');
console.log('and so is its silence:', silentLine);
const silentOk = silentLine === 'The state did not answer from here: it did not reply within two seconds, tried twice. With sales tax on, a sale to a Washington address would be refused until it answers.';
const anonCheck = await fetch(`${BASE_URL}/api/auth/admin-sales-tax-state-check`);
console.log('signed-out is refused on the check (401):', anonCheck.status === 401);

// A look-only account: the reports are financial and are not shown to it, said in the dashboard's own words, with no request made
// for either; "Ask the state now" stays open to it. (The role is what the page is told; the server's own refusal is unit-tested.)
await page.route('**/api/auth/admin-role', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ role: 'viewer' }) }));
const requestedBefore = requested.length;
await page.reload({ waitUntil: 'networkidle' });
await page.click('button[data-panel="sales-tax"]');
await page.waitForFunction(() => /look-only/.test(document.getElementById('salesTaxStatusLine').textContent), null, { timeout: 15000 });
const viewerLine = (await page.textContent('#salesTaxStatusLine')).trim();
const viewerAsked = requested.length - requestedBefore;
const viewerButton = await page.locator('#salesTaxStateCheckBtn').isEnabled();
console.log('a look-only account is told the reports are not shown to it:', viewerLine, '; report requests made (should be 0):', viewerAsked, '; Ask the state now enabled (should be true):', viewerButton);
const viewerOk = viewerLine === 'Not shown to a look-only account.' && viewerAsked === 0 && viewerButton;

const pass = viewerOk && answeredOk && silentOk && anonCheck.status === 401 && anon.status === 401 && anonState.status === 401 && requested.length >= 2 && quarters.length === 8 && taxCells.length === 3 && stateCells.length === 3;
await finish(browser, { pass, label: 'Admin Sales tax panel (#5117, #5617): both reports draw, each with a CSV link, the quarter can be changed, a failure is said, the state check reads as a sentence', errors });
