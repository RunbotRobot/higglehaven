// #5117 (Washington sales tax 9/9, part of #1402): sales by destination state. Orders go through the real finalize with an address (so the
// migration-0279 trigger records their destination), then are dated into the windows. Own file (own D1 and worker isolate).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { buildSalesByState, destinationOf, salesWindows, salesByStateCsv, NO_DESTINATION, UNRECOGNISED_US_STATE } from './lib/admin-sales-by-state.js';

let admin;
let viewer;
let person;
let ctx;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('asbs-admin');
  person = await signupBuilder('asbs-person');
  viewer = await signupBuilder('asbs-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  const host = await signupAdmin('asbs-host');
  await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId: 'asbs-landlet', name: 'asbs', areaM2: 1000, status: 'greenbelt' }) }));
  await api('/landlets/asbs-landlet/claim', host.session({ method: 'POST' }));
  expect((await api('/catalog', { method: 'POST', body: JSON.stringify({ templateId: 'asbs-template', name: 'Thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000 }) })).response.status).toBe(201);
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'asbs-instance', landletId: 'asbs-landlet', templateId: 'asbs-template', x: 0, y: 0 }) }))).response.status).toBe(201);
  ctx = { instanceId: 'asbs-instance', templateId: 'asbs-template', builderId: host.builderId };
});

const metadata = (shippingAddress, totalCents = 2000) => ({
  instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
  unitPriceCents: String(totalCents), totalCents: String(totalCents), shippingCents: '0', commissionCents: '40', builderShareCents: '20', builderShareUnits: '20000000', platformShareCents: '20',
  isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress,
});
const at = (region, country = 'US') => JSON.stringify({ name: 'B', line1: '1 St', line2: '', city: 'C', region, postalCode: '00000', country });
async function order(id, { address = '', created, refunded = null, totalCents = 2000 }) {
  const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id, metadata: metadata(address, totalCents) })).json();
  await env.DB.prepare('UPDATE purchases SET created_at = ?, refunded_at = ? WHERE purchase_id = ?').bind(created, refunded, purchase.purchaseId).run();
}
const read = (query, who = admin) => api(`/auth/admin-sales-by-state${query}`, who.session());

describe('where an order goes', () => {
  it('files each stored destination under one place', () => {
    expect(destinationOf('US', 'Wash.')).toMatchObject({ key: 'US-WA', label: 'WA', kind: 'us' });
    expect(destinationOf('United States', 'washington')).toMatchObject({ label: 'WA' });
    expect(destinationOf('US', 'Washingtn')).toMatchObject({ label: UNRECOGNISED_US_STATE, kind: 'unrecognised' });
    expect(destinationOf('US', null)).toMatchObject({ label: UNRECOGNISED_US_STATE });
    expect(destinationOf('ca', 'Ontario')).toMatchObject({ key: 'X-CA', label: 'CA', kind: 'other' });
    expect(destinationOf(null, null)).toMatchObject({ label: NO_DESTINATION, kind: 'none' });
    expect(destinationOf(null, 'OR')).toMatchObject({ label: 'OR' }); // a region with no country, but a state we know
    expect(destinationOf(null, 'Ontario')).toMatchObject({ kind: 'none' });
  });
  it('merges the spellings of one state, and lists the typed values it did not recognise', () => {
    const { rows, totals } = buildSalesByState([
      { destination_country: 'US', destination_region: 'WA', orders: 2, sales_cents: 4000, refunded_orders: 0, refunded_cents: 0 },
      { destination_country: 'US', destination_region: 'Washington', orders: 1, sales_cents: 1500, refunded_orders: 1, refunded_cents: 1500 },
      { destination_country: 'US', destination_region: 'Wasington', orders: 1, sales_cents: 700, refunded_orders: 0, refunded_cents: 0 },
      { destination_country: 'US', destination_region: 'Wasingtn', orders: 1, sales_cents: 300, refunded_orders: 0, refunded_cents: 0 },
    ]);
    expect(rows[0]).toMatchObject({ destination: 'WA', orders: 3, salesCents: 5500, refundedOrders: 1, refundedCents: 1500 });
    expect(rows[1]).toMatchObject({ destination: UNRECOGNISED_US_STATE, orders: 2, salesCents: 1000, typedValues: ['Wasingtn', 'Wasington'] });
    expect(totals).toMatchObject({ orders: 5, salesCents: 6500 });
  });
});

describe('the windows', () => {
  it('are the last twelve months up to now and the calendar year, cut at midnight UTC', () => {
    const w = salesWindows(new Date('2026-12-13T10:30:00.000Z'));
    expect(w.rolling12Months).toEqual({ start: '2025-12-13T10:30:00.000Z', end: '2026-12-13T10:30:00.000Z' });
    expect(w.calendarYear).toEqual({ year: 2026, start: '2026-01-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' });
    expect(salesWindows(new Date('2026-12-13T00:00:00.000Z'), 2025).calendarYear.year).toBe(2025);
  });
});

describe('the report', () => {
  it('counts orders and dollars per state in each window, leaves out free products, and names what it cannot place', async () => {
    const now = new Date();
    const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();
    const thisYear = `${now.getUTCFullYear()}-01-01T00:00:01.000Z`;
    await order('pi_asbs_1', { address: at('WA'), created: daysAgo(10) });
    await order('pi_asbs_2', { address: at('Washington'), created: daysAgo(20), totalCents: 1000 });
    await order('pi_asbs_3', { address: at('OR'), created: daysAgo(30), refunded: daysAgo(25) });
    await order('pi_asbs_4', { address: at('Texas'), created: daysAgo(400) }); // outside the rolling window
    await order('pi_asbs_5', { address: at('', 'CA'), created: daysAgo(40) });
    await order('pi_asbs_6', { address: '', created: daysAgo(50) }); // no address: a digital good
    await order('pi_asbs_7', { address: at('Wasington'), created: daysAgo(60) });
    await order('pi_asbs_8', { address: at('WA'), created: daysAgo(70), totalCents: 0 }); // free: not a sale
    await order('pi_asbs_9', { address: at('NY'), created: thisYear }); // first second of the calendar year

    const { response, body } = await read('');
    expect(response.status).toBe(200);
    const find = (rows, label) => rows.find((r) => r.destination === label);
    const rolling = body.rolling12Months;
    expect(find(rolling.rows, 'WA')).toMatchObject({ orders: 2, salesCents: 3000 });
    expect(find(rolling.rows, 'OR')).toMatchObject({ orders: 1, salesCents: 2000, refundedOrders: 1, refundedCents: 2000 });
    expect(find(rolling.rows, 'TX')).toBeUndefined();
    expect(find(rolling.rows, 'CA')).toMatchObject({ orders: 1 });
    expect(find(rolling.rows, NO_DESTINATION)).toMatchObject({ orders: 1 });
    expect(find(rolling.rows, UNRECOGNISED_US_STATE)).toMatchObject({ orders: 1, typedValues: ['Wasington'] });
    expect(rolling.rows.map((r) => r.destination)).not.toContain('NaN');
    // The first one sorts first (largest dollars), and a free product is in no total.
    expect(rolling.rows[0].salesCents).toBeGreaterThanOrEqual(rolling.rows.at(-1).salesCents);
    expect(rolling.totals.orders).toBe(rolling.rows.reduce((n, r) => n + r.orders, 0));
    expect(find(body.calendarYear.rows, 'NY')).toMatchObject({ orders: 1, salesCents: 2000 });
  });

  it('is a CSV with dollars and a total row, for either window', async () => {
    const asAdmin = admin.session();
    for (const [query, name] of [['', 'Last 12 months'], ['&window=year', `Calendar year ${new Date().getUTCFullYear()}`]]) {
      const response = await SELF.fetch(`https://higglehaven.test/api/auth/admin-sales-by-state?format=csv${query}`, { ...asAdmin, headers: { ...asAdmin.headers, 'cf-connecting-ip': `test-${crypto.randomUUID()}` } });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/^text\/csv/);
      const lines = (await response.text()).trim().split(/\r?\n/);
      expect(lines[0]).toBe('Window,Destination,Orders,Sales,Orders refunded,Refunded,Typed values not recognised');
      expect(lines.at(-1).startsWith(`${name},Total,`)).toBe(true);
    }
    expect(salesByStateCsv('W', { rows: [{ destination: 'a,b', orders: 1, salesCents: 100, refundedOrders: 0, refundedCents: 0, typedValues: ['x', 'y'] }], totals: { orders: 1, salesCents: 100, refundedOrders: 0, refundedCents: 0 } })).toContain('"a,b"');
  });

  it('refuses a bad year, is full admin only, and carries nothing personal', async () => {
    expect((await read('?year=abc')).response.status).toBe(400);
    expect((await read('?year=1999')).response.status).toBe(400);
    expect((await read('?year=2025')).response.status).toBe(200);
    expect((await read('', viewer)).response.status).toBe(403);
    expect((await read('', person)).response.status).toBe(403);
    expect([401, 403]).toContain((await api('/auth/admin-sales-by-state')).response.status);
    expect(JSON.stringify((await read('')).body)).not.toMatch(/@|buyer|email|line1|postal/i);
  });
});
