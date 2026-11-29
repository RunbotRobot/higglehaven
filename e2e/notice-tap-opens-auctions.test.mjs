// #4498: a tap on the seller's own sale notice ("been outbid") marks it read, closes Notices and opens the
// Settings, from Build (no mode switch). Phone viewport (the default).
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish, localD1 } from './helpers.mjs';

const NAME = 'Auction Notice Door';
const MESSAGE = 'You've been outbid on central-mosaic-099 — new high bid $5.00.';

const session = await launchPage({ promptAnswer: NAME });
const page = session.page;
await chooseIdentity(page, { mode: 'build', label: NAME, isNew: true });
await claimLandlet(page);

localD1(`INSERT INTO notifications (notification_id, builder_id, message, template_id, kind)
  SELECT 'notification-e2e-auctions-door', b.builder_id, '${MESSAGE}', NULL, 'auctions'
  FROM builders b JOIN users u ON u.user_id = b.user_id WHERE u.username = '${NAME}'`);

await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('#bud-note:not([hidden])', { timeout: 60000 });
await openAccountMenu(page);
await page.click('#notifications-btn');
await page.waitForSelector('#notifications-modal.visible', { timeout: 5000 });
const row = page.locator('.notification-row', { hasText: 'been outbid' });
await row.waitFor({ timeout: 10000 });
console.log('the notice reads as a door (aria-label starts with Open):', (await row.getAttribute('aria-label')).startsWith('Open'));
await row.click();
const leafOpened = await page.waitForSelector('#settings-modal.visible', { timeout: 10000 }).then(() => true, () => false);
const buildTab = await page.evaluate(() => document.querySelector('.settings-tab-btn.active, .settings-tab-btn[aria-selected="true"]')?.dataset.section);
const noticesClosed = await page.evaluate(() => !document.getElementById('notifications-modal').classList.contains('visible'));
console.log('tapping it opens the Settings (should be true):', leafOpened, '; Notices closed (should be true):', noticesClosed);

await finish(session.browser, {
  pass: leafOpened && noticesClosed && buildTab === 'build',
  label: '#4498: a tap on an auction notice opens Settings' Build tab',
  errors: [],
});
