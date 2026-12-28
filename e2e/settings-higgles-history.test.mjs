// #5912: Settings > Build > Higgles and auctions lists every change to the higgle balance. A builder with none is told plainly
// that the list starts now; with lines (stubbed here so a second page exists) each reads what changed, the signed amount and the
// balance after, and Show more keeps a keyboard user's place.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Higgles History List Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function openBuildSettings() {
  await openAccountMenu(page);
  await page.click('#settings-btn');
  await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
  await page.click('.settings-tab-btn[data-section="build"]');
  await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
  return page.locator('.higgles-history-field');
}

let field = await openBuildSettings();
await field.waitFor({ timeout: 60000 });
await page.waitForFunction(() => document.querySelector('.higgles-history-field')?.textContent.includes('Nothing yet.'), null, { timeout: 60000 });
const emptyText = await field.textContent();
console.log('Empty history says:', emptyText);

await page.click('#settings-close-btn');
await page.waitForSelector('#settings-modal.visible', { state: 'hidden', timeout: 5000 });
const line = (n, kind, delta, after) => ({ changeId: n, createdAt: '2026-12-28T10:00:00.000Z', deltaUnits: delta, deltaCents: Math.trunc(delta / 1e6), balanceAfterCents: after, balanceAfterUnits: 0, kind, productName: kind === 'sale' ? `Stub ${n}` : null });
await page.route('**/api/builders/me/higgles-history*', (route) => {
  const second = new URL(route.request().url()).searchParams.get('cursor');
  route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(second
      ? { changes: [line(2, 'redemption', -100000000, 5)], nextCursor: null }
      : { changes: [line(4, 'sale', 5000000, 105), line(3, 'admin_grant', 100000000, 100)], nextCursor: '3' }),
  });
});
field = await openBuildSettings();
await page.waitForFunction(() => document.querySelectorAll('.higgles-history-list li').length === 2, null, { timeout: 10000 });
const firstLine = await field.locator('.higgles-history-list li').first().textContent();
console.log('First line says:', firstLine);
await field.locator('.higgles-history-more').click();
await page.waitForFunction(() => document.querySelectorAll('.higgles-history-list li').length === 3, null, { timeout: 10000 });
const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
const said = await page.locator('.higgles-history-field [role="status"]').last().innerText();
console.log('After Show more, focus is on:', focused, '| said:', said);

const pass = emptyText.includes('Nothing yet.')
  && firstLine.includes('Sale of Stub 4') && firstLine.includes('+$0.05') && firstLine.includes('balance $1.05')
  && /^Cashed out: -\$1\.00/.test(focused) && said.includes('1 more shown.')
  && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: 'Settings > Build lists every change to the higgle balance, and says plainly when there is none yet (#5912)', errors });
