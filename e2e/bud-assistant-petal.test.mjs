// #5300: the open flower's sixth petal is the Assistant: one tap opens the assistant window, the same in Shop, Build and Sell; the petal
// stays out (marked busy) until the window is up and then the flower folds; it is named by its word, and it carries the head's mark
// while an assistant's reply waits (the attribute the mark is drawn from).
import { launchPage, chooseIdentity, claimLandlet, goToMode, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'AssistantPetal';
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function tapAssistantPetal(where) {
  await openAccountMenu(page);
  await page.waitForTimeout(800);
  const petal = page.locator('#bud-modes [data-petal="assistant"]');
  check((await petal.count()) === 1, `${where}: the flower has one Assistant petal`);
  check((await petal.getAttribute('aria-label')) === null && (await petal.textContent()).trim() === 'Assistant', `${where}: it is named by its word`);
  await petal.click();
  await page.waitForSelector('#assistant-chat-panel:not([hidden])', { timeout: 8000 }).catch(() => {});
  const open = await page.locator('#assistant-chat-panel').isVisible();
  check(open, `${where}: one tap opens the assistant window`);
  await page.waitForFunction(() => !document.getElementById('account-menu-panel').classList.contains('expanded'), null, { timeout: 5000 }).catch(() => {});
  check(await page.evaluate(() => !document.getElementById('account-menu-panel').classList.contains('expanded')), `${where}: the flower folds once the window is up`);
  check(await page.evaluate(() => document.querySelector('#bud-modes [data-petal="assistant"]')?.getAttribute('aria-busy') === null), `${where}: the petal is no longer busy`);
  // Close the window again so the next mode starts clean.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
}

await tapAssistantPetal('Build');
await goToMode(page, 'shop');
await tapAssistantPetal('Shop');
await goToMode(page, 'sell', { openProducts: false });
await tapAssistantPetal('Sell');

await finish(browser, { pass, label: '#5300: the Assistant petal opens the assistant window in every mode', errors });
