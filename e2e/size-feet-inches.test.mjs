// #5276: a person whose units are feet types a product's size as feet and inches and reads it back that way, never as 1.09 ft.
// The upload wizard's size step has two fields per dimension (the lockstep still fills the other two), My Products reads the size
// as "N ft M in", and the Edit size panel splits the stored metres into feet and inches. Metres keep their one field.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, openMyProducts, openAddProductLeaf } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'FeetInchesSeller';
const PRODUCT_NAME = 'Feet Inches Crate';

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.evaluate(() => localStorage.setItem('higglehaven.units', 'ft'));

await openAddProductLeaf(page);
await page.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await page.fill('#upload-name', PRODUCT_NAME);
await page.fill('#upload-price', '5');
await page.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await page.waitForTimeout(300);

const wizard = await page.evaluate(() => ({
  inchesShown: [...document.querySelectorAll('#upload-step-dimensions .length-inches-input')].map((e) => e.isConnected),
  feet: [...document.querySelectorAll('.upload-dimension-input')].map((e) => e.value),
  inches: [...document.querySelectorAll('#upload-step-dimensions .length-inches-input')].map((e) => e.value),
}));
console.log('wizard in feet:', JSON.stringify(wizard));
check(wizard.inchesShown.length === 3 && wizard.inchesShown.every(Boolean), 'each dimension has an inches field in feet units');
check(wizard.feet.every((v) => /^\d+$/.test(v)), `the feet parts are whole numbers (${wizard.feet})`);

// 2 ft 6 in on the width: the other two follow in feet and inches.
await page.fill('.upload-dimension-input[data-axis="x"]', '2');
await page.fill('#upload-step-dimensions .upload-dimension-field[data-axis="x"] .length-inches-input', '6');
await page.waitForTimeout(200);
const after = await page.evaluate(() => ({
  w: [document.querySelector('.upload-dimension-input[data-axis="x"]').value, document.querySelector('.upload-dimension-field[data-axis="x"] .length-inches-input').value],
  d: [document.querySelector('.upload-dimension-input[data-axis="y"]').value, document.querySelector('.upload-dimension-field[data-axis="y"] .length-inches-input').value],
}));
console.log('after typing 2 ft 6 in:', JSON.stringify(after));
check(after.w[0] === '2' && after.w[1] === '6', 'the typed width is left as typed');
check(Number(after.d[0]) + Number(after.d[1]) > 0, 'the depth followed in feet and inches');
await page.click('#upload-submit-btn');
await page.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await page.waitForTimeout(500);

await openMyProducts(page).catch(() => {});
const row = page.locator('.seller-row').filter({ hasText: PRODUCT_NAME });
await row.locator('.seller-row-toggle').click();
await page.waitForTimeout(300);
const dimsText = await row.locator('.seller-row-dims').textContent();
console.log('My Products reads:', dimsText);
check(/^2 ft 6 in × /.test(dimsText) && !/\d\.\d+ ?ft/.test(dimsText) && !/ 12 in/.test(dimsText), `the size reads in feet and inches (${dimsText})`);

await row.locator('.seller-size-toggle').click();
await page.waitForTimeout(200);
const edit = await row.locator('.seller-size-panel').evaluate((el) => ({
  feet: [...el.querySelectorAll('.seller-size-input')].map((e) => e.value),
  inches: [...el.querySelectorAll('.length-inches-input')].map((e) => ({ v: e.value, hidden: e.hidden })),
}));
console.log('Edit size:', JSON.stringify(edit));
check(edit.feet[0] === '2' && edit.inches[0].v === '6' && !edit.inches[0].hidden, 'Edit size splits the width into 2 ft and 6 in');

// Metres keep their one field: the upload and size-edit tests that run in the default units cover it (the inches field is not on the page then).

await finish(browser, { pass, label: 'Sizes in feet and inches (#5276)', errors });
