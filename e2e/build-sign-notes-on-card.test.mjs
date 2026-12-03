// #5025: a sign's notes are one tap from its card. At 390x844 in Build: an item that is not a sign has no Notes
// button; mark it as a sign (More > Community sign) and a Notes button is drawn in the card's action row, outside More;
// tapping it opens the list of notes, the same list as More > Sign Manage.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Sign Notes Card';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(210, 400);
await page.waitForTimeout(800);

const notesVisible = () => page.evaluate(() => {
  const el = document.getElementById('item-card-notes-btn');
  return !!el && !el.hidden && el.offsetParent !== null && !el.closest('#item-card-more');
});
const beforeSign = await notesVisible();

await page.click('#item-card-more-btn');
await page.click('#toggle-community-sign');
await page.waitForFunction(() => document.getElementById('toggle-community-sign')?.textContent.includes('Manage'), null, { timeout: 10000 });
await page.waitForTimeout(300);
const afterSign = await notesVisible();

// #5025 slice 2: the button says how many notes the sign holds (none yet here).
const countText = await page.waitForFunction(() => document.getElementById('item-card-notes-btn')?.dataset.count !== undefined, null, { timeout: 15000 }).then(() => page.getAttribute('#item-card-notes-btn', 'aria-label')).catch(() => '');
console.log('Notes button carries the count (should be Notes, 0):', countText?.trim());
// #5026 leaf c: Build writes the sign's notes on the item (a placeholder line while there are none), and takes it off again.
const panelsAsSign = await page.waitForFunction(() => window.__testSelectedSignPanels?.() === 1, null, { timeout: 15000 }).then(() => 1).catch(() => window.__testSelectedSignPanels?.());
await page.click('#item-card-notes-btn');
await page.waitForSelector('#sign-posts-modal.visible', { timeout: 10000 }).catch(() => {});
const modalOpen = await page.evaluate(() => !!document.querySelector('#sign-posts-modal.visible'));
console.log('Notes drawn before it is a sign / after / modal open after a tap:', beforeSign, afterSign, modalOpen);

const pass = !beforeSign && afterSign && modalOpen && countText?.trim() === 'Notes, 0' && panelsAsSign === 1 && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: '#5025: Notes on a sign\'s card opens its notes without More', errors });
