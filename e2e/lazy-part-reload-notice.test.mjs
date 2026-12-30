// #6055 (part 2): a part of the app that is fetched on first use (here the Help manuals) and cannot be fetched is said
// in one plain notice with a reload offered and never forced. Before, only the caller's own line (if it had one) showed,
// and for most callers the tap did nothing. On the real built page at phone size, with the manuals' file answered 404
// as it is for a tab left open across more than a day of deploys:
//   1. opening a manual shows the notice (its title, its sentence, a Reload button), and nothing reloads by itself;
//   2. closing it with the corner button keeps the page as it is; trying again says it again (never silently nothing);
//   3. Reload asks for the page again, and with the file back the manual opens and no notice shows.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Lazy Part Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body[data-bud="on"]', { timeout: 30000 });

let gone = true;
let refused = 0;
await page.route('**/assets/assistant-handbook-*.js', (route) => {
  if (!gone) return route.continue();
  refused += 1;
  return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
});
let navigations = 0;
page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations += 1; });

async function openManual() {
  if (!(await page.locator('#bud-leaf-help').count())) {
    await openAccountMenu(page);
    await page.locator('#bud-petal-row-help:visible').first().click();
    await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
  }
  if (await page.locator('#bud-leaf-help .help-back').count()) {
    await page.click('#bud-leaf-help .help-back');
    await page.waitForSelector('#bud-leaf-help .help-list', { timeout: 5000 });
  }
  await page.click('#bud-leaf-help [data-help-page="shopping"]');
}
const notice = () => page.evaluate(() => {
  const modal = document.getElementById('notice-modal');
  if (!modal?.classList.contains('visible')) return null;
  return {
    title: document.getElementById('notice-modal-title').textContent,
    message: document.getElementById('notice-modal-message').textContent,
    button: document.getElementById('notice-modal-ok-btn').textContent,
  };
});

// 1. The manuals' file is gone: the notice.
await openManual();
await page.waitForSelector('#notice-modal.visible', { timeout: 10000 }).catch(() => {});
const first = await notice();
check(first?.title === 'This part did not load', `the notice names what happened (${JSON.stringify(first)})`);
check(/Reload to get the latest version/.test(first?.message ?? '') && /close this and reload when you are ready/.test(first?.message ?? ''), 'its sentence offers the reload and says it can wait');
check(first?.button === 'Reload', `its button is Reload (${first?.button})`);
await page.waitForTimeout(1500);
check(navigations === 0, `nothing reloads by itself (${navigations})`);

// 2. Closed with the corner button: the page stays; a second try is said again.
await page.click('#notice-modal-close-btn');
await page.waitForSelector('#notice-modal.visible', { state: 'detached', timeout: 5000 }).catch(() => {});
check((await notice()) === null, 'the corner button closes the notice');
await page.waitForTimeout(800);
check(navigations === 0, `closing it does not reload (${navigations})`);
check((await page.locator('#bud-leaf-help').count()) === 1, 'the Help leaf is still open behind it');
await openManual();
await page.waitForSelector('#notice-modal.visible', { timeout: 10000 }).catch(() => {});
check((await notice())?.title === 'This part did not load', 'trying again says it again');

// 3. The file is back (the reloaded page names files that exist). Reload asks for the page; the manual then opens.
gone = false;
await page.click('#notice-modal-ok-btn');
await page.waitForFunction(() => document.body?.getAttribute('data-bud') === 'on' && !document.getElementById('notice-modal')?.classList.contains('visible'), null, { timeout: 60000 }).catch(() => {});
check(navigations === 1, `Reload asked for the page once (${navigations})`);
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 30000 }).catch(() => {});
await openManual();
const opened = await page.waitForSelector('#bud-leaf-help .help-entry', { timeout: 15000 }).then(() => true, () => false);
check(opened, 'after the reload the manual opens');
check((await notice()) === null, 'and no notice shows');

// The 404s this test answered with are logged by the browser; anything else is a real page error.
const unexpected = errors.filter((message) => !/Failed to load resource: the server responded with a status of 404/.test(message));
console.log(`NOTE: the manuals' file was refused ${refused} time(s); the browser logged ${errors.length - unexpected.length} "404" line(s) for it`);
await finish(browser, {
  pass: pass && refused >= 2 && unexpected.length === 0,
  label: '#6055: a part that cannot be fetched is said in a notice with a reload offered, never forced',
  errors: unexpected,
});
