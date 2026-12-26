// #5117 (Washington sales tax 9/9, part of #1402): sales by destination state, for the owner to see when a state's threshold for
// collecting its tax is near. Count and dollars of orders per state for two windows: the last twelve months up to now, and the calendar
// year (UTC). Built from each order's own `destination_country` and `destination_region` (migration 0279), which survive the address
// being cleared. Full admin only: it is financial (a look-only admin is refused, see worker/admin-viewer.test.js).
//
// What counts: orders with a price (a free product is not a sale), not left out for being refunded: refunded orders are shown in their own
// columns (`refundedOrders`, `refundedCents`) so the owner can read gross or net as a state's rule asks. Dollars are what the order was
// charged for the product before any sales tax: price (shipping is inside it) plus a card's charge, the same base the tax is worked out on.
//
// Where an order goes:
//  - a United States state, district or territory (any spelling, `shared/us-states.js`) -> that two-letter code;
//  - a United States address whose state matches nothing -> "Unrecognised US state", with the distinct typed values listed so a typo is seen;
//  - another country -> its country text as typed (upper-cased), one row each;
//  - no address (a digital good) -> "No destination recorded".
// Built for today's size: two grouped queries over the window's orders, merged here; the groups are the distinct strings people typed, a few
// hundred at most. Not tax advice: whether a state counts gross or net, and which transactions, is that state's rule and the owner's CPA's.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { normalizeUsState, isUnitedStatesCountry } from '../../shared/us-states.js';

export const NO_DESTINATION = 'No destination recorded';
export const UNRECOGNISED_US_STATE = 'Unrecognised US state';

// Where one stored (country, region) pair goes: { key, label, kind } with kind 'us' | 'other' | 'unrecognised' | 'none'.
export function destinationOf(country, region) {
  const hasCountry = typeof country === 'string' && country.trim() !== '';
  const hasRegion = typeof region === 'string' && region.trim() !== '';
  if (!hasCountry && !hasRegion) return { key: 'none', label: NO_DESTINATION, kind: 'none' };
  // A region with no country (an older order): read as the United States only when it is a state we know.
  if (!hasCountry) {
    const code = normalizeUsState(region);
    return code ? { key: `US-${code}`, label: code, kind: 'us' } : { key: 'none', label: NO_DESTINATION, kind: 'none' };
  }
  if (isUnitedStatesCountry(country)) {
    const code = hasRegion ? normalizeUsState(region) : null;
    return code ? { key: `US-${code}`, label: code, kind: 'us' } : { key: 'US-?', label: UNRECOGNISED_US_STATE, kind: 'unrecognised' };
  }
  const name = country.trim().toUpperCase();
  return { key: `X-${name}`, label: name, kind: 'other' };
}

// Pure: the grouped rows of one window in, the report rows out (largest dollars first, then label).
export function buildSalesByState(groups) {
  const byKey = new Map();
  for (const g of groups) {
    const where = destinationOf(g.destination_country, g.destination_region);
    if (!byKey.has(where.key)) byKey.set(where.key, { destination: where.label, kind: where.kind, orders: 0, salesCents: 0, refundedOrders: 0, refundedCents: 0, typedValues: new Set() });
    const row = byKey.get(where.key);
    row.orders += g.orders; row.salesCents += g.sales_cents; row.refundedOrders += g.refunded_orders; row.refundedCents += g.refunded_cents;
    if (where.kind === 'unrecognised' && g.destination_region) row.typedValues.add(String(g.destination_region).trim());
  }
  const rows = [...byKey.values()].map(({ typedValues, ...row }) => (typedValues.size ? { ...row, typedValues: [...typedValues].sort() } : row));
  rows.sort((a, b) => b.salesCents - a.salesCents || a.destination.localeCompare(b.destination));
  const totals = rows.reduce((t, r) => ({ orders: t.orders + r.orders, salesCents: t.salesCents + r.salesCents, refundedOrders: t.refundedOrders + r.refundedOrders, refundedCents: t.refundedCents + r.refundedCents }),
    { orders: 0, salesCents: 0, refundedOrders: 0, refundedCents: 0 });
  return { rows, totals };
}

// The two windows, as [start, end) in UTC ISO times. `now` is injectable for tests; `year` picks another calendar year.
export function salesWindows(now = new Date(), year = null) {
  const y = year ?? now.getUTCFullYear();
  const rollingStart = new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()));
  return {
    rolling12Months: { start: rollingStart.toISOString(), end: now.toISOString() },
    calendarYear: { year: y, start: new Date(Date.UTC(y, 0, 1)).toISOString(), end: new Date(Date.UTC(y + 1, 0, 1)).toISOString() },
  };
}

const dollars = (cents) => (cents / 100).toFixed(2);
const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
export function salesByStateCsv(windowName, { rows, totals }) {
  const line = (cells) => cells.map(csvCell).join(',');
  const out = [line(['Window', 'Destination', 'Orders', 'Sales', 'Orders refunded', 'Refunded', 'Typed values not recognised'])];
  for (const r of rows) out.push(line([windowName, r.destination, r.orders, dollars(r.salesCents), r.refundedOrders, dollars(r.refundedCents), (r.typedValues || []).join('; ')]));
  out.push(line([windowName, 'Total', totals.orders, dollars(totals.salesCents), totals.refundedOrders, dollars(totals.refundedCents), '']));
  return `${out.join('\r\n')}\r\n`;
}

const GROUP_SQL = `
  SELECT destination_country, destination_region, COUNT(*) AS orders, SUM(total_cents + card_charge_cents) AS sales_cents,
         SUM(CASE WHEN refunded_at IS NOT NULL THEN 1 ELSE 0 END) AS refunded_orders,
         SUM(CASE WHEN refunded_at IS NOT NULL THEN total_cents + card_charge_cents ELSE 0 END) AS refunded_cents
  FROM purchases WHERE total_cents > 0 AND created_at >= ? AND created_at < ?
  GROUP BY destination_country, destination_region
`;

// GET /api/auth/admin-sales-by-state[?year=2026][&window=rolling|year&format=csv]
export async function handleAdminSalesByState(request, db, url, now = new Date()) {
  await requireAdmin(request, db);
  const yearParam = url.searchParams.get('year');
  let year = null;
  if (yearParam !== null) {
    if (!/^\d{4}$/.test(yearParam) || Number(yearParam) < 2020 || Number(yearParam) > 2100) throw new HttpError('year must look like 2026', 400);
    year = Number(yearParam);
  }
  const windows = salesWindows(now, year);
  const [rolling, calendar] = await db.batch([
    db.prepare(GROUP_SQL).bind(windows.rolling12Months.start, windows.rolling12Months.end),
    db.prepare(GROUP_SQL).bind(windows.calendarYear.start, windows.calendarYear.end),
  ]);
  const reports = { rolling12Months: buildSalesByState(rolling.results), calendarYear: buildSalesByState(calendar.results) };
  if (url.searchParams.get('format') === 'csv') {
    const which = url.searchParams.get('window') === 'year' ? 'calendarYear' : 'rolling12Months';
    const name = which === 'calendarYear' ? `Calendar year ${windows.calendarYear.year}` : 'Last 12 months';
    return new Response(salesByStateCsv(name, reports[which]), {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="sales-by-state-${which === 'calendarYear' ? windows.calendarYear.year : 'last-12-months'}.csv"`,
        'cache-control': 'no-store',
      },
    });
  }
  // #5745: each state's progress toward its sales tax threshold (its own measuring period), for the marked rows. Imported here, not at the top,
  // because state-threshold-alerts.js reads destinationOf from this module.
  const { stateThresholdProgress } = await import('./state-threshold-alerts.js');
  const stateThresholds = await stateThresholdProgress(db, now);
  return json({
    windows,
    stateThresholds,
    rolling12Months: reports.rolling12Months,
    calendarYear: reports.calendarYear,
    note: 'A free product is not counted. Dollars are the price before sales tax (shipping inside it, plus a card charge). Orders made before destinations were recorded, and digital goods, have no destination. Not tax advice: each state decides what counts toward its threshold.',
  });
}
