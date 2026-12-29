// #5910 (leaf 7): before a seller's first sale, the Add a product price step says the payout rule in dollars (a free payout a month at the floor, the
// provider's charge otherwise), from the server's floor, only while the payout switch is on. The answers of /api/sellers/me/payout-now are given here;
// the floor itself is worked out on the server (worker/lib/provider-payout-charges.js).
import { launchPage, chooseIdentity, openAddProductLeaf, finish } from './helpers.mjs';

const LABEL = 'Payout Rule Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.click('#seller-close-btn');

const quote = { available: false, floorCents: 28906, reason: 'Finish setting up payouts first.' };
await page.route('**/api/sellers/me/payout-now', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(quote) }));
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.focus('#upload-price');
await page.waitForFunction(() => document.getElementById('upload-price-payout-rule')?.textContent !== '', null, { timeout: 10000 });
const on = await page.evaluate(() => {
  const el = document.getElementById('upload-price-payout-rule');
  const input = document.getElementById('upload-price');
  return { hidden: el.hidden, text: el.textContent, describes: (input.getAttribute('aria-describedby') || '').split(' ').includes(el.id), right: el.getBoundingClientRect().right, width: window.innerWidth };
});
const onOk = !on.hidden && /paid out once a month, free, when it reaches \$289\.06\./.test(on.text) && on.describes && on.right <= on.width;

console.log({ on });
await finish(browser, { pass: onOk && errors.length === 0, label: '#5910: the price step says the payout rule in dollars while the switch is on', errors });
