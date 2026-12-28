// #5910: POST /auth/admin-seller-payout-schedule, the owner's tap that puts existing seller accounts on the manual payout schedule.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';

let admin;
let viewer;
let person;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('sched-tool-admin');
  viewer = await signupBuilder('sched-tool-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
  person = await signupBuilder('sched-tool-person');
  await env.DB.prepare("INSERT INTO sellers (seller_id, label, stripe_account_id) VALUES ('sched-s1', 'One', 'acct_sched_1'), ('sched-s2', 'Two', 'acct_sched_2'), ('sched-s3', 'No account', NULL)").run();
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

const tap = (who, body) => api('/auth/admin-seller-payout-schedule', who.session({ method: 'POST', body: JSON.stringify(body) }));

function fakeStripe(calls, refuse = []) {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.stripe.com/v1/balance_settings' && init?.method === 'POST') {
      const account = init.headers['stripe-account'] ?? init.headers.get?.('stripe-account');
      calls.push(account);
      return refuse.includes(account)
        ? new Response(JSON.stringify({ error: { message: 'No such account' } }), { status: 404 })
        : new Response(JSON.stringify({ object: 'balance_settings' }), { status: 200 });
    }
    return originalFetch(input, init);
  };
}

describe('POST /auth/admin-seller-payout-schedule (#5910)', () => {
  it('refuses a signed-out caller, an ordinary person and a look-only admin', async () => {
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    expect((await api('/auth/admin-seller-payout-schedule', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).response.status).toBe(401);
    expect((await tap(person, { dryRun: true })).response.status).toBe(403);
    expect((await tap(viewer, { dryRun: true })).response.status).toBe(403);
  });

  it('is refused while the switch is off, and calls nothing', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    fakeStripe(calls);
    const off = await tap(admin, { offset: 0 });
    expect(off.response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  it('counts the accounts with a dry run and changes nothing', async () => {
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const calls = [];
    fakeStripe(calls);
    const dry = await tap(admin, { dryRun: true });
    expect(dry.response.status).toBe(200);
    expect(dry.body.total).toBe(2);
    expect(calls).toEqual([]);
  });

  it('sets every account with a provider account, reports the ones the provider refused, and writes the admin log', async () => {
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    fakeStripe(calls, ['acct_sched_2']);
    const run = await tap(admin, { offset: 0 });
    expect(run.response.status).toBe(200);
    expect(calls.sort()).toEqual(['acct_sched_1', 'acct_sched_2']);
    expect(run.body).toMatchObject({ total: 2, applied: 1, failed: ['sched-s2'], next: 2, done: true });
    const log = await env.DB.prepare("SELECT detail_json FROM admin_action_log WHERE action_type = 'set_manual_payout_schedule'").first();
    expect(JSON.parse(log.detail_json)).toMatchObject({ applied: 1, failed: 1 });
    // a repeat tap is harmless: the same two accounts are asked again
    const again = await tap(admin, { offset: 0 });
    expect(again.body.applied).toBe(1);
  });
});
