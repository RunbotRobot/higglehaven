// #4769: another builder's shared bundle, listed on the Community tab, can be reported by its name. The shared list
// and the report route are answered by the test (no second account needed): the first report is refused with a plain
// message that stays on the tile and leaves the button usable, the second goes through and the button reads Reported
// and stays disabled. A bundle of the person's own has no Report.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Bundle Report Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

const OTHER = { bundleId: 'bundle-other-1', builderId: 'someone-else', name: 'Fern Hut', items: [{ templateId: 'placeholder-tree', dx: 0, dy: 0, dz: 0, rotationX: 0, rotationY: 0, rotationZ: 0, crop: {}, scale: 1 }], shared: true, createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z' };
let reports = 0;
await page.route('**/api/bundles?*', async (route) => {
  if (route.request().method() === 'GET' && route.request().url().includes('shared=true')) {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ bundles: [OTHER], nextCursor: null }) });
  } else {
    await route.continue();
  }
});
await page.route('**/api/bundles/bundle-other-1/reports', async (route) => {
  reports += 1;
  if (reports === 1) {
    await route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'You have sent too many reports. Try again in about 7 minutes.' }) });
  } else {
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ reportId: 'r1' }) });
  }
});

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.click('.bundle-tab-btn[data-bundle-tab="community"]');
const tile = page.locator('.bundle-tile').filter({ hasText: 'Fern Hut' });
await tile.waitFor({ timeout: 10000 });
const report = tile.locator('.bundle-tile-report');
check(await report.count() === 1, 'another builder\'s shared bundle has one Report');

// #4769: Report asks for an optional reason first; Cancel sends nothing and leaves the button as it was.
await report.click();
await page.waitForSelector('#report-reason-modal.visible', { timeout: 5000 });
await page.click('#report-reason-cancel-btn');
check(await report.isEnabled() && (await report.textContent()) === 'Report', 'cancelling the reason modal leaves Report as it was');

await report.click();
await page.waitForSelector('#report-reason-modal.visible', { timeout: 5000 });
await page.fill('#report-reason-input', 'Names a real person');
await page.click('#report-reason-submit-btn');
await page.waitForFunction(() => document.body.textContent.includes('too many reports'), null, { timeout: 10000 });
check(await report.isEnabled(), 'after a refusal the button works again');
check((await report.textContent()) === 'Report', 'after a refusal the button still reads Report');
check(await page.evaluate(() => document.activeElement?.classList.contains('bundle-tile-report')), 'after a refusal focus is back on the Report button');

await report.click();
await page.waitForSelector('#report-reason-modal.visible', { timeout: 5000 });
await page.click('#report-reason-submit-btn');
await page.waitForFunction(() => document.querySelector('.bundle-tile-report')?.textContent === 'Reported', null, { timeout: 10000 });
check(await report.isDisabled(), 'after a report goes through the button stays disabled');
// A redraw of the picker (leave the tab and come back) keeps the button on Reported.
await page.click('.bundle-tab-btn[data-bundle-tab="mine"]');
await page.click('.bundle-tab-btn[data-bundle-tab="community"]');
await tile.waitFor({ timeout: 10000 });
check((await report.textContent()) === 'Reported' && await report.isDisabled(), 'after a redraw the button still reads Reported and is disabled');
check(reports === 2, `two report requests were made (got ${reports})`);
check(await page.locator('.bundle-tile-place').filter({ hasText: 'Fern Hut' }).count() === 1, 'reporting does not hide or place the bundle');

await finish(browser, {
  pass,
  label: '#4769: a shared bundle on the Community tab can be reported',
  errors: errors.filter((e) => !/429|Failed to load resource/.test(e)),
});
