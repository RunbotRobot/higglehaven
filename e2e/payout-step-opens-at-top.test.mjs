// #5233: each step of the payout set-up opens at its top. The leaf used to stay scrolled where the last step's Next button
// sat, so the person landed part-way down the new step. Walked on the business path (three steps) and back, at phone size.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payout Step Top Tester3';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 560 } });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });
await page.route('**/api/sellers/me/stripe-account*', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: false, status: 'not_started', requirementsCurrentlyDue: [] }) });
});
await page.route('**/api/sellers/me/payouts', async (route) => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ availableCents: 0, heldCents: 0, nextEligibleAt: null }) });
});
await openPayoutsLeaf(page);
await page.waitForSelector('#bud-leaf-payouts .payout-open', { timeout: 30000 });
await page.locator('#bud-leaf-payouts .payout-open').click();
const leaf = page.locator('#bud-leaf-payouts');
await leaf.locator('.payout-form').waitFor({ state: 'visible', timeout: 5000 });
const shown = leaf.locator('.payout-step:not([hidden])');
const fill = async (label, value) => shown.locator('label', { hasText: label }).locator('input').first().fill(value);

// Scroll whatever scrolls the leaf to its foot, as a person has when they reach Next.
const scrollToFoot = () => page.evaluate(() => {
  let node = document.querySelector('#bud-leaf-payouts .payout-step:not([hidden])').parentElement;
  while (node && node !== document.body) {
    const oy = getComputedStyle(node).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) { node.scrollTop = node.scrollHeight; return true; }
    node = node.parentElement;
  }
  return false;
});
// Where the shown step's top sits against the top of the scrolling panel (null when nothing scrolls).
const stepOffset = () => page.evaluate(() => {
  const step = document.querySelector('#bud-leaf-payouts .payout-step:not([hidden])');
  let node = step.parentElement;
  while (node && node !== document.body) {
    const oy = getComputedStyle(node).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) {
      const atFoot = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      return { offset: step.getBoundingClientRect().top - node.getBoundingClientRect().top, atFoot, pageScroll: window.scrollY };
    }
    node = node.parentElement;
  }
  return null;
});
const opensAtTop = async (name) => {
  const s = await stepOffset();
  const ok = s === null || (s.offset <= 12 && s.offset >= 4); // #5164: it rests a few px below the edge, clear of the fade
  console.log(`${name} opens at its top (should be true):`, ok, JSON.stringify(s));
  return ok && (s === null || s.pageScroll === 0);
};
const next = async () => { await scrollToFoot(); await leaf.locator('button', { hasText: 'Next' }).click(); };

await leaf.locator('button', { hasText: 'A business' }).click();
await fill('Legal name', 'Runbot LLC');
await shown.locator('label', { hasText: 'Business structure' }).locator('select').selectOption('single_member_llc');
await fill('EIN', '12-3456789');
await fill('Business phone number', '2065550101');
await fill('Street address', '1 Company Way');
await fill('City', 'SeaTac');
await shown.locator('label', { hasText: 'State' }).locator('input').fill('WA');
await shown.locator('label', { hasText: 'ZIP code' }).locator('input').fill('98188');
await next();
const second = await opensAtTop('the representative step');
for (const [label, value] of [['First name', 'Ada'], ['Last name', 'Owner'], ['Month', '6'], ['Day', '12'], ['Year', '1990'], ['SSN (last 4 digits)', '1234']]) await fill(label, value);
await fill('Phone number', '2065550100');
await fill('Your role', 'Owner');
await next();
const third = await opensAtTop('the bank step');
await scrollToFoot();
await leaf.locator('button', { hasText: 'Back' }).click();
const back = await opensAtTop('going Back to the representative step');

await finish(browser, { pass: second && third && back && errors.length === 0, label: '#5233: every payout step opens at its top', errors });
