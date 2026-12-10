// #5160 slice (a), reworded (revised rule: saving a price is never refused). The upload wizard says the product will be not on sale yet beside the price field once it
// holds a price above 0 and the server says this seller needs payouts to charge (GET /api/sellers/me/payouts
// `payoutsNeededToCharge`); a free price sees nothing (the server rule itself is tested in worker/payouts-to-charge.test.js). The e2e Worker runs with the
// rule off, so the answer is switched on for the page here, the same body with the one field changed.
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Payouts Note Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.route('**/api/sellers/me/payouts', async (route) => {
  if (route.request().method() !== 'GET') { await route.continue(); return; }
  const response = await route.fetch();
  const body = await response.json();
  await route.fulfill({ response, json: { ...body, payoutsNeededToCharge: true } });
});

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });

const note = page.locator('.payouts-to-charge-note').first();
const hiddenAtStart = !(await note.isVisible());

await page.fill('#upload-price', '5');
await note.waitFor({ state: 'visible', timeout: 5000 });
const text = (await note.textContent()).trim();
const hasLink = await note.getByRole('button', { name: 'Set up payouts' }).isVisible();
console.log('note with a price:', text);

await page.fill('#upload-price', '0');
await page.waitForTimeout(300);
const hiddenForFree = !(await note.isVisible());

await page.fill('#upload-price', '');
await page.waitForTimeout(100);
const hintStill = (await page.locator('#upload-price-hint').textContent()).trim();

const pass = hiddenAtStart && hiddenForFree && hasLink &&
  text.includes('saved but not on sale yet') && text.includes('goes on sale by itself once payouts are complete') &&
  hintStill.includes('Enter 0 for a free product') && errors.length === 0;
await finish(browser, {
  pass,
  label: '#5160: the price step says a priced product is not on sale yet without payouts, only for a price above 0',
  errors,
});
