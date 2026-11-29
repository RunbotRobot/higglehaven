// #4756: a tap on the seller's notice about a buyer's review or feedback marks it read, closes Notices and opens
// My products (where reviews and feedback are read), from Build (no mode switch). Phone viewport (the default).
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish, localD1 } from './helpers.mjs';

const NAME = 'Review Notice Door';
const MESSAGE = '"Moss" left a 5-star review on "Oak Door".';

const session = await launchPage({ promptAnswer: NAME });
const page = session.page;
await chooseIdentity(page, { mode: 'build', label: NAME, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: NAME, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.evaluate(() => document.getElementById('seller-modal').classList.remove('visible'));
await chooseIdentity(page, { mode: 'build', label: NAME, isNew: false });

localD1(`INSERT INTO notifications (notification_id, builder_id, message, template_id, kind)
  SELECT 'notification-e2e-products-door', b.builder_id, '${MESSAGE}', NULL, 'products'
  FROM builders b JOIN users u ON u.user_id = b.user_id WHERE u.username = '${NAME}'`);

await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('#bud-note:not([hidden])', { timeout: 60000 });
await openAccountMenu(page);
await page.click('#notifications-btn');
await page.waitForSelector('#notifications-modal.visible', { timeout: 5000 });
const row = page.locator('.notification-row', { hasText: 'star review' });
await row.waitFor({ timeout: 10000 });
console.log('the notice reads as a door (aria-label starts with Open):', (await row.getAttribute('aria-label')).startsWith('Open'));
await row.click();
const opened = await page.waitForSelector('#seller-modal.visible', { timeout: 15000 }).then(() => true, () => false);
const noticesClosed = await page.evaluate(() => !document.getElementById('notifications-modal').classList.contains('visible'));
console.log('tapping it opens My products (should be true):', opened, '; Notices closed (should be true):', noticesClosed);

await finish(session.browser, {
  pass: opened && noticesClosed,
  label: '#4756: a tap on a review/feedback notice opens My products',
  errors: [],
});
