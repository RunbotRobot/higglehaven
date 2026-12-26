// #5812 (leaf 6 of #5795, slice b2): with the price model on, the upload wizard draws two price fields, "Price in the world (by card)" and
// "Price by bank"; typing one fills the other, and the line under them says what the seller receives (97% of the bank price). The e2e Worker runs
// with the model off, so the public answer is switched on for the page here, the same body with the one field changed (the arithmetic itself is
// src/catalog/twoPrices.test.js and worker/bank-price-save.test.js).
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const LABEL = 'Two Price Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.route('**/api/basket-config', async (route) => {
  const response = await route.fetch();
  const body = await response.json();
  await route.fulfill({ response, json: { ...body, bankPriceModel: true } });
});

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.waitForSelector('#upload-price-bank', { timeout: 8000 });

const labelText = async (selector) => (await page.locator(selector).locator('xpath=ancestor::label[1]').textContent()).replace(/\s+/g, ' ').trim();
const cardLabel = await labelText('#upload-price');
const bankLabel = await labelText('#upload-price-bank');
console.log('labels:', cardLabel, '|', bankLabel);
const line = () => page.locator('#upload-price-receives');

// Typing the price in the world fills the bank price.
await page.fill('#upload-price', '20.00');
await page.waitForFunction(() => document.getElementById('upload-price-bank').value === '19.31', null, { timeout: 5000 });
await page.waitForFunction(() => document.getElementById('upload-price-receives').textContent.includes('You receive $18.73'), null, { timeout: 5000 });
const afterCard = (await line().textContent()).trim();
console.log('after typing the price in the world:', afterCard);

// Typing the bank price fills the price in the world.
await page.fill('#upload-price-bank', '20.00');
await page.waitForFunction(() => document.getElementById('upload-price').value === '20.70', null, { timeout: 5000 });
await page.waitForFunction(() => document.getElementById('upload-price-receives').textContent.includes('You receive $19.40,'), null, { timeout: 5000 });
const afterBank = (await line().textContent()).trim();
console.log('after typing the bank price:', afterBank);

// A blank field empties the other and says nothing.
await page.fill('#upload-price-bank', '');
await page.waitForFunction(() => document.getElementById('upload-price').value === '', null, { timeout: 5000 });
const emptied = !(await line().isVisible());

const pass = cardLabel.startsWith('Price in the world (by card)') && bankLabel.startsWith('Price by bank')
  && afterCard.includes('which is 97% of the bank price, however the shopper pays') && afterBank === 'You receive $19.40, which is 97% of the bank price, however the shopper pays.'
  && emptied && errors.length === 0;
await finish(browser, {
  pass,
  label: '#5812: two price fields in the upload wizard, typing one fills the other, and the line says what the seller receives',
  errors,
});
