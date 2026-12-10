// #5160 (revised rule): a priced product whose seller has no payouts is "not on sale yet", and My products says so wherever the
// seller sees it: the row carries "Not on sale yet." with the one tap to Payouts, and one line at the top counts them. The e2e Worker
// runs with the rule off, so the server's mark (notOnSale) is added to the saved product's answer here; the mark itself and the
// list that carries it are tested in worker/not-on-sale-yet.test.js. A free product is never marked.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Not On Sale Tester';
const PRICED = 'Waiting Product';
const FREE = 'Free Product';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
let markNext = false;
await page.route(/\/api\/catalog$/, async (route) => {
  if (route.request().method() !== 'POST' || !markNext) { await route.continue(); return; }
  const response = await route.fetch();
  const body = await response.json();
  await route.fulfill({ response, json: { ...body, template: { ...body.template, notOnSale: true } } });
});

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);

async function addProduct(name, price) {
  await openAddProductLeaf(page);
  await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
  await page.fill('#upload-name', name);
  await page.fill('#upload-price', price);
  await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  await page.click('#upload-submit-btn');
  await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 60000 });
  await page.waitForTimeout(500);
}

await addProduct(FREE, '0');
const noLineYet = (await page.locator('.seller-waiting-line').count()) === 0;
markNext = true;
await addProduct(PRICED, '8');
markNext = false;

const rowOf = (name) => page.locator('.seller-row').filter({ hasText: name });
await rowOf(PRICED).waitFor({ timeout: 10000 });
const pricedRow = (await rowOf(PRICED).locator('.seller-row-not-on-sale').innerText()).trim();
const freeRowHasNone = (await rowOf(FREE).locator('.seller-row-not-on-sale').count()) === 0;
const line = (await page.locator('.seller-waiting-line').innerText()).trim();
console.log({ noLineYet, pricedRow, freeRowHasNone, line });

// The tap opens Payouts and does not open or close the row.
const expandedBefore = await rowOf(PRICED).evaluate((el) => el.classList.contains('expanded'));
await rowOf(PRICED).getByRole('button', { name: 'Set up payouts' }).click();
await page.waitForSelector('#bud-leaf-payouts', { timeout: 10000 });
const expandedAfter = await rowOf(PRICED).evaluate((el) => el.classList.contains('expanded')).catch(() => expandedBefore);

const pass = noLineYet && pricedRow === 'Not on sale yet. Set up payouts' && freeRowHasNone && line === '1 product is waiting for payouts. Set up payouts'
  && expandedBefore === expandedAfter && errors.length === 0;
await finish(browser, { pass, label: '#5160: My products labels a not-on-sale product, counts them, and links to Payouts', errors });
