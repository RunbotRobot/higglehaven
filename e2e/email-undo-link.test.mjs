// #4866: the "this was not me" link from the notice sent to the address an account had until now. A person opens it, is asked
// in the app's own dialog, and is told what happened. Local development hands the link back from change-email (devUndoUrl), as
// it does the verification link, since no mail provider is configured here.
import { launchPage, finish, waitForText, clearVerifyModalIfShown, clickAccountEntry } from './helpers.mjs';

const { browser, page, errors } = await launchPage({ promptAnswer: 'Undo Link Suite' });
const email = `undo-link-suite-${Date.now()}@example.com`;
const password = 'a fine long password';

async function openAuthModal() {
  if ((await page.locator('#auth-modal.visible').count()) > 0) return;
  await page.click('#account-menu-toggle');
  await page.waitForSelector('#account-menu-panel.expanded', { timeout: 5000 });
  await clickAccountEntry(page);
  await page.waitForSelector('#auth-modal.visible', { timeout: 5000 });
}

await openAuthModal();
await page.click('.auth-tab-btn[data-auth-view="signup"]');
await page.fill('#auth-signup-username', 'Undo Link Suite');
await page.fill('#auth-signup-email', email);
await page.fill('#auth-signup-password', password);
await page.check('#auth-signup-age-attest');
await page.click('#auth-signup-form button[type="submit"]');
await waitForText(page, '#account-auth-btn', 'Undo Link Suite');
await clearVerifyModalIfShown(page);

// Someone changes the address: the response carries the dev link.
const changed = await page.evaluate(async ([pw, next]) => {
  const res = await fetch('/api/auth/change-email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw, email: next }) });
  return { status: res.status, body: await res.json() };
}, [password, `moved-${Date.now()}@example.org`]);
console.log('change-email:', changed.status, Boolean(changed.body.devUndoUrl));

// The owner of the old address opens the link (a fresh page, no session needed).
await page.goto(changed.body.devUndoUrl);
await page.waitForSelector('#confirm-modal.visible', { timeout: 15000 });
const asked = await page.locator('#confirm-modal-content').innerText();
console.log('asked:', asked.replace(/\s+/g, ' '));
await page.click('#confirm-modal-confirm-btn');
await page.waitForFunction(() => /old address is back/i.test(document.getElementById('auth-status')?.textContent || ''), null, { timeout: 15000 });
const said = await page.locator('#auth-status').innerText();
console.log('said:', said);

// The link is used: opening it again is refused with the reason, in the same dialog.
await page.goto(changed.body.devUndoUrl);
await page.waitForSelector('#confirm-modal.visible', { timeout: 15000 });
await page.click('#confirm-modal-confirm-btn');
await page.waitForFunction(() => /already been used or has expired/i.test(document.getElementById('confirm-modal-status')?.textContent || ''), null, { timeout: 15000 });

const pass = changed.status === 200 && Boolean(changed.body.devUndoUrl)
  && /Put your old address back/.test(asked) && /signs out every device/.test(asked)
  && /We sent a link to it to choose a new password/.test(said)
  // The refusal is a real 400, and a request already in flight when every device is signed out answers 401; the browser logs both.
  && errors.filter((message) => !/status of 40[01]/.test(message)).length === 0;
await finish(browser, { pass, label: '#4866: the not-me link asks first, puts the old address back and says so, and is refused once used', errors: errors.filter((message) => !/status of 40[01]/.test(message)) });
