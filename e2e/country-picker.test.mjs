// #5164 note A: where a country is chosen (here, Settings > Addresses; the shipping address at Buy uses the same control) it is a
// picker: a tap opens the whole list, a search box narrows it as the person types, choosing closes it and puts the name on the
// button, the field holds no free text, and Escape puts the list away with focus back on the button.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Country Picker Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="general"]');
await page.waitForSelector('#settings-addresses', { state: 'attached', timeout: 60000 });
await page.evaluate(() => { document.querySelector('.settings-account-fold').open = true; });
await page.waitForSelector('#settings-address-add-btn', { timeout: 30000 });
await page.click('#settings-address-add-btn');

const button = page.locator('#settings-address-form .country-picker-control');
const panel = page.locator('#settings-address-form .country-picker-panel');
const search = page.locator('#settings-address-form .country-picker-search');
const items = page.locator('#settings-address-form .country-picker-list li');
const nativeValue = () => page.$eval('#settings-address-form select', (el) => el.value);

await button.waitFor({ timeout: 10000 });
const startsEmpty = (await button.innerText()) === 'Choose a country' && (await nativeValue()) === '';
const closedAtFirst = await panel.isHidden();

// A tap opens the whole list, with the search box focused.
await button.tap().catch(() => button.click());
await panel.waitFor({ state: 'visible', timeout: 5000 });
const wholeList = (await items.count()) > 50;
// The open panel is as wide as the form's fields, not squeezed beside the trigger (its search box used to clip to "Search co").
const widths = await page.evaluate(() => {
  const panelEl = document.querySelector('#settings-address-form .country-picker-panel');
  const formEl = document.querySelector('#settings-address-form');
  return { panel: panelEl.getBoundingClientRect().width, form: formEl.getBoundingClientRect().width };
});
const panelWide = widths.panel >= widths.form * 0.9;
const searchFocused = await page.evaluate(() => document.activeElement?.classList.contains('country-picker-search'));

// Typing narrows it; choosing closes it and sets the name and the code.
await search.fill('germ');
const narrowed = (await items.allInnerTexts()).join('|');
await items.first().click();
await panel.waitFor({ state: 'hidden', timeout: 5000 });
const chose = (await button.innerText()) === 'Germany' && (await nativeValue()) === 'DE';
const focusBack = await page.evaluate(() => document.activeElement?.classList.contains('country-picker-control'));

// Nothing matching says so; Escape closes with focus back on the button, and the choice stands.
await button.click();
await search.fill('zzz');
const noMatch = await page.locator('#settings-address-form .country-picker-empty').isVisible() && (await items.count()) === 0;
await page.keyboard.press('Escape');
await panel.waitFor({ state: 'hidden', timeout: 5000 });
const escapeKept = (await button.innerText()) === 'Germany' && await page.evaluate(() => document.activeElement?.classList.contains('country-picker-control'));

// A two-letter code typed by someone who knows it works, with the keyboard alone.
await button.click();
await search.fill('us');
await page.keyboard.press('Enter');
await panel.waitFor({ state: 'hidden', timeout: 5000 });
const codeWorks = (await button.innerText()) === 'United States' && (await nativeValue()) === 'US';

console.log({ startsEmpty, closedAtFirst, wholeList, panelWide, widths, searchFocused, narrowed, chose, focusBack, noMatch, escapeKept, codeWorks });
const pass = startsEmpty && closedAtFirst && wholeList && panelWide && searchFocused && narrowed === 'Germany' && chose && focusBack && noMatch && escapeKept && codeWorks && errors.length === 0;
await finish(browser, { pass, label: '#5164: the country picker opens a searchable list and holds no free text', errors });
