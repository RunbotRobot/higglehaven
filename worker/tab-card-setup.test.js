// #5135 (tab leaf 4, first half): the saved card for a tab. Off unless TAB_PURCHASES_ENABLED, needs the plain-words agreement, makes one Stripe
// Customer per account and a SetupIntent on it for later off-session use, and keeps only Stripe's ids. Stripe is stubbed; nothing is charged.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.TAB_PURCHASES_ENABLED = undefined; });

function stubStripe() {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.STRIPE_PUBLISHABLE_KEY = 'pk_test_x';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('api.stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, body: String(init?.body ?? ''), key: init?.headers?.['idempotency-key'] });
    const body = path === 'customers' ? { id: 'cus_tab_1' } : { id: 'seti_tab_1', client_secret: 'seti_tab_1_secret' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}
const post = (person, body) => api('/tab/card-setup', person.session({ method: 'POST', body: JSON.stringify(body) }));

describe('POST /api/tab/card-setup', () => {
  it('is not there while tabs are off, and needs a session', async () => {
    const person = await signupBuilder('tab-card-off');
    expect((await post(person, { agreed: true })).response.status).toBe(404);
    env.TAB_PURCHASES_ENABLED = 'true';
    expect((await api('/tab/card-setup', { method: 'POST', body: '{}' })).response.status).toBe(401);
  });

  it('refuses without the agreement, and a bad body', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    stubStripe();
    const person = await signupBuilder('tab-card-agree');
    for (const body of [{}, { agreed: false }, { agreed: 'true' }, { agreed: 1 }]) {
      expect((await post(person, body)).response.status, JSON.stringify(body)).toBe(400);
    }
    const none = await env.DB.prepare('SELECT 1 FROM tab_cards WHERE user_id = (SELECT user_id FROM users WHERE username = ?)').bind('tab-card-agree').first();
    expect(none).toBeNull();
  });

  it('makes one Customer per account and a SetupIntent for later use, sending Stripe only the account id', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const calls = stubStripe();
    const person = await signupBuilder('tab-card-ok');
    const first = await post(person, { agreed: true });
    expect(first.response.status).toBe(200);
    expect(first.body).toEqual({ clientSecret: 'seti_tab_1_secret', publishableKey: 'pk_test_x' });
    await post(person, { agreed: true });
    expect(calls.filter((c) => c.path === 'customers')).toHaveLength(1);
    const setup = calls.filter((c) => c.path === 'setup_intents');
    expect(setup).toHaveLength(2);
    expect(setup[0].body).toContain('customer=cus_tab_1');
    expect(setup[0].body).toContain('usage=off_session');
    const all = calls.map((c) => c.body).join('&');
    expect(all).not.toMatch(/email|name=|%40/i);
    const row = await env.DB.prepare('SELECT stripe_customer_id, payment_method_id, agreed_at FROM tab_cards WHERE user_id = (SELECT user_id FROM users WHERE username = ?)').bind('tab-card-ok').first();
    expect(row.stripe_customer_id).toBe('cus_tab_1');
    expect(row.payment_method_id).toBeNull();
    expect(row.agreed_at).toBeTruthy();
  });

  it('answers simulated where Stripe is not configured, and makes nothing', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    const person = await signupBuilder('tab-card-sim');
    const result = await post(person, { agreed: true });
    expect(result.body).toEqual({ clientSecret: null, publishableKey: null, simulated: true });
  });
});
