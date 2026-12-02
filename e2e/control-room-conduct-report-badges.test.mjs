// #4783: every kind of conduct report shows its own badge on the Control Room board, not just the voice one (#2819),
// so a nearby-chat, direct-message, sign-post or review report no longer reads like an ordinary owner note.
import { chromium } from 'playwright';
import { ensureAdminSession, finish } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const KINDS = {
  'voice-report': 'Voice report',
  'nearby-chat-report': 'Nearby chat report',
  'direct-message-report': 'Direct message report',
  'sign-post-report': 'Sign-post report',
  'product-review-report': 'Review report',
  'bundle-report': 'Bundle report',
};

const errors = [];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const sessionCookie = await ensureAdminSession();
const [, token] = sessionCookie.split('=');
const page = await browser.newPage();
page.on('pageerror', (err) => errors.push(err.message));
await page.context().addCookies([{ name: 'hh_session', value: token, url: BASE_URL }]);
await page.goto(`${BASE_URL}/admin/control-room`, { waitUntil: 'networkidle' });

for (const kind of Object.keys(KINDS)) {
  const status = await page.evaluate(async ([k]) => (await fetch('/api/control-room/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'e2e-owner', kind: k, title: `Badge probe ${k}` }),
  })).status, [kind]);
  console.log(`created ${kind} card (should be 201):`, status);
}
await page.reload({ waitUntil: 'networkidle' });

const seen = {};
for (const [kind, label] of Object.entries(KINDS)) {
  const card = page.locator('.card', { hasText: `Badge probe ${kind}` }).first();
  await card.waitFor({ timeout: 10000 });
  seen[kind] = (await card.locator('.card-head .pill-voice-report').allTextContents()).map((t) => t.trim());
  console.log(`${kind} badge (should be ["${label}"]):`, JSON.stringify(seen[kind]));
}

const pass = Object.entries(KINDS).every(([kind, label]) => seen[kind].length === 1 && seen[kind][0] === label)
  && errors.length === 0;
await finish(browser, { pass, label: 'Control Room: every conduct-report kind has its own badge (#4783)', errors });
