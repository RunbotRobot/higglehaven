// #5497: every table in the admin dashboard has adjustable column widths, as the Users table does, from one shared
// script. A table is added to the page the way the dashboard draws its own (into <main>, after load); the handle
// appears, a drag and the keyboard change one column only, the widths come back after a reload, double-click resets,
// and the Users table is left to its own handles. Phone width and 1280 px.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const adminCookie = await ensureAdminSession();
const [, adminToken] = adminCookie.split('=');

const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };

for (const [label, viewport] of [['phone 390', { width: 390, height: 700 }], ['desktop 1280', { width: 1280, height: 700 }]]) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: 'hh_session', value: adminToken, url: BASE_URL }]);
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(err.message));
  const draw = async () => {
    await page.evaluate(() => {
      document.getElementById('probeWrap')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'probeWrap';
      wrap.innerHTML = '<table id="probeTable"><thead><tr><th>Alpha</th><th>Beta</th><th>Gamma</th></tr></thead>'
        + '<tbody><tr><td>one</td><td>two</td><td>three</td></tr></tbody></table>';
      document.querySelector('main').appendChild(wrap);
    });
    await page.waitForSelector('#probeTable .col-resize', { state: 'attached', timeout: 5000 });
  };
  const widths = () => page.evaluate(() => Array.from(document.querySelectorAll('#probeTable th')).map((th) => Math.round(th.getBoundingClientRect().width)));
  await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
  await page.evaluate(() => { try { localStorage.clear(); } catch (_) { /* none */ } });
  await draw();
  check((await page.locator('#probeTable .col-resize').count()) === 3, `${label}: a handle on every heading`);

  const before = await widths();
  const box = await page.locator('#probeTable th').nth(1).locator('.col-resize').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  const after = await widths();
  check(after[1] >= before[1] + 50, `${label}: dragging widens that column (${before[1]} -> ${after[1]})`);
  check(after[0] === before[0] && after[2] === before[2], `${label}: the other columns do not move`);

  await page.locator('#probeTable th').nth(2).locator('.col-resize').focus();
  await page.keyboard.press('ArrowRight');
  const keyed = await widths();
  check(keyed[2] === after[2] + 16, `${label}: an arrow key widens by 16 px`);

  await draw(); // a redraw gets the saved widths back
  const redrawn = await widths();
  check(redrawn[1] === after[1] && redrawn[2] === keyed[2], `${label}: a redrawn table keeps its widths`);
  await page.reload({ waitUntil: 'networkidle' });
  await draw();
  const reloaded = await widths();
  check(reloaded[1] === after[1], `${label}: the widths survive a reload`);

  await page.locator('#probeTable th').nth(1).locator('.col-resize').dblclick();
  const reset = await widths();
  check(reset[1] < after[1], `${label}: double-click puts the column back (${after[1]} -> ${reset[1]})`);

  await page.click('button[data-panel="accounts"]');
  await page.waitForSelector('#usersTableWrap .users-resize', { timeout: 15000 });
  check((await page.locator('#usersTableWrap .col-resize').count()) === 0, `${label}: the Users table keeps its own handles only`);
  await context.close();
}
await finish(browser, { pass: failures.length === 0 && errors.length === 0, label: 'Admin tables: adjustable columns on every table (#5497)', errors });
