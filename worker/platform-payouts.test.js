import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';
import { runAutomaticPayout, AUTO_PAYOUT_MINIMUM_CENTS } from './lib/platform-payouts.js';

// #5098 slice 2: the owner's "Pay out to bank". Stripe is faked through fetch.
let admin;
let viewer;
let person;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('pp-admin');
  viewer = await signupBuilder('pp-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  person = await signupBuilder('pp-person');
});

const originalFetch = globalThis.fetch;
function fakeStripe({ available = 20000, pending = 0, interval = 'manual', failBalance = false } = {}) {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, method: init?.method, key: init?.headers?.['idempotency-key'], body: new URLSearchParams(String(init?.body || '')) });
    const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === 'balance') return failBalance ? new Response('{}', { status: 500 }) : ok({ available: [{ currency: 'usd', amount: available }], pending: [{ currency: 'usd', amount: pending }] });
    if (path === 'account') return ok({ settings: { payouts: { schedule: { interval } } } });
    if (path.startsWith('account/external_accounts')) return ok({ data: [{ last4: '6789' }] });
    if (path === 'payouts') return ok({ id: 'po_1', status: 'pending', arrival_date: 1800000000 });
    return new Response('{}', { status: 404 });
  };
  return calls;
}
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; });

const look = (who = admin) => api('/payouts', who.session());
const pay = (body, who = admin) => api('/payouts', who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('Pay out to bank (#5098)', () => {
  it('shows the safe figure, the schedule and the bank to a full or look-only admin, and to nobody else', async () => {
    fakeStripe({ available: 20000 });
    const { response, body: data } = await look();
    expect(response.status).toBe(200);
    expect(data.payout.known).toBe(true);
    expect(data.payout.availableCents).toBe(20000);
    expect(data.payout.safeCents).toBe(20000 - data.payout.owedToBuildersCents - data.payout.cushionCents);
    expect(data.payout.scheduleIsManual).toBe(true);
    expect(data.payout.bankLast4).toBe('6789');
    expect((await look(viewer)).response.status).toBe(200);
    expect((await look(person)).response.status).toBe(403);
  });

  // #5926: Stripe counts a negative pending balance against what can be drawn, so the figure that leaves is worked from available less it.
  it('takes a negative pending balance off the balance the safe figure starts from, and ignores a positive one', async () => {
    fakeStripe({ available: 100000, pending: -30000 });
    const { body: data } = await look();
    expect(data.payout.stripeAvailableCents).toBe(100000);
    expect(data.payout.owedPendingCents).toBe(30000);
    expect(data.payout.availableCents).toBe(70000);
    expect(data.payout.safeCents).toBe(Math.max(70000 - data.payout.owedToBuildersCents - data.payout.heldForSellersCents - data.payout.cushionCents - data.payout.tabFloatCents, 0));
    fakeStripe({ available: 100000, pending: 25000 });
    const { body: positive } = await look();
    expect(positive.payout.owedPendingCents).toBe(0);
    expect(positive.payout.availableCents).toBe(100000);
    fakeStripe({ available: 20000, pending: -90000 });
    const { body: under } = await look();
    expect(under.payout.known).toBe(true);
    expect(under.payout.safeCents).toBe(0);
  });

  it('says so when Stripe pays out on its own schedule, and reports an unreadable balance as unknown', async () => {
    fakeStripe({ interval: 'daily' });
    expect((await look()).body.payout.scheduleIsManual).toBe(false);
    fakeStripe({ failBalance: true });
    const { body: data } = await look();
    expect(data.payout.known).toBe(false);
    expect(data.payout.safeCents).toBe(0);
  });

  it('pays out exactly the confirmed safe amount once, writes the admin log, and refuses everyone else', async () => {
    const calls = fakeStripe({ available: 30000 });
    const { body: seen } = await look();
    const safe = seen.payout.safeCents;
    expect(safe).toBeGreaterThan(0);
    expect((await pay({ expectedCents: safe }, viewer)).response.status).toBe(403);
    expect((await pay({ expectedCents: safe }, person)).response.status).toBe(403);
    expect(calls.some((c) => c.path === 'payouts')).toBe(false);
    expect((await pay({}, admin)).response.status).toBe(400);
    expect((await pay({ expectedCents: safe + 1 }, admin)).response.status).toBe(409);
    expect(calls.some((c) => c.path === 'payouts')).toBe(false);
    const { response, body: data } = await pay({ expectedCents: safe }, admin);
    expect(response.status).toBe(200);
    expect(data.paidOutCents).toBe(safe);
    const payout = calls.find((c) => c.path === 'payouts');
    expect(payout.body.get('amount')).toBe(String(safe));
    expect(payout.body.get('currency')).toBe('usd');
    expect(payout.key).toBe(`platform-payout-30000-${safe}`);
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'platform_payout' ORDER BY rowid DESC LIMIT 1").first();
    expect(JSON.parse(log.detail_json).amountCents).toBe(safe);
  });

  it('pays nothing when the balance is unknown or nothing is safe', async () => {
    const calls = fakeStripe({ failBalance: true });
    expect((await pay({ expectedCents: 100 })).response.status).toBe(503);
    fakeStripe({ available: 100 });
    expect((await pay({ expectedCents: 100 })).response.status).toBe(409);
    expect((await pay({ expectedCents: 0 })).response.status).toBe(400);
    expect(calls.some((c) => c.path === 'payouts')).toBe(false);
  });
});

// #5098 slice 4: the weekly sweep, built switched off.
describe('Automatic weekly payout (#5098, switched off)', () => {
  const MONDAY = new Date('2026-12-07T03:00:00Z');
  const TUESDAY = new Date('2026-12-08T03:00:00Z');
  const paid = (calls) => calls.filter((c) => c.path === 'payouts');
  afterEach(() => { delete env.AUTO_PAYOUTS_ENABLED; });

  it('does nothing at all while the switch is off, whatever the day or the balance', async () => {
    const calls = fakeStripe({ available: 500000 });
    expect(env.AUTO_PAYOUTS_ENABLED).toBeUndefined();
    expect(await runAutomaticPayout(env, MONDAY)).toEqual({ status: 'off' });
    env.AUTO_PAYOUTS_ENABLED = 'false';
    expect(await runAutomaticPayout(env, MONDAY)).toEqual({ status: 'off' });
    env.AUTO_PAYOUTS_ENABLED = 'TRUE';
    expect(await runAutomaticPayout(env, MONDAY)).toEqual({ status: 'off' });
    expect(calls.length).toBe(0);
  });

  it('acts only on a Monday', async () => {
    env.AUTO_PAYOUTS_ENABLED = 'true';
    const calls = fakeStripe({ available: 500000 });
    expect((await runAutomaticPayout(env, TUESDAY)).status).toBe('not_payout_day');
    expect(calls.length).toBe(0);
  });

  it('pays exactly the safe figure once with the date in its idempotency key, and logs it with no admin user', async () => {
    env.AUTO_PAYOUTS_ENABLED = 'true';
    const calls = fakeStripe({ available: 500000 });
    const { body: seen } = await look();
    const safe = seen.payout.safeCents;
    expect(safe).toBeGreaterThanOrEqual(AUTO_PAYOUT_MINIMUM_CENTS);
    const result = await runAutomaticPayout(env, MONDAY);
    expect(result).toMatchObject({ status: 'paid', paidOutCents: safe, payoutId: 'po_1' });
    const sent = paid(calls);
    expect(sent.length).toBe(1);
    expect(sent[0].body.get('amount')).toBe(String(safe));
    expect(sent[0].key).toBe(`platform-payout-auto-2026-12-07-500000-${safe}`);
    const log = await env.DB.prepare("SELECT admin_user_id, detail_json FROM admin_action_log WHERE action_type = 'platform_payout_auto' ORDER BY rowid DESC LIMIT 1").first();
    expect(log.admin_user_id).toBeNull();
    expect(JSON.parse(log.detail_json)).toMatchObject({ amountCents: safe, availableCents: 500000, bankLast4: '6789' });
  });

  it('is skipped, paying nothing, when the balance is unknown, Stripe is not on Manual, or the safe figure is under the minimum', async () => {
    env.AUTO_PAYOUTS_ENABLED = 'true';
    let calls = fakeStripe({ failBalance: true });
    expect((await runAutomaticPayout(env, MONDAY)).status).toBe('unknown');
    expect(paid(calls).length).toBe(0);
    calls = fakeStripe({ available: 500000, interval: 'weekly' });
    expect((await runAutomaticPayout(env, MONDAY)).status).toBe('not_manual');
    expect(paid(calls).length).toBe(0);
    calls = fakeStripe({ available: 6000 });
    expect((await runAutomaticPayout(env, MONDAY)).status).toBe('below_minimum');
    expect(paid(calls).length).toBe(0);
  });

  const problemRows = async () => (await env.DB.prepare(
    "SELECT action_type, admin_user_id, detail_json FROM admin_action_log WHERE action_type IN ('platform_payout_auto_skipped', 'platform_payout_auto_failed') ORDER BY rowid",
  ).all()).results;

  it('leaves an admin-log row for a skipped Monday (unknown balance, not Manual) and a failed one, and none for the normal skips', async () => {
    env.AUTO_PAYOUTS_ENABLED = 'true';
    await env.DB.prepare("DELETE FROM admin_action_log WHERE action_type IN ('platform_payout_auto_skipped', 'platform_payout_auto_failed')").run();
    // The normal outcomes write nothing: off, not a Monday, under the minimum.
    fakeStripe({ available: 6000 });
    await runAutomaticPayout(env, TUESDAY);
    await runAutomaticPayout(env, MONDAY);
    delete env.AUTO_PAYOUTS_ENABLED;
    await runAutomaticPayout(env, MONDAY);
    expect(await problemRows()).toEqual([]);
    env.AUTO_PAYOUTS_ENABLED = 'true';
    fakeStripe({ failBalance: true });
    await runAutomaticPayout(env, MONDAY);
    fakeStripe({ available: 500000, interval: 'daily' });
    await runAutomaticPayout(env, MONDAY);
    const rows = await problemRows();
    expect(rows.map((r) => r.action_type)).toEqual(['platform_payout_auto_skipped', 'platform_payout_auto_skipped']);
    expect(rows.every((r) => r.admin_user_id === null)).toBe(true);
    expect(rows.map((r) => JSON.parse(r.detail_json))).toEqual([
      { day: '2026-12-07', reason: 'balance_unknown' },
      { day: '2026-12-07', reason: 'not_manual', scheduleInterval: 'daily' },
    ]);
  });

  it('records a thrown error as a failed row and still throws it to scheduled()', async () => {
    env.AUTO_PAYOUTS_ENABLED = 'true';
    await env.DB.prepare("DELETE FROM admin_action_log WHERE action_type = 'platform_payout_auto_failed'").run();
    fakeStripe({ available: 500000 });
    const stripe = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(typeof input === 'string' ? input : input.url).endsWith('/payouts')) return new Response('{"error":{"message":"Stripe is down"}}', { status: 500, headers: { 'content-type': 'application/json' } });
      return stripe(input, init);
    };
    await expect(runAutomaticPayout(env, MONDAY)).rejects.toThrow();
    const failed = (await problemRows()).filter((r) => r.action_type === 'platform_payout_auto_failed');
    expect(failed.length).toBe(1);
    expect(failed[0].admin_user_id).toBeNull();
    expect(JSON.parse(failed[0].detail_json)).toMatchObject({ day: '2026-12-07' });
    expect(JSON.parse(failed[0].detail_json).message.length).toBeGreaterThan(0);
  });
});
