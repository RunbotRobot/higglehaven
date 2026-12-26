// #5135: the seller's switch for digital products under the card minimum bought on a tab lives in Sell's Storefront leaf. It is shown only while
// the server says tabs are available (GET /api/sellers/me: tabsAvailable), says what it means with the server's write-off days, sends the
// choice, and puts the box back with a message if the server refuses.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Storefront Tab Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let tabsAvailable = true;
let acceptsTab = true;
let refuse = false;
const patches = [];
await page.route('**/api/sellers/me', async (route) => {
  if (route.request().method() !== 'GET') { await route.continue(); return; }
  const real = await route.fetch();
  const body = await real.json();
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ seller: { ...body.seller, acceptsTab, tabsAvailable } }) });
});
await page.route('**/api/sellers/me/tab', async (route) => {
  patches.push(JSON.parse(route.request().postData() || '{}'));
  if (refuse) {
    await route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'Too many changes. Try again in a minute.' }) });
    return;
  }
  acceptsTab = patches.at(-1).acceptsTab;
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ seller: { acceptsTab } }) });
});

async function openStorefront() {
  const expanded = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!expanded) await openAccountMenu(page);
  await page.click('#bud-petal-sell-storefront');
  await page.waitForSelector('#bud-leaf-storefront', { timeout: 5000 });
  await page.waitForTimeout(800);
}
const leaf = page.locator('#bud-leaf-storefront');

// Off by the server: no switch at all.
tabsAvailable = false;
await openStorefront();
const hiddenWhenOff = (await leaf.locator('input[type="checkbox"]').count()) === 0;
console.log('no switch while tabs are not available (should be true):', hiddenWhenOff);
await page.click('#bud-leaf-storefront .bud-leaf-close, #bud-leaf-storefront [aria-label="Close"]').catch(() => {});
await page.waitForTimeout(400);

// On: the switch, checked, with the server's days in its sentence.
tabsAvailable = true;
await openStorefront();
const box = leaf.locator('input[type="checkbox"]').first();
const shown = await box.isVisible();
const checked = await box.isChecked();
const text = (await leaf.innerText());
console.log('the switch shows, on by default (should be true, true):', shown, checked);
const wording = /Let shoppers buy my digital products under \$0\.50 on a tab/.test(text) && /You are paid when the shopper's tab is charged\./.test(text) && !/days|did not happen/.test(text);
console.log('it says what it means, with no deadline (should be true):', wording);
if (process.env.STILLS_DIR) await page.screenshot({ path: `${process.env.STILLS_DIR}/storefront-tab.png` });

// Turning it off sends the choice.
await box.uncheck();
await page.waitForTimeout(500);
const sentOff = patches.length === 1 && patches[0].acceptsTab === false && !(await box.isChecked());
console.log('turning it off sends acceptsTab false and stays off (should be true):', sentOff);

// A refusal puts it back and says why.
refuse = true;
await box.check();
await page.waitForTimeout(600);
const reverted = !(await box.isChecked());
const refusal = /Too many changes/.test(await leaf.innerText());
console.log('a refusal puts the box back and says why (should be true, true):', reverted, refusal);

// The refusal above is made on purpose; the browser logs its 429 as a failed resource.
errors.splice(0, errors.length, ...errors.filter((e) => !/status of 429/.test(e)));
const pass = hiddenWhenOff && shown && checked && wording && sentOff && reverted && refusal && errors.length === 0;
await finish(browser, { pass, label: '#5135: the Storefront leaf has the seller\'s tab switch, shown only while tabs are available', errors });
