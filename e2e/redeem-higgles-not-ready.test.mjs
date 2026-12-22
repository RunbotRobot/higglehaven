// #5492 (parity with the seller leaf's Cash out): a builder whose payout account is not ready is not offered a Redeem button that
// can only be refused. The balance shows, with one line saying it is paid out once the account is set up.
import { launchPage, chooseIdentity, claimLandlet, grantHigglesAsAdmin, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Redeem Not Ready Tester';
const GRANT_CENTS = 1700;
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

const { builders } = await page.evaluate(async () => (await fetch('/api/builders')).json());
await grantHigglesAsAdmin(builders.find((b) => b.label === LABEL).builderId, GRANT_CENTS);

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');
await page.waitForFunction(
  () => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('Redeem higgles') && f.textContent.includes('Available to redeem')),
  null, { timeout: 60000 },
);
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
const text = await page.locator('.settings-higgles-fold').textContent();
const redeemVisible = await page.getByRole('button', { name: 'Redeem', exact: true }).isVisible();
console.log('Redeem button visible (should be false):', redeemVisible);
const pass = !redeemVisible && text.includes('$17.00') && text.includes('This is paid out once your payout account is set up.');
await finish(browser, { pass, label: '#5492: no Redeem button for a payout account that is not ready; a line says it is paid once set up', errors });
