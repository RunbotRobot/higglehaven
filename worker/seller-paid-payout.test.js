// #5910 (leaf 5): the paid payout, "take it now". Stripe is answered locally and every request it is asked is recorded.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { paidPayoutQuote, takePaidPayout, paidRunId } from './lib/seller-paid-payout.js';
import { providerPayoutChargeCents } from './lib/provider-payout-charges.js';
import { payoutMonth } from './lib/seller-payout-job.js';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

const NOW = Date.parse('2026-12-28T12:00:00Z');
const MONTH = payoutMonth(NOW);
let counter = 0;
async function seller(label, accountId, transfers = []) {
  const s = await signupSeller(`${label}${counter += 1}`);
  await env.DB.prepare(`UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?`).bind(accountId, s.sellerId).run();
  const row = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(s.sellerId).first();
  let n = 0;
  for (const t of transfers) {
    n += 1;
    await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, stripe_transfer_id, created_at) VALUES (?, 'i', 't', NULL, ?, 'x', 100, 1, 100, 3, 1, 1, ?, ?)`)
      .bind(`${s.sellerId}-p${n}`, s.sellerId, t.id, `2026-12-${String(10 + n).padStart(2, '0')}T00:00:00.000Z`).run();
  }
  return { ...s, row };
}

// `transfers` maps a transfer id to { amount, reversed }. Reversals made are kept on it with their metadata.
function fakeStripe(balances, transfers, calls, { payoutStatus = 200, reversalStatus = 200 } = {}) {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';
    const headers = init.headers || {};
    const account = headers['stripe-account'];
    if (url === 'https://api.stripe.com/v1/balance' && method === 'GET') {
      calls.push({ what: 'balance' });
      return new Response(JSON.stringify({ available: [{ currency: 'usd', amount: balances[account] ?? 0 }] }), { status: 200 });
    }
    let m = url.match(/^https:\/\/api\.stripe\.com\/v1\/transfers\/(tr_[A-Za-z0-9_]+)\/reversals(\?limit=100)?$/);
    if (m && method === 'GET') return new Response(JSON.stringify({ data: transfers[m[1]].list }), { status: 200 });
    if (m && method === 'POST') {
      const body = new URLSearchParams(String(init.body));
      const amount = Number(body.get('amount'));
      calls.push({ what: 'reversal', transfer: m[1], amount, run: body.get('metadata[payoutRun]'), key: headers['idempotency-key'] });
      const answer = typeof reversalStatus === 'function' ? reversalStatus(m[1]) : reversalStatus;
      if (answer !== 200) return new Response(JSON.stringify({ error: { message: 'no' } }), { status: answer });
      transfers[m[1]].reversed += amount;
      transfers[m[1]].list.push({ id: `trr_${amount}`, amount, metadata: { payoutRun: body.get('metadata[payoutRun]'), payoutEntry: body.get('metadata[payoutEntry]') } });
      return new Response(JSON.stringify({ id: 'trr_1' }), { status: 200 });
    }
    m = url.match(/^https:\/\/api\.stripe\.com\/v1\/transfers\/(tr_[A-Za-z0-9_]+)$/);
    if (m && method === 'GET' && !transfers[m[1]]) return new Response(JSON.stringify({ error: { message: 'No such transfer' } }), { status: 404 });
    if (m && method === 'GET') return new Response(JSON.stringify({ id: m[1], amount: transfers[m[1]].amount, amount_reversed: transfers[m[1]].reversed }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/payouts' && method === 'POST') {
      const body = new URLSearchParams(String(init.body));
      calls.push({ what: 'payout', account, amount: Number(body.get('amount')), runId: body.get('metadata[run_id]') });
      return new Response(JSON.stringify(payoutStatus === 200 ? { id: 'po_paid_1' } : { error: { message: 'no' } }), { status: payoutStatus });
    }
    return originalFetch(input, init);
  };
}
const t = (amount, reversed = 0) => ({ amount, reversed, list: [] });
const turnOn = () => { env.STRIPE_SECRET_KEY = 'test-stripe-key'; env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true'; };
const runRow = (sellerId) => env.DB.prepare('SELECT * FROM seller_payout_runs WHERE run_id = ?').bind(paidRunId(sellerId, MONTH)).first();

describe('the paid payout', () => {
  it('is closed while the switch is off, and asks the provider nothing', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const s = await seller('pdoff', 'acct_pd_off', [{ id: 'tr_off' }]);
    const calls = [];
    fakeStripe({ acct_pd_off: 5000 }, { tr_off: t(500) }, calls);
    expect((await paidPayoutQuote(env, env.DB, s.row, NOW)).available).toBe(false);
    await expect(takePaidPayout(env, env.DB, s.row, 300, NOW)).rejects.toMatchObject({ status: 409 });
    expect(calls).toEqual([]);
  });

  it('quotes the provider charge for the balance, the first of the month with the $2, and sends the rest', async () => {
    turnOn();
    const s = await seller('pdq', 'acct_pd_q', [{ id: 'tr_q1' }]);
    const calls = [];
    fakeStripe({ acct_pd_q: 5000 }, { tr_q1: t(4000) }, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    expect(quote).toMatchObject({ available: true, availableCents: 5000, chargeCents: providerPayoutChargeCents(5000, { firstThisMonth: true }), sendCents: 5000 - providerPayoutChargeCents(5000, { firstThisMonth: true }) });
  });

  it('takes the charge from the seller\'s Transfers, then sends the rest, once', async () => {
    turnOn();
    const s = await seller('pdgo', 'acct_pd_go', [{ id: 'tr_go1' }, { id: 'tr_go2' }]);
    const calls = [];
    // The newest purchase is p2 (tr_go2): its Transfer holds only 100, so the charge (about $2.38) spills onto the older one.
    const transfers = { tr_go1: t(1000), tr_go2: t(100) };
    fakeStripe({ acct_pd_go: 5000 }, transfers, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    const done = await takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW);
    expect(done).toEqual({ sentCents: quote.sendCents, chargeCents: quote.chargeCents });
    const reversals = calls.filter((c) => c.what === 'reversal');
    expect(reversals.map((r) => r.transfer)).toEqual(['tr_go2', 'tr_go1']);
    expect(reversals.reduce((sum, r) => sum + r.amount, 0)).toBe(quote.chargeCents);
    expect(reversals.every((r) => r.run === paidRunId(s.sellerId, MONTH))).toBe(true);
    expect(calls.filter((c) => c.what === 'payout')).toEqual([{ what: 'payout', account: 'acct_pd_go', amount: quote.sendCents, runId: paidRunId(s.sellerId, MONTH) }]);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'sent', kind: 'paid', fee_taken_cents: quote.chargeCents, stripe_payout_id: 'po_paid_1' });
    // a second one this month is refused with a sentence
    await expect(takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW)).rejects.toThrow(/already taken a payout on request this month/);
    expect(calls.filter((c) => c.what === 'payout')).toHaveLength(1);
  });

  it('a Transfer the provider does not know is skipped, and the charge is taken from the others', async () => {
    turnOn();
    const s = await seller('pdun', 'acct_pd_un', [{ id: 'tr_un1' }, { id: 'tr_unknown' }]); // the unknown one is the newest
    const calls = [];
    fakeStripe({ acct_pd_un: 5000 }, { tr_un1: t(1000) }, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    const done = await takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW);
    expect(done.sentCents).toBe(quote.sendCents);
    expect(calls.filter((c) => c.what === 'reversal').map((r) => r.transfer)).toEqual(['tr_un1']);
  });

  it('refuses when the charge the seller saw is not the charge now, before anything is taken', async () => {
    turnOn();
    const s = await seller('pdstale', 'acct_pd_stale', [{ id: 'tr_st' }]);
    const calls = [];
    fakeStripe({ acct_pd_stale: 5000 }, { tr_st: t(4000) }, calls);
    await expect(takePaidPayout(env, env.DB, s.row, 1, NOW)).rejects.toThrow(/charge is now/);
    expect(calls.filter((c) => c.what === 'reversal' || c.what === 'payout')).toEqual([]);
  });

  it('refuses a balance too small to send anything after the charge', async () => {
    turnOn();
    const s = await seller('pdsmall', 'acct_pd_small', [{ id: 'tr_sm' }]);
    const calls = [];
    fakeStripe({ acct_pd_small: 300 }, { tr_sm: t(300) }, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    expect(quote.available).toBe(false);
    expect(quote.reason).toMatch(/too little left to send/);
  });

  it('takes nothing when the Transfers cannot cover the whole charge', async () => {
    turnOn();
    const s = await seller('pdshort', 'acct_pd_short', [{ id: 'tr_sh' }]);
    const calls = [];
    fakeStripe({ acct_pd_short: 5000 }, { tr_sh: t(150) }, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    await expect(takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW)).rejects.toThrow(/nothing was sent and nothing was taken/);
    expect(calls.filter((c) => c.what === 'reversal' || c.what === 'payout')).toEqual([]);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'failed', fee_taken_cents: 0 });
  });

  it('after a payout the provider refused, a retry takes no second charge and sends once', async () => {
    turnOn();
    const s = await seller('pdretry', 'acct_pd_retry', [{ id: 'tr_rt' }]);
    const calls = [];
    const transfers = { tr_rt: t(4000) };
    fakeStripe({ acct_pd_retry: 5000 }, transfers, calls, { payoutStatus: 400 });
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    await expect(takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW)).rejects.toThrow(/charge is already set aside/);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'failed', fee_taken_cents: quote.chargeCents });
    // the balance now holds what the reversal left
    calls.length = 0;
    fakeStripe({ acct_pd_retry: 5000 - quote.chargeCents }, transfers, calls);
    const again = await paidPayoutQuote(env, env.DB, s.row, NOW);
    expect(again).toMatchObject({ available: true, chargeCents: quote.chargeCents, sendCents: 5000 - quote.chargeCents });
    await takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW);
    expect(calls.filter((c) => c.what === 'reversal')).toEqual([]);
    expect(calls.filter((c) => c.what === 'payout')).toHaveLength(1);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'sent', attempts: 2 });
  });

  it('two requests at once take the charge once and send one payout', async () => {
    turnOn();
    const s = await seller('pdrace', 'acct_pd_race', [{ id: 'tr_rc1' }, { id: 'tr_rc2' }]);
    const calls = [];
    fakeStripe({ acct_pd_race: 5000 }, { tr_rc1: t(1000), tr_rc2: t(100) }, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    const both = await Promise.allSettled([
      takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW),
      takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(calls.filter((c) => c.what === 'payout')).toHaveLength(1);
    expect(calls.filter((c) => c.what === 'reversal').reduce((sum, r) => sum + r.amount, 0)).toBe(quote.chargeCents);
  });

  it('a run that stops part-way keeps what was taken, says so, and finishes later without taking it again', async () => {
    turnOn();
    const s = await seller('pdpart', 'acct_pd_part', [{ id: 'tr_pt1' }, { id: 'tr_pt2' }]);
    const calls = [];
    const transfers = { tr_pt1: t(1000), tr_pt2: t(100) };
    let refuse = true;
    fakeStripe({ acct_pd_part: 5000 }, transfers, calls, { reversalStatus: (id) => (refuse && id === 'tr_pt1' ? 400 : 200) });
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    // the newest Transfer (tr_pt2, $1.00) is taken from first; the older one then refuses
    await expect(takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW)).rejects.toThrow(/took \$1\.00 of the payment provider's charge/);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'failed', fee_taken_cents: 100 });
    expect(calls.filter((c) => c.what === 'payout')).toEqual([]);
    // later: the older Transfer accepts, only the rest is taken, and the payout goes out under the same charge
    refuse = false;
    calls.length = 0;
    const balanceAfter = 5000 - 100;
    fakeStripe({ acct_pd_part: balanceAfter }, transfers, calls);
    const again = await paidPayoutQuote(env, env.DB, s.row, NOW);
    expect(again).toMatchObject({ available: true, chargeCents: quote.chargeCents, sendCents: balanceAfter - (quote.chargeCents - 100) });
    await takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW);
    expect(calls.filter((c) => c.what === 'reversal').reduce((sum, r) => sum + r.amount, 0)).toBe(quote.chargeCents - 100);
    expect(calls.filter((c) => c.what === 'payout')).toHaveLength(1);
    expect(await runRow(s.sellerId)).toMatchObject({ state: 'sent', fee_taken_cents: quote.chargeCents });
  });

  it('two entries on one Transfer for the same amount are two reversals', async () => {
    turnOn();
    const s = await seller('pdsame', 'acct_pd_same', [{ id: 'tr_sm1' }]);
    const calls = [];
    const transfers = { tr_sm1: t(1000) };
    fakeStripe({ acct_pd_same: 5000 }, transfers, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    // Hand the run a stored plan of one landed entry for half the charge, so the rest is the very same amount on the same Transfer.
    const half = quote.chargeCents / 2;
    expect(Number.isInteger(half)).toBe(true);
    const runId = paidRunId(s.sellerId, MONTH);
    await env.DB.prepare(`INSERT INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state, fee_taken_cents, fee_plan_json, attempts)
      VALUES (?, ?, 'acct_pd_same', ?, 'paid', ?, ?, 'failed', ?, ?, 1)`).bind(runId, s.sellerId, MONTH, 5000 - quote.chargeCents, quote.chargeCents, half, JSON.stringify([{ id: 'tr_sm1', amount: half, n: 1 }])).run();
    transfers.tr_sm1.reversed = half;
    transfers.tr_sm1.list.push({ id: 'trr_a', amount: half, metadata: { payoutRun: runId, payoutEntry: '1' } });
    fakeStripe({ acct_pd_same: 5000 - half }, transfers, calls);
    await takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW);
    const made = calls.filter((c) => c.what === 'reversal');
    expect(made.reduce((sum, r) => sum + r.amount, 0)).toBe(half);
  });

  it('a run carried over from an earlier month is this month\'s, so a second one is refused', async () => {
    turnOn();
    const s = await seller('pdcarry', 'acct_pd_carry', [{ id: 'tr_cy1' }]);
    const calls = [];
    const transfers = { tr_cy1: t(2000, 100) };
    transfers.tr_cy1.list.push({ id: 'trr_c', amount: 100, metadata: { payoutRun: 'payout-old-paid', payoutEntry: '1' } });
    await env.DB.prepare(`INSERT INTO seller_payout_runs (run_id, seller_id, stripe_account_id, month, kind, amount_cents, provider_charge_cents, state, fee_taken_cents, fee_plan_json, attempts)
      VALUES ('payout-old-paid', ?, 'acct_pd_carry', '2026-11', 'paid', 4000, 238, 'failed', 100, ?, 1)`).bind(s.sellerId, JSON.stringify([{ id: 'tr_cy1', amount: 100, n: 1 }])).run();
    fakeStripe({ acct_pd_carry: 4900 }, transfers, calls);
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    expect(quote).toMatchObject({ available: true, chargeCents: 238 });
    await takePaidPayout(env, env.DB, s.row, 238, NOW);
    expect(await env.DB.prepare(`SELECT month, state FROM seller_payout_runs WHERE run_id = 'payout-old-paid'`).first()).toEqual({ month: MONTH, state: 'sent' });
    expect((await paidPayoutQuote(env, env.DB, s.row, NOW)).reason).toMatch(/already taken a payout on request this month/);
  });

  it('a provider error during the reversals reaches the seller as our sentence, and the run stays safe', async () => {
    turnOn();
    const s = await seller('pdprov', 'acct_pd_prov', [{ id: 'tr_pv1' }]);
    const calls = [];
    fakeStripe({ acct_pd_prov: 5000 }, { tr_pv1: t(1000) }, calls, { reversalStatus: 503 });
    const quote = await paidPayoutQuote(env, env.DB, s.row, NOW);
    await expect(takePaidPayout(env, env.DB, s.row, quote.chargeCents, NOW)).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/could not reach the payment provider just now\. Nothing was lost/) });
    expect((await runRow(s.sellerId)).locked_at).toBeNull();
  });

  it('the route answers a quote, and a person with no payout account is told to finish setting up', async () => {
    turnOn();
    const s = await signupSeller(`pdroute${counter += 1}`);
    const refused = await api('/sellers/me/payout-now', s.session());
    expect(refused.response.status).toBe(200);
    expect(refused.body).toMatchObject({ available: false, reason: 'Finish setting up payouts first.' });
    expect((await api('/sellers/me/payout-now')).response.status).toBe(401);
  });
});
