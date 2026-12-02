// #4983 (slice 2): the Terms and Privacy links in the sign-up form, Settings and Help are drawn only when GET /api/legal-config says the
// pages are public (the owner's own yes), and nowhere when it says no or cannot be read.
import { launchPage, chooseIdentity, openAccountMenu, finish } from './helpers.mjs';
const LABEL = 'Legal Links Tester';
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

async function linksIn(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return { hidden: el.hidden, links: [...el.querySelectorAll('a')].map((a) => `${a.textContent}:${a.getAttribute('href')}`) };
  }, selector);
}

async function run(answer) {
  const { browser, page, errors } = await launchPage({ promptAnswer: `${LABEL} ${answer}` });
  await page.route('**/api/legal-config', (route) => (answer === 'fail'
    ? route.abort()
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ public: answer === 'public' }) })));
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await chooseIdentity(page, { mode: 'shop', label: `${LABEL} ${answer}`, isNew: true });
  const signup = await linksIn(page, '#auth-signup-legal-links');
  const settings = await linksIn(page, '#settings-legal-links');
  await openAccountMenu(page);
  await page.locator('#bud-row button:visible', { hasText: /^Help$/ }).first().click();
  await page.waitForSelector('#help-ask-assistant-btn', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(500);
  const help = await linksIn(page, '.help-legal-links');
  await browser.close();
  return { signup, settings, help, errors: errors.filter((e) => !(answer === 'fail' && /legal-config|net::ERR/.test(e))) };
}

const yes = await run('public');
const no = await run('private');
const failed = await run('fail');
console.log('public:', JSON.stringify(yes));
console.log('not public:', JSON.stringify(no));
console.log('unreadable:', JSON.stringify(failed));

const expected = ['Terms:/terms', 'Privacy:/privacy'];
const drawn = (x) => x && x.hidden === false && JSON.stringify(x.links) === JSON.stringify(expected);
const absent = (x) => x && x.hidden === true && x.links.length === 0;
await finish({ close: async () => {} }, {
  pass: drawn(yes.signup) && drawn(yes.settings) && drawn(yes.help)
    && absent(no.signup) && absent(no.settings) && absent(no.help)
    && absent(failed.signup) && absent(failed.settings) && absent(failed.help)
    && yes.errors.length === 0 && no.errors.length === 0 && failed.errors.length === 0,
  label: 'Terms and Privacy links are drawn in sign-up, Settings and Help only when the server says the pages are public (#4983)',
  errors: [],
});
