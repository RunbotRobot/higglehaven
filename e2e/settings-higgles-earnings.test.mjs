// #4709: Settings > Build > Higgles and auctions lists where a builder's higgles came from. A builder who has been granted
// higgles (the same admin escape hatch redeem-higgles-settings.test.mjs uses) sees one line for it, with the amount, the
// day and where it came from; a builder with nothing yet is told plainly, in the same place.
import { launchPage, chooseIdentity, claimLandlet, grantLandCapHeadroomAsAdmin, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Higgles Earnings List Tester';
const GRANT_CENTS = 4200;

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

const { builders } = await page.evaluate(async () => (await fetch('/api/builders')).json());
const builder = builders.find((b) => b.label === LABEL);

async function openBuildSettings() {
  await openAccountMenu(page);
  await page.click('#settings-btn');
  await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
  await page.click('.settings-tab-btn[data-section="build"]');
  await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
  return page.locator('.higgles-earnings-field');
}

// Before anything is earned: a plain sentence, not an empty box.
let field = await openBuildSettings();
await field.waitFor({ timeout: 60000 });
await page.waitForFunction(() => document.querySelector('.higgles-earnings-field')?.textContent.includes('Nothing yet.'), null, { timeout: 60000 });
const emptyText = await field.textContent();
console.log('Empty list says:', emptyText);

// After a grant: the line, with its amount and source.
await grantLandCapHeadroomAsAdmin(builder.builderId, GRANT_CENTS); // the grant that writes an earnings event (higgles-grants only tops up the balance)
await page.click('#settings-close-btn');
await page.waitForSelector('#settings-modal.visible', { state: 'hidden', timeout: 5000 });
field = await openBuildSettings();
try {
  await page.waitForFunction(() => document.querySelector('.higgles-earnings-list li'), null, { timeout: 30000 });
} catch (error) {
  console.log('No line appeared. The field reads:', await page.locator('.higgles-earnings-field').allTextContents());
  throw error;
}
const lineText = await field.locator('.higgles-earnings-list li').first().textContent();
console.log('First line says:', lineText);

// #4750: Show more keeps a keyboard user's place. The server's pages are stubbed so a second page exists.
await page.click('#settings-close-btn');
await page.waitForSelector('#settings-modal.visible', { state: 'hidden', timeout: 5000 });
const ev = (n) => ({ source: 'sale', productName: `Stub ${n}`, amountCents: 100, createdAt: '2026-11-01T00:00:00.000Z' });
await page.route('**/api/builders/me/higgles-earnings*', (route) => {
  const url = new URL(route.request().url());
  const second = url.searchParams.get('cursor') === 'c2';
  route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ earnings: second ? [ev(3), ev(4)] : [ev(1), ev(2)], nextCursor: second ? null : 'c2', holds: [] }),
  });
});
field = await openBuildSettings();
await field.locator('.higgles-earnings-more').click();
await page.waitForFunction(() => document.querySelectorAll('.higgles-earnings-list li').length === 4, null, { timeout: 10000 });
const moreFocus = await page.evaluate(() => document.activeElement?.textContent ?? '');
const moreSaid = await page.locator('.higgles-earnings-field [role="status"]').last().innerText();
console.log('After Show more, focus is on:', moreFocus, '| said:', moreSaid);

const pass = /Stub 3/.test(moreFocus) && moreSaid.includes('2 more shown.') && emptyText.includes('Nothing yet.')
  && lineText.includes('Added by higglehaven') && lineText.includes(`$${(GRANT_CENTS / 100).toFixed(2)}`)
  && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: 'Settings > Build lists where the higgles came from, and says plainly when there is nothing yet (#4709)', errors });
