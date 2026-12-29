// #5910 (leaf 7): the builder's Redeem screen names the payment provider's charge, in dollars, before anything is sent, asks for a
// confirmation that repeats it, and sends the figure it showed (expectedChargeCents). Stripe isn't configured on this dev server, so the
// GET and the POST of /api/builders/me/redeem are faked here; the server's own arithmetic is held by worker/builder-redemption-charge.test.js
// and the faked-Stripe walk. What this covers is the page: the $50.00 worked example, charge $2.38, $47.62 sent.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Redeem Charge Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

let posted = null;
await page.route('**/api/builders/me/redeem', async (route) => {
  if (route.request().method() === 'POST') {
    posted = route.request().postDataJSON();
    return route.fulfill({ json: { redeemedCents: 5000, chargeCents: 238, sentCents: 4762, stripePayoutId: 'po_fake' } });
  }
  const real = await route.fetch();
  const body = await real.json();
  return route.fulfill({ response: real, json: { ...body, status: 'complete', availableCents: 5000, redemptionChargeCents: 238, pendingRedemption: null } });
});

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');
await page.waitForSelector('.redeem-charge-note', { state: 'attached', timeout: 60000 });
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));

const note = (await page.locator('.redeem-charge-note').textContent()).trim();
await page.getByRole('button', { name: 'Redeem', exact: true }).click();
const dialog = page.locator('#confirm-modal');
await dialog.waitFor({ timeout: 5000 });
const dialogText = await dialog.textContent();
await dialog.getByRole('button', { name: 'Redeem $47.62' }).click();
await page.waitForFunction(() => document.body.textContent.includes('was sent to your bank'), null, { timeout: 5000 });
const after = await page.evaluate(() => document.body.textContent);

console.log('Line:', note); 
console.log('Posted:', JSON.stringify(posted));
const pass = note === 'The payment provider charges $2.38 to send this payout, so $47.62 is sent to your bank.'
  && dialogText.includes('$47.62') && dialogText.includes('$50.00')
  && posted && posted.expectedChargeCents === 238
  && /charged .*2\.38.* was sent to your bank/.test(after) === true
  && errors.filter((e) => !e.includes('Failed to load resource')).length === 0;
await finish(browser, { pass, label: "Redeem names the payment provider's charge, confirms it and sends the figure shown (#5910)", errors });
