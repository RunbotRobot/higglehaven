// #5267 (owner bug, Build on a phone): Unbundle of a big bundle showed nothing for seconds, the owner tapped around, and a second
// Unbundle for the same bundle answered "Group not found". Now: the products read as unbundled at once, a second tap cannot send a
// second request, a bundle the server says is already gone is simply unbundled (no error), and a real refusal puts the bundle back
// with the client's own sentence (never the server's wording).
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Ungroup Instant Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

async function placeTreeAt(x, y) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(800);
}
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

await placeTreeAt(160, 380);
await placeTreeAt(260, 380);
await page.mouse.click(60, 550);
await page.waitForTimeout(300);
const [posA, posB] = await page.evaluate(() => window.__testProductScreenPositions());
await page.click('#toggle-multiselect');
await page.waitForTimeout(200);
await page.mouse.click(posA.x, posA.y);
await page.waitForTimeout(150);
await page.mouse.click(posB.x, posB.y);
await page.waitForTimeout(300);
await page.click('#group-item');
await page.waitForSelector('#ungroup-item:not([hidden])', { timeout: 10000 });
await page.waitForTimeout(500);

const requests = [];
let mode = 'slow';
await page.route('**/api/instances/ungroup', async (route) => {
  requests.push(mode);
  if (mode === 'slow') { await new Promise((resolve) => setTimeout(resolve, 2500)); await route.continue(); return; }
  if (mode === 'gone') { await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Group not found' }) }); return; }
  await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Internal server error' }) });
});
const statusText = async () => ((await page.locator('#selection-action-status:not([hidden]) #selection-action-status-text').allTextContents())[0] || '').trim();

// 1. Slow server: unbundled at once, and the control is gone, so a second tap cannot send a second request.
await page.click('#ungroup-item');
await page.waitForTimeout(150);
check(await page.locator('#ungroup-item').isHidden(), 'Unbundle is gone the moment it is tapped (the products read as unbundled)');
check(requests.length === 1, `one request while the first is in flight (${requests.length})`);
await page.waitForTimeout(3000);
check(requests.length === 1, `still one request after it finishes (${requests.length})`);
check((await statusText()) === '', `no note after a good unbundle (${await statusText()})`);

// 2. The server says the bundle is already gone: that is success, with no error shown and no server wording.
await page.click('#group-item');
await page.waitForSelector('#ungroup-item:not([hidden])', { timeout: 10000 });
mode = 'gone';
await page.click('#ungroup-item');
await page.waitForTimeout(600);
check(await page.locator('#ungroup-item').isHidden(), 'an already-gone bundle stays unbundled');
check((await statusText()) === '', `no note when the bundle was already gone (${await statusText()})`);

// 3. A real refusal puts the bundle back and says so in the client's own words.
await page.click('#group-item');
await page.waitForSelector('#ungroup-item:not([hidden])', { timeout: 10000 });
mode = 'fail';
await page.click('#ungroup-item');
await page.waitForSelector('#selection-action-status:not([hidden])', { timeout: 5000 });
const refusal = await statusText();
check(/bundled again/.test(refusal) && !/Internal server error|Group not found/.test(refusal), `plain refusal (${refusal})`);
check(await page.locator('#ungroup-item').isVisible(), 'the bundle is back, so Unbundle is offered again');

await finish(browser, { pass: pass && errors.filter((e) => !/status of (500|404)|Could not ungroup selection/.test(e)).length === 0, label: '#5267: Unbundle is instant, cannot be double-fired, and an already-gone bundle is not an error', errors });
