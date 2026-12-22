// #5185: a business can be the seller. "Who is being paid?" opens the form with a business step first; the person
// who represents it is asked next; the request that goes out carries entityType company, the company and the representative.
import { launchPage, chooseIdentity, openPayoutsLeaf, finish } from './helpers.mjs';

const LABEL = 'Payouts Business Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

let posted = null;
await page.route('**/api/sellers/me/stripe-account*', async (route) => {
  if (route.request().method() === 'POST') {
    posted = JSON.parse(route.request().postData() || '{}');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: true, connected: true, status: 'pending', requirementsCurrentlyDue: [] }) });
    return;
  }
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
const next = () => leaf.locator('button', { hasText: 'Next' }).click();
const inView = async (text) => leaf.locator('button', { hasText: text }).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.top >= 0 && r.bottom <= window.innerHeight;
});

// The person is the default: today's first step shows, with the choice above it.
const defaultStep = await leaf.locator('label', { hasText: 'First name' }).locator('input').isVisible();
console.log('a person is the default and its first step shows (should be true):', defaultStep);

await leaf.locator('button', { hasText: 'A business' }).click();
const businessStep = await shown.locator('label', { hasText: 'Legal name' }).locator('input').first().isVisible();
console.log('choosing a business opens the business step first (should be true):', businessStep);

// Validated on the step that holds it, in the label's own words.
await next();
const blank = ((await leaf.locator('.payout-form .error').first().textContent().catch(() => '')) || '').trim();
console.log('Next on a blank business step names the missing field (should be true):', /^Legal name is required\.$/.test(blank), blank);

if (process.env.STILLS_DIR) await page.screenshot({ path: `${process.env.STILLS_DIR}/payouts-business-first.png` });
const structureOptions = await shown.locator('label', { hasText: 'Business structure' }).locator('option').allTextContents();
const noSoleProp = !structureOptions.some((o) => /sole proprietor/i.test(o)) && structureOptions.length > 3;
console.log('the structure list has no sole proprietorship, which would invite a full SSN into the EIN field (should be true):', noSoleProp, JSON.stringify(structureOptions));
await fill('Legal name', 'Runbot LLC');
await shown.locator('label', { hasText: 'Business structure' }).locator('select').selectOption('single_member_llc');
await fill('EIN', '12-345');
await fill('Business phone number', '2065550101');
await fill('Street address', '1 Company Way');
await fill('City', 'SeaTac');
await shown.locator('label', { hasText: 'State' }).locator('input').fill('WA');
await shown.locator('label', { hasText: 'ZIP code' }).locator('input').fill('98188');
await next();
const shortEin = ((await leaf.locator('.payout-form .error').first().textContent().catch(() => '')) || '').trim();
console.log('an EIN that is not 9 digits is refused on this step (should be true):', /must be 9 digits/.test(shortEin), shortEin);
await fill('EIN', '12-3456789');
await next();

const repHeading = ((await leaf.locator('.payout-step:not([hidden]) .payout-step-title').first().textContent()) || '').trim();
console.log('the next step is the representative of the business (should be true):', /representative/.test(repHeading), repHeading);
for (const [label, value] of [['First name', 'Ada'], ['Last name', 'Owner'], ['Month', '6'], ['Day', '12'], ['Year', '1990'], ['SSN (last 4 digits)', '1234']]) await fill(label, value);
await fill('Phone number', '2065550100');
await next();
const roleMissing = ((await leaf.locator('.payout-form .error').first().textContent().catch(() => '')) || '').trim();
console.log('a business needs the role of the person representing it (should be true):', /role/.test(roleMissing), roleMissing);
await fill('Your role', 'Owner');
await next();

for (const [label, value] of [['Street address', '2 Home St'], ['City', 'Seattle']]) await fill(label, value);
await shown.locator('label', { hasText: 'State' }).locator('input').fill('WA');
await shown.locator('label', { hasText: 'ZIP code' }).locator('input').fill('98101');
await fill('What will you sell? (optional)', 'Handmade ceramic mugs'); // #5494
await fill('Bank routing number', '110000000');
await fill('Bank account number', '000123456789');
const bankHeading = (await leaf.locator('.payout-step:not([hidden])').innerText()).includes("The business's bank");
const submitInView = await inView('Set up payout account') && await leaf.locator('.payout-who').isHidden();
console.log("the bank step says it is the business's bank, fits the phone screen and no longer shows the who-is-paid choice (should be true, true):", bankHeading, submitInView);
if (process.env.STILLS_DIR) await page.screenshot({ path: `${process.env.STILLS_DIR}/payouts-business-last.png` });
await leaf.locator('button', { hasText: 'Set up payout account' }).click();
await page.waitForFunction(() => true);
await page.waitForTimeout(500);

const body = posted || {};
const bodyOk = body.entityType === 'company'
  && body.company?.legalName === 'Runbot LLC' && body.company?.structure === 'single_member_llc'
  && body.company?.taxId === '12-3456789' && body.company?.addressCountry === 'US' && body.company?.phone === '2065550101'
  && body.individual?.firstName === 'Ada' && body.individual?.title === 'Owner' && body.individual?.addressLine1 === '2 Home St'
  && body.individual?.isOwner === undefined && body.externalAccount?.routingNumber === '110000000'
  && body.productDescription === 'Handmade ceramic mugs';
console.log('the request carries entityType company, the company and the representative (should be true):', bodyOk, JSON.stringify(Object.keys(body)));

const pass = noSoleProp && defaultStep && businessStep && /^Legal name is required\.$/.test(blank) && /must be 9 digits/.test(shortEin)
  && /representative/.test(repHeading) && /role/.test(roleMissing) && bankHeading && submitInView && bodyOk && errors.length === 0;
await finish(browser, { pass, label: '#5185: a business can be chosen in the payout form and goes out as a company', errors });
