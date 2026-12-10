// #5228: the cron sweep that re-reads unfinished payout accounts from Stripe. Own file: sets STRIPE_SECRET_KEY and a fetch mock.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signupSeller, signupBuilder } from './test-helpers.js';
import { sweepStripeAccountStatus, STATUS_REREAD_AFTER_MS } from './lib/stripe-status-sweep.js';

const originalFetch = globalThis.fetch;
let fetched;

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; });
afterAll(() => { globalThis.fetch = originalFetch; });

function stripe({ complete = true, failFor = null } = {}) {
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  fetched = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    const match = url.match(/^https:\/\/api\.stripe\.com\/v1\/accounts\/(acct_\w+)$/);
    if (match && (!init?.method || init.method === 'GET')) {
      fetched.push(match[1]);
      if (match[1] === failFor) return new Response('{"error":{"message":"boom"}}', { status: 500 });
      return new Response(JSON.stringify({
        id: match[1], charges_enabled: complete, payouts_enabled: complete,
        requirements: { currently_due: complete ? [] : ['individual.id_number'] },
      }), { status: 200 });
    }
    return originalFetch(input, init);
  };
}
const status = async (table, idColumn, id) => (await env.DB.prepare(`SELECT stripe_onboarding_status s FROM ${table} WHERE ${idColumn} = ?`).bind(id).first()).s;
const stale = (ms) => new Date(Date.now() - ms).toISOString();

describe('sweepStripeAccountStatus (#5228)', () => {
  it('does nothing when Stripe is not configured', async () => {
    expect(await sweepStripeAccountStatus(env)).toEqual({ refreshed: 0, failed: 0 });
  });

  it('moves a stale action_needed seller row to complete, and leaves complete, fresh and accountless rows alone', async () => {
    const stuck = await signupSeller('sweep-stuck');
    const done = await signupSeller('sweep-done');
    const fresh = await signupSeller('sweep-fresh');
    const none = await signupSeller('sweep-none');
    const old = stale(STATUS_REREAD_AFTER_MS + 60_000);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_sw_stuck', stripe_onboarding_status = 'action_needed', stripe_updated_at = ? WHERE seller_id = ?").bind(old, stuck.sellerId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_sw_done', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?").bind(old, done.sellerId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_sw_fresh', stripe_onboarding_status = 'action_needed', stripe_updated_at = ? WHERE seller_id = ?").bind(stale(1000), fresh.sellerId).run();
    stripe({ complete: true });
    const result = await sweepStripeAccountStatus(env);
    expect(fetched).toEqual(['acct_sw_stuck']);
    expect(result).toEqual({ refreshed: 1, failed: 0 });
    expect(await status('sellers', 'seller_id', stuck.sellerId)).toBe('complete');
    expect(await status('sellers', 'seller_id', fresh.sellerId)).toBe('action_needed');
    expect(await status('sellers', 'seller_id', none.sellerId)).not.toBe('complete');
    // Run again: the row is complete now, so nothing more is read.
    fetched.length = 0;
    await sweepStripeAccountStatus(env);
    expect(fetched).toEqual([]);
  });

  it('covers builder rows, and one failing account does not stop the others', async () => {
    const builder = await signupBuilder('sweep-builder');
    const seller = await signupSeller('sweep-fail');
    const ok = await signupSeller('sweep-ok');
    const old = stale(STATUS_REREAD_AFTER_MS + 60_000);
    await env.DB.prepare("UPDATE builders SET stripe_account_id = 'acct_sw_builder', stripe_onboarding_status = 'pending', stripe_updated_at = ? WHERE builder_id = ?").bind(old, builder.builderId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_sw_fail', stripe_onboarding_status = 'pending', stripe_updated_at = ? WHERE seller_id = ?").bind(old, seller.sellerId).run();
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_sw_ok', stripe_onboarding_status = 'pending', stripe_updated_at = ? WHERE seller_id = ?").bind(old, ok.sellerId).run();
    stripe({ complete: true, failFor: 'acct_sw_fail' });
    const result = await sweepStripeAccountStatus(env);
    expect(result.failed).toBe(1);
    expect(await status('builders', 'builder_id', builder.builderId)).toBe('complete');
    expect(await status('sellers', 'seller_id', ok.sellerId)).toBe('complete');
    expect(await status('sellers', 'seller_id', seller.sellerId)).toBe('pending');
  });
});
