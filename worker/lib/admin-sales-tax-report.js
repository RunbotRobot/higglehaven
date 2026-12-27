// #5117 (Washington sales tax 9/9, part of #1402): the owner's quarterly report. For one calendar quarter, per location code (and rate), the
// tax collected on orders made in it, the tax returned on orders refunded in it, and what is left to remit, from the figures each order
// stored when it was made (`tax_cents`, `tax_rate_bps`, `tax_location_code`, migration 0272). It reads the stored amounts, never the
// rate service, so it says what was charged. Full admin only: it is financial (a look-only admin is refused, see worker/admin-viewer.test.js).
//
// Built for today's size ("An admin tool is built for today's size"): two grouped queries over the quarter's orders, whatever their
// number, and the whole answer is one row per location code and rate (Washington has a few hundred codes). Nothing here pages; if the
// table were ever read for a whole year at a few hundred thousand orders a quarter, the created_at filter wants an index first.
//
// Which orders count:
//  - collected: orders created in the quarter that carry a rate (`tax_rate_bps` is set, so the sale was taxed at a Washington address;
//    a rate of zero still appears, with no tax), `taxableSalesCents` = what the tax was worked out on: price plus a card's charge.
//  - refunded: orders with that rate refunded in the quarter (`refunded_at`), whenever they were made. A refund returns all of the tax
//    (owner, 2026-12-06), so the order's whole `tax_cents` comes off in the quarter it was refunded. A chargeback marks the order
//    refunded the same way. A part-refund made only in Stripe's dashboard does not mark an order, so it is not here.
// Quarters are cut at midnight UTC (the stored times are UTC); the first return is due 2027-02-01 for the quarter ending 2026-12-31. Not
// tax advice: the owner's CPA confirms which date a sale belongs to before anything is filed.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { quarterOf } from './sales-tax-rate.js';

const QUARTER_PATTERN = /^(\d{4})Q([1-4])$/;

// '2026Q4' -> { quarter, start: '2026-10-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' } (end excluded).
export function quarterRange(quarter) {
  const match = QUARTER_PATTERN.exec(String(quarter || ''));
  if (!match) return null;
  const year = Number(match[1]);
  const q = Number(match[2]);
  if (year < 2020 || year > 2100) return null;
  const startMonth = (q - 1) * 3;
  const start = new Date(Date.UTC(year, startMonth, 1));
  const end = new Date(Date.UTC(year, startMonth + 3, 1));
  return { quarter: `${year}Q${q}`, start: start.toISOString(), end: end.toISOString() };
}

const keyOf = (row) => `${row.tax_location_code ?? ''}|${row.tax_rate_bps}`;

// Pure: the two grouped result sets in, the report's rows and totals out.
export function buildTaxReport(collectedRows, refundedRows) {
  const byKey = new Map();
  const rowFor = (row) => {
    const key = keyOf(row);
    if (!byKey.has(key)) {
      byKey.set(key, {
        locationCode: row.tax_location_code ?? null, rateBps: row.tax_rate_bps,
        orders: 0, taxableSalesCents: 0, taxCollectedCents: 0, refundedOrders: 0, refundedTaxableSalesCents: 0, taxRefundedCents: 0, netTaxCents: 0,
      });
    }
    return byKey.get(key);
  };
  for (const row of collectedRows) {
    const r = rowFor(row);
    r.orders += row.orders; r.taxableSalesCents += row.taxable_cents; r.taxCollectedCents += row.tax_cents;
  }
  for (const row of refundedRows) {
    const r = rowFor(row);
    r.refundedOrders += row.orders; r.refundedTaxableSalesCents += row.taxable_cents; r.taxRefundedCents += row.tax_cents;
  }
  const rows = [...byKey.values()].map((r) => ({ ...r, netTaxCents: r.taxCollectedCents - r.taxRefundedCents }));
  rows.sort((a, b) => (a.locationCode ?? 0) - (b.locationCode ?? 0) || a.rateBps - b.rateBps);
  const totals = rows.reduce((t, r) => {
    for (const k of ['orders', 'taxableSalesCents', 'taxCollectedCents', 'refundedOrders', 'refundedTaxableSalesCents', 'taxRefundedCents', 'netTaxCents']) t[k] += r[k];
    return t;
  }, { orders: 0, taxableSalesCents: 0, taxCollectedCents: 0, refundedOrders: 0, refundedTaxableSalesCents: 0, taxRefundedCents: 0, netTaxCents: 0 });
  return { rows, totals };
}

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const dollars = (cents) => (cents / 100).toFixed(2);

// Money as dollars with two places (what a return is filled in with), the rate as a percentage; a total row last.
export function reportCsv(quarter, { rows, totals }) {
  const header = ['Quarter', 'Location code', 'Rate %', 'Orders', 'Taxable sales', 'Tax collected', 'Orders refunded', 'Taxable sales refunded', 'Tax refunded', 'Net tax to remit'];
  const line = (cells) => cells.map(csvCell).join(',');
  const out = [line(header)];
  for (const r of rows) {
    out.push(line([quarter, r.locationCode ?? '', (r.rateBps / 100).toFixed(2), r.orders, dollars(r.taxableSalesCents), dollars(r.taxCollectedCents),
      r.refundedOrders, dollars(r.refundedTaxableSalesCents), dollars(r.taxRefundedCents), dollars(r.netTaxCents)]));
  }
  out.push(line([quarter, 'Total', '', totals.orders, dollars(totals.taxableSalesCents), dollars(totals.taxCollectedCents),
    totals.refundedOrders, dollars(totals.refundedTaxableSalesCents), dollars(totals.taxRefundedCents), dollars(totals.netTaxCents)]));
  return `${out.join('\r\n')}\r\n`;
}

// GET /api/auth/admin-sales-tax-report?quarter=2026Q4[&format=csv]; the quarter defaults to the one now.
export async function handleAdminSalesTaxReport(request, db, url) {
  await requireAdmin(request, db);
  const requested = url.searchParams.get('quarter');
  const range = quarterRange(requested || quarterOf());
  if (!range) throw new HttpError('quarter must look like 2026Q4', 400);
  const [collected, refunded] = await db.batch([
    db.prepare(`
      SELECT tax_location_code, tax_rate_bps, COUNT(*) AS orders, SUM(total_cents + card_charge_cents) AS taxable_cents, SUM(tax_cents) AS tax_cents
      FROM purchases
      -- #5814: an order sold on a tab carries the tax it was sold with, which is collected when the tab is: it counts in the quarter of that
      -- moment (tab_collected_at), and not at all while it is uncollected. Every other order counts when it was made, as before.
      WHERE tax_rate_bps IS NOT NULL AND (tab_id IS NULL OR payment_intent_id IS NOT NULL)
        AND COALESCE(tab_collected_at, created_at) >= ? AND COALESCE(tab_collected_at, created_at) < ?
      GROUP BY tax_location_code, tax_rate_bps
    `).bind(range.start, range.end),
    db.prepare(`
      SELECT tax_location_code, tax_rate_bps, COUNT(*) AS orders, SUM(total_cents + card_charge_cents) AS taxable_cents, SUM(tax_cents) AS tax_cents
      FROM purchases WHERE tax_rate_bps IS NOT NULL AND (tab_id IS NULL OR payment_intent_id IS NOT NULL) AND refunded_at IS NOT NULL AND refunded_at >= ? AND refunded_at < ?
      GROUP BY tax_location_code, tax_rate_bps
    `).bind(range.start, range.end),
  ]);
  const report = buildTaxReport(collected.results, refunded.results);
  if (url.searchParams.get('format') === 'csv') {
    return new Response(reportCsv(range.quarter, report), {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="sales-tax-${range.quarter}.csv"`,
        'cache-control': 'no-store',
      },
    });
  }
  return json({
    quarter: range.quarter, from: range.start, to: range.end, ...report,
    note: 'Quarters are cut at midnight UTC. Amounts are what each order stored when it was made. Not tax advice: confirm with your accountant before filing.',
  });
}
