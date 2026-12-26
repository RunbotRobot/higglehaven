// #5745 (owner, 2026-12-25, on the Washington sales tax task #1402): "Please monitor these states when the time comes and let me know when we
// near thresholds." Every state other than Washington (which is collected from the first sale) lets a marketplace sell into it up to a threshold
// before it must register and collect that state's sales tax. The site already knows each order's delivery state (worker/lib/admin-sales-by-state.js),
// so it says so itself: once a day it reads the gross sales delivered to each state over that state's own measuring period and, when a state
// first passes 50% and then 80% of its threshold, emails the operator once (the mechanism and the daily cap of #5320; its own switch, kind
// 'state_threshold') and marks the state's row in the admin sales-by-state table. Nothing a buyer is charged changes; registering and collecting in
// a state is the owner's decision when an alert fires, and would be its own build behind its own switch.
//
// The table of thresholds, with each state's source and the date it was read, is shared/state-sales-tax-thresholds.js.
//
// BUILT FOR TODAY'S SIZE ("An admin tool is built for today's size, and says when that stops being true"): the check is one grouped query over the
// last two years of orders, once a day. When that is more than about 20,000 orders (the query reads each of them once), keep a running total per
// state and window instead, updated as each order is made.
import { appBaseUrl, sendEmail } from '../index.js';
import { renderEmail } from './email-layout.js';
import { destinationOf } from './admin-sales-by-state.js';
import { claimOperatorAlertSlot, operatorAlertRecipients, operatorAlertSwitchedOn } from './operator-alerts.js';
import { STATE_SALES_TAX_THRESHOLDS } from '../../shared/state-sales-tax-thresholds.js';

export const THRESHOLD_LEVELS = [50, 80];

const money = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

// The three windows the states measure in, as [start, end) UTC ISO times. `now` is injectable for tests.
export function thresholdWindows(now = new Date()) {
  const y = now.getUTCFullYear();
  return {
    calendarCurrent: { key: `cy-${y}`, label: `${y} so far`, start: new Date(Date.UTC(y, 0, 1)).toISOString(), end: now.toISOString() },
    calendarPrevious: { key: `cy-${y - 1}`, label: `${y - 1}`, start: new Date(Date.UTC(y - 1, 0, 1)).toISOString(), end: new Date(Date.UTC(y, 0, 1)).toISOString() },
    rolling: {
      key: `r-${y}`, label: 'the last 12 months',
      start: new Date(Date.UTC(y - 1, now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds())).toISOString(), end: now.toISOString(),
    },
  };
}

// Which of the three windows a state's measuring period reads. A period this table does not model ("other") is watched as a rolling twelve
// months, the nearest stand-in, and its row says so.
export function windowNamesFor(period) {
  if (period === 'calendar-year-current-or-previous') return ['calendarCurrent', 'calendarPrevious'];
  if (period === 'calendar-year-current') return ['calendarCurrent'];
  return ['rolling'];
}

// A share of the threshold in basis points (10000 = 100%), integer arithmetic. Dollars and transactions are each a share of their own figure;
// "or" takes the larger (either one crosses it), "and" the smaller (both must be crossed). A missing figure takes no part.
export function shareBps(entry, { salesCents, orders }) {
  const parts = [];
  if (entry.thresholdDollars) parts.push(Math.floor((salesCents * 10000) / (entry.thresholdDollars * 100)));
  if (entry.transactions) parts.push(Math.floor((orders * 10000) / entry.transactions));
  if (parts.length === 0) return 0;
  const both = entry.thresholdDollars && entry.transactions && entry.transactionsMode === 'and';
  return both ? Math.min(...parts) : Math.max(...parts);
}

export function levelFor(bps) {
  let reached = 0;
  for (const level of THRESHOLD_LEVELS) if (bps >= level * 100) reached = level;
  return reached;
}

// Pure: grouped rows in { destination_country, destination_region, window (a window name), orders, sales_cents }, the progress of every state
// that has any sales out. One entry per state: its best window's share, level and period key.
export function stateProgress(groups, now = new Date()) {
  const windows = thresholdWindows(now);
  const stats = new Map(); // `${code}|${windowName}` -> { salesCents, orders }
  for (const g of groups) {
    const where = destinationOf(g.destination_country, g.destination_region);
    if (where.kind !== 'us') continue;
    const code = where.label;
    const key = `${code}|${g.window}`;
    const have = stats.get(key) || { salesCents: 0, orders: 0 };
    have.salesCents += g.sales_cents; have.orders += g.orders;
    stats.set(key, have);
  }
  const out = [];
  for (const entry of STATE_SALES_TAX_THRESHOLDS) {
    if (entry.noSalesTax || entry.collectedFromFirstSale) continue;
    let best = null;
    for (const name of windowNamesFor(entry.period)) {
      const seen = stats.get(`${entry.code}|${name}`) || { salesCents: 0, orders: 0 };
      const bps = shareBps(entry, seen);
      if (!best || bps > best.bps) best = { bps, name, ...seen };
    }
    if (!best || (best.salesCents === 0 && best.orders === 0)) continue;
    const win = windows[best.name];
    out.push({
      code: entry.code, name: entry.name, bps: best.bps, level: levelFor(best.bps), salesCents: best.salesCents, orders: best.orders,
      period: win.key, windowLabel: win.label, thresholdDollars: entry.thresholdDollars, transactions: entry.transactions || null,
      transactionsMode: entry.transactionsMode || null, sourceUrl: entry.sourceUrl, verified: entry.verified === true,
    });
  }
  return out.sort((a, b) => b.bps - a.bps || a.code.localeCompare(b.code));
}

// Gross sales delivered to each state by window: one grouped query. "Gross" counts refunded orders too (a state's own rule says whether it
// takes returns off; the admin table shows the refunded columns beside). Orders from the start of last year, because the calendar windows
// reach back to it; the rolling window is a subset.
export async function loadStateGroups(db, now = new Date()) {
  const w = thresholdWindows(now);
  const { results } = await db.prepare(`
    SELECT destination_country, destination_region,
      SUM(CASE WHEN created_at >= ?1 AND created_at < ?2 THEN 1 ELSE 0 END) AS cc_orders,
      SUM(CASE WHEN created_at >= ?1 AND created_at < ?2 THEN total_cents + card_charge_cents ELSE 0 END) AS cc_sales,
      SUM(CASE WHEN created_at >= ?3 AND created_at < ?4 THEN 1 ELSE 0 END) AS cp_orders,
      SUM(CASE WHEN created_at >= ?3 AND created_at < ?4 THEN total_cents + card_charge_cents ELSE 0 END) AS cp_sales,
      SUM(CASE WHEN created_at >= ?5 AND created_at < ?6 THEN 1 ELSE 0 END) AS r_orders,
      SUM(CASE WHEN created_at >= ?5 AND created_at < ?6 THEN total_cents + card_charge_cents ELSE 0 END) AS r_sales
    FROM purchases WHERE total_cents > 0 AND created_at >= ?3 AND created_at < ?6
    GROUP BY destination_country, destination_region
  `).bind(w.calendarCurrent.start, w.calendarCurrent.end, w.calendarPrevious.start, w.calendarPrevious.end, w.rolling.start, w.rolling.end).all();
  const groups = [];
  for (const row of results) {
    for (const [name, o, s] of [['calendarCurrent', 'cc_orders', 'cc_sales'], ['calendarPrevious', 'cp_orders', 'cp_sales'], ['rolling', 'r_orders', 'r_sales']]) {
      groups.push({ destination_country: row.destination_country, destination_region: row.destination_region, window: name, orders: row[o] || 0, sales_cents: row[s] || 0 });
    }
  }
  return groups;
}

export async function stateThresholdProgress(db, now = new Date()) {
  return stateProgress(await loadStateGroups(db, now), now);
}

function messageFor(p, siteUrl) {
  const share = Math.round(p.bps / 100);
  const test = p.thresholdDollars ? `${money(p.thresholdDollars * 100)}${p.transactions ? (p.transactionsMode === 'and' ? ` and ${p.transactions} sales` : ` or ${p.transactions} sales`) : ''}` : `${p.transactions} sales`;
  return {
    subject: `higglehaven: sales into ${p.name} are at ${share}% of its sales tax threshold`,
    ...renderEmail({
      heading: `${p.name}: ${share}% of the way to its sales tax threshold`,
      paragraphs: [
        `Sales delivered to ${p.name} over ${p.windowLabel}: ${money(p.salesCents)} in ${p.orders} order${p.orders === 1 ? '' : 's'}. The state's threshold for a marketplace is ${test}.`,
        p.verified ? `Source: ${p.sourceUrl}` : `This state's figure is not verified against its own page yet, so read it as the common one. ${p.sourceUrl ? `Source to check: ${p.sourceUrl}` : ''}`,
        'Nothing a buyer is charged has changed. Whether and when to register and collect there is your decision; this is the notice that it is getting near.',
      ],
      action: { label: 'Open the sales by state', url: `${siteUrl}/admin/dashboard` },
    }),
  };
}

// The daily check. Resolves to the alerts it sent. Never throws (the cron passes it straight to waitUntil).
export async function checkStateSalesTaxThresholds(env, now = new Date()) {
  const sent = [];
  try {
    const db = env.DB;
    if (!env.RESEND_API_KEY) return sent; // nothing is marked told while no mail can leave, or the first alert would be lost
    if (!(await operatorAlertSwitchedOn(db, 'state_threshold'))) return sent;
    const progress = await stateThresholdProgress(db, now);
    const to = await operatorAlertRecipients(db);
    if (to.length === 0) return sent;
    for (const p of progress) {
      if (p.level === 0) continue;
      // Mark every level up to the one reached before sending: a state that jumps past 50 to 80 in a day is told once, at 80, and never told 50 later.
      let claimedTop = false;
      for (const level of THRESHOLD_LEVELS.filter((l) => l <= p.level)) {
        const marked = await db.prepare(`
          INSERT INTO state_threshold_alerts (state_code, level, period, share_bps, sales_cents, orders) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
          ON CONFLICT (state_code, level, period) DO NOTHING
        `).bind(p.code, level, p.period, p.bps, p.salesCents, p.orders).run();
        if (level === p.level) claimedTop = marked.meta.changes === 1;
      }
      if (!claimedTop) continue;
      // The same daily cap as every operator email. Over it, the marks are taken back so tomorrow's check tries again.
      if (!(await claimOperatorAlertSlot(db, null))) {
        await db.prepare('DELETE FROM state_threshold_alerts WHERE state_code = ?1 AND period = ?2 AND share_bps = ?3').bind(p.code, p.period, p.bps).run();
        break;
      }
      const message = messageFor(p, appBaseUrl(env));
      const results = await Promise.all(to.map((address) => sendEmail(env, { to: address, ...message })));
      if (results.some(Boolean)) sent.push({ code: p.code, level: p.level });
      else await db.prepare('DELETE FROM state_threshold_alerts WHERE state_code = ?1 AND period = ?2 AND share_bps = ?3').bind(p.code, p.period, p.bps).run(); // the mail did not leave: tell tomorrow
    }
  } catch (error) {
    console.error('checkStateSalesTaxThresholds failed', error);
  }
  return sent;
}
