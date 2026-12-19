// #5142 (part of #5126): the line under the Add a product price that says what the seller receives. It shows the server's
// figures once the typing stops, hides for a price that says nothing, and is never drawn while the payment switch is off:
// the real server (switch off, as on the live site) answers "not shown" once and is not asked again. 390x844.
// The switch-on half stubs the one route, the way e2e/checkout-pay-by-bank.test.mjs stubs its server answers; the route's own
// figures are held to the checkout in worker/seller-receives.test.js.
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const LABEL = 'Seller Receives Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.click('#seller-close-btn');
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const line = () => page.evaluate(() => {
  const el = document.getElementById('upload-price-receives');
  const input = document.getElementById('upload-price');
  const box = el.getBoundingClientRect();
  return { hidden: el.hidden, text: el.textContent, describes: (input.getAttribute('aria-describedby') || '').split(' ').includes(el.id), right: box.right, width: window.innerWidth };
});
const typePrice = async (text) => { await page.fill('#upload-price', text); await page.waitForTimeout(900); };

// 1. The switch on (stubbed answer): the sentence, with the figures the server gave.
let asked = [];
const QUOTES = { 1000: { shown: true, priceCents: 1000, cardChargeCents: 59, netPriceCents: 941, commissionCents: 28, commissionPercent: 3, receiveCents: 913 } };
await page.route('**/api/seller-receives*', async (route) => {
  const cents = Number(new URL(route.request().url()).searchParams.get('priceCents'));
  asked.push(cents);
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(QUOTES[cents] || { shown: true, priceCents: cents, cardChargeCents: 0, netPriceCents: cents, commissionCents: 0, commissionPercent: 3, receiveCents: cents }) });
});
const before = await line();
check(before.hidden && before.text === '' && before.describes, `nothing is said before a price is typed, and the field is described by the line (${JSON.stringify(before)})`);
await typePrice('10');
const shown = await line();
const EXPECTED = "You receive $9.13 when this is bought on its own at $10.00. The card companies' charge on that payment is $0.59, which a shopper who pays by bank does not pay. Of the other $9.41, 3% goes to three equal partners: the builder whose lándlet it came from, higglehaven, and the bank that moves the money.";
console.log('with the switch on:', JSON.stringify(shown), '| asked for:', JSON.stringify(asked));
check(!shown.hidden && shown.text === EXPECTED, `the line says the server's figures (${shown.text})`);
check(shown.right <= shown.width, `the line stays inside the screen (${shown.right} of ${shown.width})`);
check(asked.length === 1 && asked[0] === 1000, `asked once, for the price as typed (${JSON.stringify(asked)})`);
if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/seller-receives-line.png` });
await typePrice('0');
const free = await line();
check(free.hidden && free.text === '', `a free product says nothing (${JSON.stringify(free)})`);
await typePrice('abc');
check((await line()).hidden, 'what is not a price says nothing');

// 2. The real server, with the payment switch off as it is on the live site: nothing is drawn, and it is asked only once.
await page.unrouteAll({ behavior: 'ignoreErrors' });
const real = [];
page.on('request', (request) => { if (request.url().includes('/api/seller-receives')) real.push(request.url()); });
await typePrice('10');
const off = await line();
await typePrice('12');
await typePrice('15');
const stillOff = await line();
console.log('with the switch off:', JSON.stringify(off), '| requests to the real server (should be 1):', real.length);
check(off.hidden && off.text === '' && stillOff.hidden, 'with the switch off no line is drawn');
check(real.length === 1, `the real server is asked once and not again (${real.length})`);

await finish(browser, { pass: pass && errors.length === 0, label: '#5142: the seller\'s "you receive" line shows the server\'s figures with the switch on and nothing with it off', errors });
