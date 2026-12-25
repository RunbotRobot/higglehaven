// #5745: the monitor that tells the operator when sales into another state near its sales tax threshold. Pure arithmetic first (each kind of
// measuring period, the dollars/transactions tests), then the daily check on a real D1: orders dated into the windows push one state past 50%,
// the email and the marked row appear once, the 80% level follows once, and the switch, the cap and a failed send behave. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { levelFor, shareBps, stateProgress, thresholdWindows, windowNamesFor, checkStateSalesTaxThresholds, stateThresholdProgress } from './lib/state-threshold-alerts.js';
import { OPERATOR_ALERTS_PER_DAY } from './lib/operator-alerts.js';
import { STATE_SALES_TAX_THRESHOLDS } from '../shared/state-sales-tax-thresholds.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const row = (code) => STATE_SALES_TAX_THRESHOLDS.find((r) => r.code === code);

describe('the table', () => {
  it('has every state and the District once, with a source on every state that taxes sales', () => {
    expect(new Set(STATE_SALES_TAX_THRESHOLDS.map((r) => r.code)).size).toBe(51);
    for (const r of STATE_SALES_TAX_THRESHOLDS) {
      if (r.noSalesTax || r.collectedFromFirstSale) continue;
      expect(r.sourceUrl, r.code).toMatch(/^https?:\/\//);
      expect(r.thresholdDollars || r.transactions, r.code).toBeTruthy();
      expect(['calendar-year-current-or-previous', 'calendar-year-current', 'rolling-12-months'], r.code).toContain(r.period);
      if (r.transactions) expect(['or', 'and'], r.code).toContain(r.transactionsMode);
    }
    expect(row('WA').collectedFromFirstSale).toBe(true);
    for (const code of ['AK', 'DE', 'MT', 'NH', 'OR']) expect(row(code).noSalesTax).toBe(true);
  });
});

describe('the arithmetic', () => {
  it('reads a share of the dollars, of the transactions, "or" taking the larger and "and" the smaller', () => {
    expect(shareBps(row('AZ'), { salesCents: 5_000_000, orders: 9000 })).toBe(5000); // $50,000 of $100,000; no transaction test
    expect(shareBps(row('OH'), { salesCents: 1_000_000, orders: 150 })).toBe(7500); // 150 of 200 sales beats $10,000 of $100,000
    expect(shareBps(row('NY'), { salesCents: 50_000_000, orders: 10 })).toBe(1000); // "and": both must be reached, so the smaller share counts
    expect(shareBps(row('NY'), { salesCents: 25_000_000, orders: 100 })).toBe(5000);
  });
  it('names the level a share has reached', () => {
    expect([4999, 5000, 7999, 8000, 12000].map(levelFor)).toEqual([0, 50, 50, 80, 80]);
  });
  it('picks the windows each kind of measuring period reads', () => {
    expect(windowNamesFor('calendar-year-current-or-previous')).toEqual(['calendarCurrent', 'calendarPrevious']);
    expect(windowNamesFor('calendar-year-current')).toEqual(['calendarCurrent']);
    expect(windowNamesFor('rolling-12-months')).toEqual(['rolling']);
    expect(windowNamesFor('something else')).toEqual(['rolling']);
    const w = thresholdWindows(NOW);
    expect(w.calendarCurrent).toMatchObject({ key: 'cy-2026', start: '2026-01-01T00:00:00.000Z' });
    expect(w.calendarPrevious).toMatchObject({ key: 'cy-2025', start: '2025-01-01T00:00:00.000Z', end: '2026-01-01T00:00:00.000Z' });
    expect(w.rolling).toMatchObject({ key: 'r-2026', start: '2025-12-25T12:00:00.000Z' });
  });
  it('takes the best window of a state, files spellings of one state together, and leaves out Washington, no-tax states and other countries', () => {
    const g = (region, window, orders, sales, country = 'US') => ({ destination_country: country, destination_region: region, window, orders, sales_cents: sales });
    const progress = stateProgress([
      g('Arizona', 'calendarCurrent', 1, 2_000_000), g('AZ', 'calendarCurrent', 1, 4_000_000), g('AZ', 'calendarPrevious', 3, 9_000_000),
      g('WA', 'calendarCurrent', 5, 90_000_000), g('OR', 'rolling', 5, 90_000_000), g('ON', 'rolling', 5, 90_000_000, 'CA'),
    ], NOW);
    expect(progress.map((p) => p.code)).toEqual(['AZ']);
    // calendar 2026 so far is $60,000 (60%), calendar 2025 is $90,000 (90%): the larger is the figure and its period is the key
    expect(progress[0]).toMatchObject({ code: 'AZ', bps: 9000, level: 80, salesCents: 9_000_000, orders: 3, period: 'cy-2025', windowLabel: '2025' });
  });
});

let admin;
let ctx;
let emails;
const originalFetch = globalThis.fetch;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('stha-admin');
  const host = await signupAdmin('stha-host');
  await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId: 'stha-landlet', name: 'stha', areaM2: 1000, status: 'greenbelt' }) }));
  await api('/landlets/stha-landlet/claim', host.session({ method: 'POST' }));
  expect((await api('/catalog', { method: 'POST', body: JSON.stringify({ templateId: 'stha-template', name: 'Thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000 }) })).response.status).toBe(201);
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'stha-instance', landletId: 'stha-landlet', templateId: 'stha-template', x: 0, y: 0 }) }))).response.status).toBe(201);
  ctx = { instanceId: 'stha-instance', templateId: 'stha-template', builderId: host.builderId };
});

const metadata = (shippingAddress, totalCents) => ({
  instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
  unitPriceCents: String(totalCents), totalCents: String(totalCents), shippingCents: '0', commissionCents: '40', builderShareCents: '20', builderShareUnits: '20000000', platformShareCents: '20',
  isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress,
});
const at = (region) => JSON.stringify({ name: 'B', line1: '1 St', line2: '', city: 'C', region, postalCode: '00000', country: 'US' });
let n = 0;
async function order(region, totalCents, created = '2026-12-25T11:00:00.000Z') {
  n += 1;
  const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id: `pi_stha_${n}`, metadata: metadata(at(region), totalCents) })).json();
  await env.DB.prepare('UPDATE purchases SET created_at = ? WHERE purchase_id = ?').bind(created, purchase.purchaseId).run();
}
beforeEach(async () => {
  await env.DB.prepare('DELETE FROM purchases').run();
  await env.DB.prepare('DELETE FROM state_threshold_alerts').run();
  await env.DB.prepare('DELETE FROM operator_alert_sends').run();
  await env.DB.prepare('DELETE FROM operator_alert_switches').run();
  emails = [];
  env.RESEND_API_KEY = 'test-resend-api-key';
  globalThis.fetch = async (input, init, ...rest) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.resend.com/emails') { emails.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    return originalFetch(input, init, ...rest);
  };
});
const restore = () => { globalThis.fetch = originalFetch; env.RESEND_API_KEY = undefined; };
const toAdmin = () => emails.filter((mail) => /sales tax threshold/.test(mail.subject));

describe('the daily check', () => {
  it('stays quiet below half, tells once at 50%, once at 80%, and never again for the same level', async () => {
    try {
      await order('AZ', 4_000_000); // $40,000 of $100,000
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      expect(toAdmin()).toHaveLength(0);

      await order('Arizona', 1_500_000); // $55,000: 55%
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'AZ', level: 50 }]);
      expect(toAdmin().length).toBeGreaterThan(0);
      const first = toAdmin()[0];
      expect(first.subject).toBe('higglehaven: sales into Arizona are at 55% of its sales tax threshold');
      expect(JSON.stringify(first)).toContain('$55,000');
      expect(JSON.stringify(first)).toContain('azdor.gov');
      const mailed = toAdmin().length;
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]); // the next day's check reads the same: nothing more
      expect(toAdmin()).toHaveLength(mailed);

      await order('AZ', 3_000_000); // $85,000: 85%
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'AZ', level: 80 }]);
      expect(toAdmin()).toHaveLength(mailed * 2);
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      const told = await env.DB.prepare('SELECT level FROM state_threshold_alerts WHERE state_code = ? ORDER BY level').bind('AZ').all();
      expect(told.results.map((r) => r.level)).toEqual([50, 80]);
    } finally { restore(); }
  });

  it('a state that jumps past half to 80% in a day is told once, at 80%, and never at 50% afterwards', async () => {
    try {
      await order('AZ', 9_000_000);
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'AZ', level: 80 }]);
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
    } finally { restore(); }
  });

  it('counts the delivery state only: Washington is never alerted, nor is an order too old for the state\'s window', async () => {
    try {
      await order('WA', 90_000_000);
      await order('TN', 9_000_000, '2024-06-01T00:00:00.000Z'); // outside Tennessee's rolling twelve months
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      await order('TN', 9_000_000, '2026-03-01T00:00:00.000Z');
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'TN', level: 80 }]);
    } finally { restore(); }
  });

  it('is off when its switch is off, and sends nothing (and marks nothing) when no mail can leave', async () => {
    try {
      await order('AZ', 9_000_000);
      await env.DB.prepare("INSERT INTO operator_alert_switches (kind, enabled) VALUES ('state_threshold', 0)").run();
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      await env.DB.prepare('DELETE FROM operator_alert_switches').run();
      env.RESEND_API_KEY = undefined;
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      expect((await env.DB.prepare('SELECT COUNT(*) AS c FROM state_threshold_alerts').first()).c).toBe(0);
      env.RESEND_API_KEY = 'test-resend-api-key';
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'AZ', level: 80 }]); // once mail can leave, the alert is still there to send
    } finally { restore(); }
  });

  it('shares the daily cap with the other operator emails, and tries again the next day when the cap was full', async () => {
    try {
      await order('AZ', 9_000_000);
      const now = Date.now();
      for (let i = 0; i < OPERATOR_ALERTS_PER_DAY; i += 1) await env.DB.prepare('INSERT INTO operator_alert_sends (sent_at, dedupe_key) VALUES (?, NULL)').bind(now - i * 1000).run();
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      expect(toAdmin()).toHaveLength(0);
      expect((await env.DB.prepare('SELECT COUNT(*) AS c FROM state_threshold_alerts').first()).c).toBe(0); // taken back, so tomorrow's check tries again
      await env.DB.prepare('DELETE FROM operator_alert_sends').run();
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([{ code: 'AZ', level: 80 }]);
    } finally { restore(); }
  });

  it('tells tomorrow when the email did not leave', async () => {
    try {
      await order('AZ', 9_000_000);
      globalThis.fetch = async (input, init, ...rest) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url === 'https://api.resend.com/emails') throw new TypeError('network error');
        return originalFetch(input, init, ...rest);
      };
      expect(await checkStateSalesTaxThresholds(env, NOW)).toEqual([]);
      expect((await env.DB.prepare('SELECT COUNT(*) AS c FROM state_threshold_alerts').first()).c).toBe(0);
    } finally { restore(); }
  });
});

describe('the admin sales-by-state report', () => {
  it('carries each state\'s threshold progress, for the marked rows', async () => {
    try {
      await order('AZ', 6_000_000);
      const progress = await stateThresholdProgress(env.DB, NOW);
      expect(progress[0]).toMatchObject({ code: 'AZ', bps: 6000, level: 50, thresholdDollars: 100000, verified: true });
      const { response, body } = await api('/auth/admin-sales-by-state', admin.session());
      expect(response.status).toBe(200);
      expect(body.stateThresholds.find((p) => p.code === 'AZ')).toMatchObject({ level: 50 });
    } finally { restore(); }
  });
});
