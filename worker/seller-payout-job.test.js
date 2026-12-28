// #5910 (leaf 4): the daily job that pays a seller on a manual schedule once their balance reaches the break-even floor, at most once a
// month, behind SELLER_PAYOUT_SCHEDULE_ENABLED. Stripe is answered locally; every request it is asked is recorded.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { sweepSellerPayouts, payoutMonth, payoutRunId } from './lib/seller-payout-job.js';
import { payoutFloorCents } from './lib/provider-payout-charges.js';
import { signupSeller } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

const NOW = Date.parse('2026-12-28T03:00:00Z');
let counter = 0;
async function sellerOnManual(label, accountId) {
  const seller = await signupSeller(`${label}${counter += 1}`);
  await env.DB.prepare(`UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?`).bind(accountId, seller.sellerId).run();
  return seller;
}

// Stripe, answered locally. `accounts` maps an account id to its available balance in cents; `payoutAnswer` says what a POST to payouts gets.
function fakeStripe(accounts, calls, { payoutAnswer = () => ({ status: 200, body: { id: 'po_1' } }), recentPayouts = [], payoutStatuses = {} } = {}) {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = init.headers || {};
    const account = headers['stripe-account'];
    if (url === 'https://api.stripe.com/v1/balance' && (init.method || 'GET') === 'GET') {
      calls.push({ what: 'balance', account });
      return new Response(JSON.stringify({ available: [{ currency: 'usd', amount: accounts[account] ?? 0 }] }), { status: 200 });
    }
    const one = url.match(/^https:\/\/api\.stripe\.com\/v1\/payouts\/(po_[A-Za-z0-9_]+)$/);
    if (one && (init.method || 'GET') === 'GET') {
      calls.push({ what: 'payout-status', account, id: one[1] });
      return new Response(JSON.stringify({ id: one[1], status: payoutStatuses[one[1]] || 'pending' }), { status: 200 });
    }
    if (url === 'https://api.stripe.com/v1/payouts?limit=10') {
      calls.push({ what: 'recent', account });
      return new Response(JSON.stringify({ data: recentPayouts }), { status: 200 });
    }
    if (url === 'https://api.stripe.com/v1/payouts' && init.method === 'POST') {
      const body = new URLSearchParams(String(init.body));
      calls.push({ what: 'payout', account, amount: Number(body.get('amount')), runId: body.get('metadata[run_id]'), attempt: body.get('metadata[attempt]'), key: headers['idempotency-key'] });
      const answer = payoutAnswer(calls.filter((c) => c.what === 'payout').length);
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }
    return originalFetch(input, init);
  };
}
const turnOn = () => { env.STRIPE_SECRET_KEY = 'test-stripe-key'; env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true'; };
const runRow = (sellerId) => env.DB.prepare('SELECT * FROM seller_payout_runs WHERE seller_id = ?').bind(sellerId).first();

describe('the payout job', () => {
  it('does nothing and asks the provider nothing while the switch is off', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const seller = await sellerOnManual('poff', 'acct_off');
    const calls = [];
    fakeStripe({ acct_off: 99999999 }, calls);
    expect(await sweepSellerPayouts(env, NOW)).toEqual({ looked: 0, paid: 0 });
    expect(calls).toEqual([]);
    expect(await runRow(seller.sellerId)).toBeNull();
  });

  it('leaves a balance below the floor alone (and notes when it was looked at)', async () => {
    turnOn();
    const seller = await sellerOnManual('plow', 'acct_low');
    const calls = [];
    fakeStripe({ acct_low: payoutFloorCents() - 1 }, calls);
    await sweepSellerPayouts(env, NOW);
    expect(calls.filter((c) => c.what === 'payout')).toEqual([]);
    expect(await runRow(seller.sellerId)).toBeNull();
    const check = await env.DB.prepare('SELECT * FROM seller_payout_checks WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(check.last_available_cents).toBe(payoutFloorCents() - 1);
  });

  it('pays the whole balance once it reaches the floor, and not a second time in the month', async () => {
    turnOn();
    const seller = await sellerOnManual('pfull', 'acct_full');
    const calls = [];
    const balance = payoutFloorCents() + 1234;
    fakeStripe({ acct_full: balance }, calls);
    const first = await sweepSellerPayouts(env, NOW);
    expect(first.paid).toBe(1);
    const payouts = calls.filter((c) => c.what === 'payout' && c.account === 'acct_full');
    expect(payouts).toEqual([{ what: 'payout', account: 'acct_full', amount: balance, runId: payoutRunId(seller.sellerId, '2026-12'), attempt: '1', key: `seller-payout:${payoutRunId(seller.sellerId, '2026-12')}` }]);
    const row = await runRow(seller.sellerId);
    expect(row).toMatchObject({ state: 'sent', month: '2026-12', kind: 'free', amount_cents: balance, stripe_payout_id: 'po_1' });
    expect(row.provider_charge_cents).toBeGreaterThan(200);
    // the same month, later: the seller is not even looked at
    calls.length = 0;
    await sweepSellerPayouts(env, NOW + 6 * 3600 * 1000);
    expect(calls.filter((c) => c.account === 'acct_full' && c.what !== 'payout-status')).toEqual([]); // not looked at again (its payout is only asked about until it is paid)
    // the next month it is paid again
    const next = Date.parse('2027-01-02T03:00:00Z');
    expect(payoutMonth(next)).toBe('2027-01');
    await sweepSellerPayouts(env, next);
    expect(calls.filter((c) => c.what === 'payout' && c.account === 'acct_full')).toHaveLength(1);
  });

  it('tries again under a new key after the provider refused, from the balance as it then stands', async () => {
    turnOn();
    const seller = await sellerOnManual('prefuse', 'acct_refuse');
    const calls = [];
    const balance = payoutFloorCents() + 500;
    fakeStripe({ acct_refuse: balance }, calls, { payoutAnswer: (n) => (n === 1 ? { status: 400, body: { error: { message: 'bank account problem' } } } : { status: 200, body: { id: 'po_2' } }) });
    await sweepSellerPayouts(env, NOW);
    expect((await runRow(seller.sellerId)).state).toBe('failed');
    await sweepSellerPayouts(env, NOW + 24 * 3600 * 1000);
    const row = await runRow(seller.sellerId);
    expect(row).toMatchObject({ state: 'sent', stripe_payout_id: 'po_2', attempts: 2 });
    const keys = calls.filter((c) => c.what === 'payout' && c.account === 'acct_refuse').map((c) => c.key);
    expect(keys).toEqual([`seller-payout:${row.run_id}`, `seller-payout:${row.run_id}:2`]);
  });

  it('finds a payout whose answer was lost, and does not make a second one', async () => {
    turnOn();
    const seller = await sellerOnManual('plost', 'acct_lost');
    const calls = [];
    const balance = payoutFloorCents() + 10;
    const runId = payoutRunId(seller.sellerId, '2026-12');
    fakeStripe({ acct_lost: balance }, calls, { payoutAnswer: () => ({ status: 500, body: { error: { message: 'timeout' } } }), recentPayouts: [{ id: 'po_made', status: 'pending', metadata: { run_id: runId, attempt: '1' } }] });
    await sweepSellerPayouts(env, NOW);
    expect((await runRow(seller.sellerId)).state).toBe('started'); // the answer was lost: it may have been sent
    await sweepSellerPayouts(env, NOW + 24 * 3600 * 1000);
    expect(await runRow(seller.sellerId)).toMatchObject({ state: 'sent', stripe_payout_id: 'po_made' });
    expect(calls.filter((c) => c.what === 'payout' && c.account === 'acct_lost')).toHaveLength(1);
  });

  it('does not pay a suspended seller, or one whose account is not complete', async () => {
    turnOn();
    const suspended = await sellerOnManual('psusp', 'acct_susp');
    const unfinished = await sellerOnManual('punfin', 'acct_unfin');
    await env.DB.prepare(`UPDATE sellers SET stripe_onboarding_status = 'pending' WHERE seller_id = ?`).bind(unfinished.sellerId).run();
    const user = await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(suspended.sellerId).first();
    await env.DB.prepare(`INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES (?, ?, 'admin-x', 'test', '2027-01-30T00:00:00Z')`)
      .bind(`susp-${counter}`, user.user_id).run();
    const calls = [];
    fakeStripe({ acct_susp: payoutFloorCents() * 2, acct_unfin: payoutFloorCents() * 2 }, calls);
    await sweepSellerPayouts(env, NOW);
    expect(calls.filter((c) => c.what === 'payout')).toEqual([]);
    expect(await runRow(suspended.sellerId)).toBeNull();
    expect(await runRow(unfinished.sellerId)).toBeNull();
  });

  it('is not starved by suspended sellers: they are left out of the five that are looked at', async () => {
    turnOn();
    const calls = [];
    const accounts = {};
    for (let i = 0; i < 6; i += 1) {
      const sus = await sellerOnManual('pstarve', `acct_starve_${i}`);
      const user = await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(sus.sellerId).first();
      await env.DB.prepare(`INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES (?, ?, 'admin-x', 'test', '2027-01-30T00:00:00Z')`).bind(`starve-${i}-${counter}`, user.user_id).run();
    }
    const good = await sellerOnManual('pgood', 'acct_good_after');
    accounts.acct_good_after = payoutFloorCents() + 1;
    fakeStripe(accounts, calls);
    await sweepSellerPayouts(env, NOW);
    expect(await runRow(good.sellerId)).toMatchObject({ state: 'sent' });
    expect(calls.filter((c) => c.what === 'balance' && c.account.startsWith('acct_starve_'))).toEqual([]);
  });

  it('counts a payout the provider accepted and then failed as not paid, and pays again under a new key', async () => {
    turnOn();
    const seller = await sellerOnManual('pbad', 'acct_bad');
    // the other tests' payouts are settled, so this run is among the few the job asks about each day (five a run)
    await env.DB.prepare(`UPDATE seller_payout_runs SET paid_confirmed_at = '2026-12-01T00:00:00Z' WHERE paid_confirmed_at IS NULL`).run();
    const calls = [];
    const statuses = {};
    fakeStripe({ acct_bad: payoutFloorCents() + 99 }, calls, { payoutAnswer: (n) => ({ status: 200, body: { id: `po_try${n}`, status: 'pending' } }), payoutStatuses: statuses });
    await sweepSellerPayouts(env, NOW);
    expect(await runRow(seller.sellerId)).toMatchObject({ state: 'sent', stripe_payout_id: 'po_try1', paid_confirmed_at: null });
    statuses.po_try1 = 'failed'; // the bank refused it a day later
    await sweepSellerPayouts(env, NOW + 24 * 3600 * 1000);
    const row = await runRow(seller.sellerId);
    expect(row).toMatchObject({ state: 'sent', stripe_payout_id: 'po_try2', attempts: 2 });
    const keys = calls.filter((c) => c.what === 'payout' && c.account === 'acct_bad').map((c) => c.key);
    expect(keys).toEqual([`seller-payout:${row.run_id}`, `seller-payout:${row.run_id}:2`]);
    statuses.po_try2 = 'paid';
    await sweepSellerPayouts(env, NOW + 48 * 3600 * 1000);
    expect((await runRow(seller.sellerId)).paid_confirmed_at).not.toBeNull();
    // and a paid payout is not asked about again
    const asked = () => calls.filter((c) => c.what === 'payout-status' && c.account === 'acct_bad').length;
    const before = asked();
    await sweepSellerPayouts(env, NOW + 72 * 3600 * 1000);
    expect(asked()).toBe(before);
  });

  it('treats a payout answered as failed at once as a refusal', async () => {
    turnOn();
    const seller = await sellerOnManual('pfailnow', 'acct_failnow');
    const calls = [];
    fakeStripe({ acct_failnow: payoutFloorCents() + 5 }, calls, { payoutAnswer: (n) => ({ status: 200, body: { id: `po_f${n}`, status: n === 1 ? 'failed' : 'pending' } }) });
    await sweepSellerPayouts(env, NOW);
    expect((await runRow(seller.sellerId)).state).toBe('failed');
    await sweepSellerPayouts(env, NOW + 24 * 3600 * 1000);
    expect(await runRow(seller.sellerId)).toMatchObject({ state: 'sent', stripe_payout_id: 'po_f2', attempts: 2 });
  });

  it('does not send again under the old key when the only payout a lost answer made has failed', async () => {
    turnOn();
    const seller = await sellerOnManual('plostbad', 'acct_lostbad');
    const calls = [];
    const runId = payoutRunId(seller.sellerId, '2026-12');
    fakeStripe({ acct_lostbad: payoutFloorCents() + 7 }, calls, {
      payoutAnswer: (n) => (n === 1 ? { status: 500, body: { error: { message: 'timeout' } } } : { status: 200, body: { id: 'po_new', status: 'pending' } }),
      recentPayouts: [{ id: 'po_gone', status: 'failed', metadata: { run_id: runId, attempt: '1' } }],
    });
    await sweepSellerPayouts(env, NOW);
    expect((await runRow(seller.sellerId)).state).toBe('started');
    await sweepSellerPayouts(env, NOW + 24 * 3600 * 1000);
    expect(calls.filter((c) => c.what === 'payout' && c.account === 'acct_lostbad')).toHaveLength(1); // the lookup found a failed one: no resend under the old key
    expect((await runRow(seller.sellerId)).state).toBe('failed');
    await sweepSellerPayouts(env, NOW + 48 * 3600 * 1000);
    expect(await runRow(seller.sellerId)).toMatchObject({ state: 'sent', stripe_payout_id: 'po_new', attempts: 2 });
  });
});
