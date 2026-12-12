// #5117 (Washington sales tax 9/9, part of #1402): the owner's quarterly report. Orders are made through the real finalize (so they carry
// the tax columns the way real ones do), then dated into chosen quarters. Own file (own D1 and worker isolate).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { quarterRange, buildTaxReport, reportCsv } from './lib/admin-sales-tax-report.js';

let admin;
let viewer;
let person;
let ctx;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('astr-admin');
  person = await signupBuilder('astr-person');
  viewer = await signupBuilder('astr-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  const host = await signupAdmin('astr-host');
  const landletId = 'astr-landlet';
  await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: 'astr', areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  expect((await api('/catalog', { method: 'POST', body: JSON.stringify({ templateId: 'astr-template', name: 'Thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000 }) })).response.status).toBe(201);
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'astr-instance', landletId, templateId: 'astr-template', x: 0, y: 0 }) }))).response.status).toBe(201);
  ctx = { instanceId: 'astr-instance', templateId: 'astr-template', builderId: host.builderId };
});

const metadata = (extra = {}) => ({
  instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
  unitPriceCents: '2000', totalCents: '2000', shippingCents: '0', commissionCents: '40', builderShareCents: '20', builderShareUnits: '20000000', platformShareCents: '20',
  isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress: '', ...extra,
});
// One order through the real finalize, then dated (and optionally refunded) where the test wants it.
async function order(id, { tax, rate, code, created, refunded = null }) {
  const extra = tax === undefined ? {} : { taxCents: String(tax), taxRateBps: String(rate), taxLocationCode: String(code) };
  const { purchase } = await (await finalizeSucceededPaymentIntent(env, { id, metadata: metadata(extra) })).json();
  await env.DB.prepare('UPDATE purchases SET created_at = ?, refunded_at = ? WHERE purchase_id = ?').bind(created, refunded, purchase.purchaseId).run();
  return purchase.purchaseId;
}
const report = (query, who = admin) => api(`/auth/admin-sales-tax-report${query}`, who.session());

describe('the quarter', () => {
  it('turns a name into its dates, cut at midnight UTC', () => {
    expect(quarterRange('2026Q4')).toEqual({ quarter: '2026Q4', start: '2026-10-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' });
    expect(quarterRange('2027Q1')).toMatchObject({ start: '2027-01-01T00:00:00.000Z', end: '2027-04-01T00:00:00.000Z' });
    for (const bad of ['2026Q5', '2026q4', '26Q4', 'Q4', '', null, '2026Q0', '1999Q1']) expect(quarterRange(bad), String(bad)).toBeNull();
  });
});

describe('the report', () => {
  it('adds up tax collected and tax returned per location code in the quarter, and leaves out other quarters and untaxed orders', async () => {
    // Q4 2026: two orders at code 1726 / 10.55%, one at 1700 / 8.9%, one rate-0 sale; a Q3 order and an untaxed order that must not count.
    await order('pi_astr_1', { tax: 211, rate: 1055, code: 1726, created: '2026-10-02T10:00:00.000Z' });
    await order('pi_astr_2', { tax: 106, rate: 1055, code: 1726, created: '2026-12-31T23:59:59.000Z' });
    await order('pi_astr_3', { tax: 178, rate: 890, code: 1700, created: '2026-11-15T10:00:00.000Z' });
    await order('pi_astr_4', { tax: 0, rate: 0, code: 2100, created: '2026-11-16T10:00:00.000Z' });
    await order('pi_astr_5', { tax: 999, rate: 1055, code: 1726, created: '2026-09-30T23:59:59.000Z' }); // Q3
    await order('pi_astr_6', { created: '2026-11-01T10:00:00.000Z' }); // no tax at all
    // A Q3 order refunded in Q4 takes its tax off Q4, and an order made and refunded in Q4 nets to nothing.
    await order('pi_astr_7', { tax: 300, rate: 1055, code: 1726, created: '2026-08-10T10:00:00.000Z', refunded: '2026-10-20T10:00:00.000Z' });
    await order('pi_astr_8', { tax: 50, rate: 890, code: 1700, created: '2026-11-20T10:00:00.000Z', refunded: '2026-11-21T10:00:00.000Z' });

    const { response, body } = await report('?quarter=2026Q4');
    expect(response.status).toBe(200);
    expect(body.quarter).toBe('2026Q4');
    const at = (code, rate) => body.rows.find((r) => r.locationCode === code && r.rateBps === rate);
    expect(at(1726, 1055)).toMatchObject({ orders: 2, taxableSalesCents: 4000, taxCollectedCents: 317, refundedOrders: 1, taxRefundedCents: 300, netTaxCents: 17 });
    expect(at(1700, 890)).toMatchObject({ orders: 2, taxCollectedCents: 228, refundedOrders: 1, taxRefundedCents: 50, netTaxCents: 178 });
    expect(at(2100, 0)).toMatchObject({ orders: 1, taxCollectedCents: 0, netTaxCents: 0 });
    expect(body.rows.map((r) => r.locationCode)).toEqual([1700, 1726, 2100]); // by location code
    expect(body.totals).toMatchObject({ orders: 5, taxCollectedCents: 545, taxRefundedCents: 350, netTaxCents: 195 });

    const q3 = (await report('?quarter=2026Q3')).body;
    expect(q3.totals).toMatchObject({ orders: 2, taxCollectedCents: 1299, taxRefundedCents: 0 });
  });

  it('is a CSV with money as dollars and a total row, quoted where it must be', async () => {
    // `api` parses JSON, so this reads the response directly with the admin's own session headers.
    const asAdmin = admin.session();
    const response = await SELF.fetch('https://higglehaven.test/api/auth/admin-sales-tax-report?quarter=2026Q4&format=csv', { ...asAdmin, headers: { ...asAdmin.headers, 'cf-connecting-ip': `test-${crypto.randomUUID()}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(response.headers.get('content-disposition')).toContain('sales-tax-2026Q4.csv');
    const lines = (await response.text()).trim().split(/\r?\n/);
    expect(lines[0]).toBe('Quarter,Location code,Rate %,Orders,Taxable sales,Tax collected,Orders refunded,Taxable sales refunded,Tax refunded,Net tax to remit');
    expect(lines).toContain('2026Q4,1726,10.55,2,40.00,3.17,1,20.00,3.00,0.17');
    expect(lines.at(-1)).toBe('2026Q4,Total,,5,100.00,5.45,2,40.00,3.50,1.95');
  });

  it('says plainly when the quarter has nothing, and refuses a bad quarter', async () => {
    const empty = await report('?quarter=2025Q1');
    expect(empty.response.status).toBe(200);
    expect(empty.body.rows).toEqual([]);
    expect(empty.body.totals.netTaxCents).toBe(0);
    expect((await report('?quarter=nonsense')).response.status).toBe(400);
    expect((await report('')).response.status).toBe(200); // defaults to the quarter now
  });

  it('is for a full admin only: a look-only admin and an ordinary person are refused, and it reads no personal data', async () => {
    expect((await report('?quarter=2026Q4', viewer)).response.status).toBe(403);
    expect((await report('?quarter=2026Q4', person)).response.status).toBe(403);
    const unauthenticated = await api('/auth/admin-sales-tax-report?quarter=2026Q4');
    expect([401, 403]).toContain(unauthenticated.response.status);
    const text = JSON.stringify((await report('?quarter=2026Q4')).body);
    expect(text).not.toMatch(/@|buyer|address|email/i);
  });
});

describe('the report arithmetic, without a database', () => {
  it('merges the two sets, and a refund in a quarter with no collection still shows', () => {
    const { rows, totals } = buildTaxReport(
      [{ tax_location_code: 1, tax_rate_bps: 1000, orders: 2, taxable_cents: 3000, tax_cents: 300 }],
      [{ tax_location_code: 2, tax_rate_bps: 900, orders: 1, taxable_cents: 1000, tax_cents: 90 }],
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.locationCode === 2)).toMatchObject({ orders: 0, taxCollectedCents: 0, taxRefundedCents: 90, netTaxCents: -90 });
    expect(totals).toMatchObject({ taxCollectedCents: 300, taxRefundedCents: 90, netTaxCents: 210 });
  });
  it('quotes a cell with a comma or a quote', () => {
    const csv = reportCsv('2026Q4', { rows: [{ locationCode: 'a,b', rateBps: 100, orders: 1, taxableSalesCents: 100, taxCollectedCents: 1, refundedOrders: 0, refundedTaxableSalesCents: 0, taxRefundedCents: 0, netTaxCents: 1 }], totals: { orders: 1, taxableSalesCents: 100, taxCollectedCents: 1, refundedOrders: 0, refundedTaxableSalesCents: 0, taxRefundedCents: 0, netTaxCents: 1 } });
    expect(csv).toContain('"a,b"');
  });
});
