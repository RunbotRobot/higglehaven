// #5399: the Model attempts list on the admin dashboard's Video-to-3D panel. The route itself is covered by
// worker/admin-video-jobs.test.js; this checks what a vitest suite cannot, the real page's own fetch, rendering and escaping.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const CHROMIUM_PATH = process.env.PLAYWRIGHT_CHROMIUM_PATH || null;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : {});
const errors = [];
const [, token] = (await ensureAdminSession()).split('=');
const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
await page.context().addCookies([{ name: 'hh_session', value: token, url: BASE_URL }]);

const zero = { started: 0, finished: 0, failed: 0, abandoned: 0, products: 0 };
await page.route('**/api/admin-video-jobs/attempts', (route) => route.fulfill({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({
    counts: { last7Days: { started: 3, finished: 2, failed: 1, abandoned: 0, products: 1 }, last30Days: zero },
    attempts: [
      { jobId: 'a1', username: '<b>seller</b>', startedAt: '2026-12-15T10:00:00Z', finishedAt: '2026-12-15T10:03:00Z', stage: 'product_made', seconds: 180, message: null,
        steps: [{ step: 'views_shown', at: '2026-12-15T09:59:00Z' }, { step: 'view_changed', at: '2026-12-15T09:59:30Z' }, { step: 'sent', at: '2026-12-15T10:00:00Z' }, { step: 'sizes_reached', at: '2026-12-15T10:03:10Z' }],
        product: { templateId: 't1', name: 'Lamp', priceCents: 0, imageUrl: '/uploads/thumbnails/x.png', createdAt: '2026-12-15T10:10:00Z', removed: false } },
      { jobId: 'a2', username: 'other', startedAt: '2026-12-15T09:00:00Z', finishedAt: '2026-12-15T09:00:40Z', stage: 'failed', seconds: 40, message: 'The video could not be turned into a model.', product: null },
    ],
  }),
}));
await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'networkidle' });
await page.click('button[data-panel="video-jobs"]');
await page.waitForFunction(() => /Last 7 days/.test(document.getElementById('modelAttemptsCounts')?.textContent || ''), null, { timeout: 15000 });
const counts = await page.textContent('#modelAttemptsCounts');
const rows = await page.locator('#modelAttemptsWrap tbody tr').count();
const text = await page.textContent('#modelAttemptsWrap');
const injected = await page.locator('#modelAttemptsWrap b').count();
console.log({ counts, rows, injected });
const pass = rows === 2 && injected === 0 && /Product made/.test(text) && /Failed/.test(text) && /3 min/.test(text) && /40 s/.test(text)
  && /Saw the four views → Changed a view → Sent → Reached sizes/.test(text) && /Lamp/.test(text) && /could not be turned into a model/.test(text) && /3 started, 2 finished, 1 failed/.test(counts) && errors.length === 0;
await finish(browser, { pass, label: 'Admin Model attempts list (#5399): renders attempts from GET /api/admin-video-jobs/attempts, escapes usernames', errors });
