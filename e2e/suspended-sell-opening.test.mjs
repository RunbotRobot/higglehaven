// #4817: a suspended account that taps Sell (or Build) is refused by the seller/builder identity call (403, suspended: true).
// The opening screen used to answer that with "did not finish opening. Check your connection", a wrong reason and a dead end.
// It now says the account is suspended, and its button reads "Back to Shop" and lands on Shop (a plain load always does).
import { chromium } from 'playwright';
import { ensureAdminSession, finish, localD1 } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const stamp = Date.now().toString(36);
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

async function api(route, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${route}`, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
  });
  return { status: response.status, body: await response.json().catch(() => ({})), response };
}

const adminCookie = await ensureAdminSession();
const email = `susp-open-${stamp}@e2e.test`;
const signedUp = await api('/auth/signup', null, {
  method: 'POST',
  body: JSON.stringify({ email, password: 'e2e-suspended-open-123', username: `susp-open-${stamp}`, ageAttested: true }),
});
const cookie = signedUp.response.headers.get('set-cookie').match(/hh_session=([^;]+)/)[0];
await api('/sellers/me', cookie); // the seller profile exists before the suspension, as for any real seller
// The verification and card steps are not what is being looked at here; mark the account through them directly.
localD1(`UPDATE users SET trust_tier = 'id_verified' WHERE email = '${email}'`);
const suspended = await api('/auth/suspend-account', adminCookie, { method: 'POST', body: JSON.stringify({ email, reason: 'e2e: opening refused' }) });
check(suspended.status === 200, `the account is suspended (${suspended.status})`);
check((await api('/sellers/me', cookie)).status === 403, 'the seller call is refused with 403');

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const page = await browser.newPage();
await page.context().addCookies([{ name: 'hh_session', value: cookie.split('=')[1], url: BASE_URL }]);
// Only the first load asks for Sell: the reload after Back to Shop is a plain one.
await page.addInitScript(() => {
  if (!sessionStorage.getItem('e2e-asked')) { sessionStorage.setItem('e2e-asked', '1'); sessionStorage.setItem('higglehaven.startMode', 'sell'); }
});
await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
// The suspension notice is shown on every load; the opening screen's verdict arrives once it is dismissed.
await page.getByRole('button', { name: 'OK' }).click({ timeout: 30000 });
await page.waitForFunction(() => /suspended/.test(document.getElementById('loading-problem-text')?.textContent || ''), null, { timeout: 30000 });
const text = (await page.textContent('#loading-problem-text')).trim();
check(!/connection/i.test(text), `the opening screen does not blame the connection (${text})`);
check((await page.textContent('#loading-retry')).trim() === 'Back to Shop', 'the button reads Back to Shop');

await page.click('#loading-retry');
await page.waitForFunction(() => document.body?.dataset.mode === 'shop', null, { timeout: 30000 });
check(true, 'Back to Shop lands on Shop');

await finish(browser, { pass, label: 'suspended-sell-opening (#4817)', errors: [] });
