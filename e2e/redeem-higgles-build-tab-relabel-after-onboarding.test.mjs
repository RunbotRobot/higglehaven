// Regression test for #1403: the Settings > Build tab's "Redeem higgles"
// field (#723) builds its submit button's label ("Set up payout account" vs.
// "Update payout account") once, during renderRedeemHigglesField's own
// initial render, gated on redeemStatus.connected as it stood at that
// moment. A first-time "Set up payout account" submit flips connected from
// false to true, but nothing re-evaluated that gate afterward -- the button
// kept reading "Set up payout account" until the Build tab was closed and
// reopened. Same bug class as #1373 (the sibling Sell tab's own Payouts
// field), fixed the same way: a renderSettingsSection() redraw right after
// a successful submit.
//
// Real Stripe is never configured in this test environment (no
// STRIPE_SECRET_KEY in .dev.vars, same limitation
// e2e/redeem-higgles-settings.test.mjs's own comment documents), so
// POST /api/builders/me/stripe-account always 503s before ever flipping
// `connected` for real -- the one piece that needs mocking is the
// stripe-account POST and the redeem GET it feeds (same route.fulfill()
// idiom e2e/seller-stripe-onboarding-refreshes-payouts.test.mjs already
// uses for its own sibling case); everything else under test (the actual
// DOM rebuild behavior) is the real, unmodified app code.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Redeem Higgles Relabel Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

// The real GET starts out correctly "not connected" -- only the POST
// (first-time submit) and every GET *after* it get mocked, so the initial
// render below is exercising the real, un-mocked "nothing set up yet" state.
let connected = false;
await page.route('**/api/builders/me/redeem', async (route) => {
  if (route.request().method() !== 'GET') {
    await route.continue();
    return;
  }
  if (!connected) {
    await route.continue();
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [], availableCents: 0, updatedAt: new Date().toISOString() }),
  });
});
await page.route('**/api/builders/me/stripe-account', async (route) => {
  if (route.request().method() !== 'POST') {
    await route.continue();
    return;
  }
  connected = true;
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ configured: true, connected: true, status: 'complete', requirementsCurrentlyDue: [], updatedAt: new Date().toISOString() }),
  });
});

await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');
// #2145 (sub-issue of #2138): waitForFunction's signature is (pageFunction,
// arg, options) -- a bare (fn, { timeout }) call puts the options object in
// the `arg` slot instead, so `options` stayed undefined and the real
// applied timeout was always Playwright's actual default (30000ms), never
// the smaller number written here. The explicit `null` arg reaches the
// options slot, and the timeout itself is widened to 60000ms for real
// headroom under CI load, same as e2e/helpers.mjs's own account-menu-modal
// wait.
await page.waitForFunction(
  () => [...document.querySelectorAll('.settings-field')].some((f) => f.textContent.includes('Redeem higgles')),
  null,
  { timeout: 60000 },
);

// #3652: Redeem higgles sits in the closed "Higgles and auctions" row; open it before looking at the button.
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
// "Redeem higgles" label and the actual form live in separate sibling
// .settings-field divs (per e2e/redeem-higgles-settings.test.mjs's own
// comment) -- the submit button is found by its own exact text rather
// than scoped under the label's field.
const submitBtn = page.getByRole('button', { name: 'Set up payout account' });
await submitBtn.waitFor({ timeout: 10000 });

const formField = page.locator('.settings-field').filter({ has: submitBtn });
await formField.locator('label', { hasText: 'First name' }).locator('input').fill('Grace');
await formField.locator('label', { hasText: 'Last name' }).locator('input').fill('Hopper');
await formField.locator('label', { hasText: 'Birth day' }).locator('input').fill('9');
await formField.locator('label', { hasText: 'Birth month' }).locator('input').fill('12');
await formField.locator('label', { hasText: 'Birth year' }).locator('input').fill('1980');
// #5164 B: this form's date of birth moves on by itself like the seller's (parity), and asks month, day, year in that order. Typed with a
// real keyboard: 01, then 31, then 1988 lands in the three boxes and ends with the year box focused.
const dobOrder = await formField.locator('label').evaluateAll((labels) => labels.map((l) => l.textContent).filter((t) => /^Birth/.test(t)));
await formField.locator('label', { hasText: 'Birth month' }).locator('input').fill('');
await formField.locator('label', { hasText: 'Birth day' }).locator('input').fill('');
await formField.locator('label', { hasText: 'Birth year' }).locator('input').fill('');
await formField.locator('label', { hasText: 'Birth month' }).locator('input').click();
await page.keyboard.type('01311988');
const dobTyped = [
  await formField.locator('label', { hasText: 'Birth month' }).locator('input').inputValue(),
  await formField.locator('label', { hasText: 'Birth day' }).locator('input').inputValue(),
  await formField.locator('label', { hasText: 'Birth year' }).locator('input').inputValue(),
];
console.log('Birth boxes ask month, day, year (should be true):', dobOrder.join('|') === 'Birth month|Birth day|Birth year');
console.log('Typing 01311988 fills 01 / 31 / 1988 (should be true):', dobTyped.join('/') === '01/31/1988', JSON.stringify(dobTyped));
await formField.locator('label', { hasText: 'Birth month' }).locator('input').fill('12');
await formField.locator('label', { hasText: 'Birth day' }).locator('input').fill('9');
await formField.locator('label', { hasText: 'Birth year' }).locator('input').fill('1980');
await formField.locator('label', { hasText: 'SSN' }).locator('input').fill('1234');
// #5164 C: this payout form wears the same grey xxx-xx- lead as the seller's (parity across the two payout forms).
const ssnLeadText = (await formField.locator('.ssn-lead').count()) === 1 ? await formField.locator('.ssn-lead').textContent() : null;
console.log('The SSN field shows its grey lead xxx-xx- (should be true):', ssnLeadText === 'xxx-xx-');
await formField.locator('label', { hasText: 'Street address' }).locator('input').fill('1 Compiler Lane');
await formField.locator('label', { hasText: 'City' }).locator('input').fill('Arlington');
await formField.locator('label', { hasText: 'State' }).locator('input').fill('VA');
await formField.locator('label', { hasText: 'ZIP code' }).locator('input').fill('22201');
await formField.locator('label', { hasText: 'Bank routing number' }).locator('input').fill('110000000');
await formField.locator('label', { hasText: 'Bank account number' }).locator('input').fill('000123456789');

await submitBtn.click();

// The fix's own renderSettingsSection() redraw tears down and rebuilds the
// whole tab -- wait for the real relabeled button to actually exist, same
// as any other async-render assertion in this suite, rather than a fixed
// sleep.
await page.waitForFunction(
  () => [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Update payout account')),
  null,
  { timeout: 60000 },
);
// #3652: the redraw above rebuilt the tab, so the "Higgles and auctions" row is closed again.
await page.evaluate(() => document.querySelector('.settings-higgles-fold')?.setAttribute('open', ''));
const relabeledBtnPresent = await page.getByRole('button', { name: 'Update payout account' }).count();
console.log('Submit button relabeled to "Update payout account" right after the first successful submit, no tab switch needed (should be 1 -- was the #1403 bug):', relabeledBtnPresent);

const staleSetUpBtnStillPresent = await page.getByRole('button', { name: 'Set up payout account' }).count();
console.log('Old "Set up payout account" label no longer present (should be 0):', staleSetUpBtnStillPresent);

// Land Cap is a sibling field rendered by the same renderBuildSettingsSection
// redraw -- confirm the redraw completed cleanly, not left mid-teardown.
// #1980: renderLandCapField() and renderRedeemHigglesField() both fire
// without awaiting each other and each run their own independent async
// fetch, so the Redeem Higgles button above relabeling doesn't mean Land
// Cap's own fetchMyBuilder() has resolved yet -- wait for its real content
// first, same as e2e/auction-resolve-refreshes-settings.test.mjs's own
// identical check already does, instead of assuming the whole redraw is
// settled just because one sibling field finished first.
await page.waitForFunction(
  () => document.getElementById('land-cap-field')?.textContent.includes('cap'),
  null,
  { timeout: 60000 },
);
const landCapStillShowing = (await page.locator('#land-cap-field').textContent()).includes('cap');
console.log('Land Cap field still showing loaded text after the redraw (should be true):', landCapStillShowing);

const pass =
  dobOrder.join('|') === 'Birth month|Birth day|Birth year' && dobTyped.join('/') === '01/31/1988' &&
  ssnLeadText === 'xxx-xx-' &&
  relabeledBtnPresent === 1 &&
  staleSetUpBtnStillPresent === 0 &&
  landCapStillShowing &&
  errors.length === 0;
await finish(browser, { pass, label: 'Build tab\'s Redeem Higgles submit button relabels immediately after first-time Stripe onboarding, no tab switch needed (#1403)', errors });
