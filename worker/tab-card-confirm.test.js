// #5135 (tab leaf 4, second half): recording the confirmed card. The SetupIntent and the payment method are read back from Stripe (stubbed here)
// and kept only when they are this account's own tab set-up on its own Customer and succeeded; nothing from the caller but the SetupIntent id.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.TAB_PURCHASES_ENABLED = undefined; });

// seti: what Stripe says the SetupIntent is; pm: what it says the payment method is.
let customerCounter = 0;
function stubStripe({ seti = {}, pm = {}, customer = null } = {}) {
  const customerId = customer ?? `cus_confirm_${++customerCounter}`;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.STRIPE_PUBLISHABLE_KEY = 'pk_test_x';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('api.stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    let body;
    if (path === 'customers') body = { id: customerId };
    else if (path === 'setup_intents') body = { id: 'seti_new', client_secret: 'secret' };
    else if (path.startsWith('setup_intents/')) body = { id: 'seti_new', status: 'succeeded', customer: customerId, payment_method: 'pm_1', metadata: {}, ...seti };
    else if (path.startsWith('payment_methods/')) body = { id: 'pm_1', type: 'card', customer: customerId, card: { brand: 'visa', last4: '4242' }, ...pm };
    else body = {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}
const post = (person, path, body) => api(path, person.session({ method: 'POST', body: JSON.stringify(body) }));
const userIdOf = async (name) => (await env.DB.prepare('SELECT user_id FROM users WHERE username = ?').bind(name).first()).user_id;
async function agreed(name) {
  env.TAB_PURCHASES_ENABLED = 'true';
  const person = await signupBuilder(name);
  const userId = await userIdOf(name);
  return { person, userId, meta: { userId, purpose: 'tab' } };
}

describe('POST /api/tab/card-confirm', () => {
  it('is not there while tabs are off', async () => {
    const person = await signupBuilder('tab-confirm-off');
    expect((await post(person, '/tab/card-confirm', { setupIntentId: 'seti_new' })).response.status).toBe(404);
    expect((await api('/tab/card', person.session())).response.status).toBe(404);
  });

  it('keeps only brand and last four of a succeeded set-up on its own customer, and shows it back', async () => {
    const { person, userId, meta } = await agreed('tab-confirm-ok');
    stubStripe({ seti: { metadata: meta } });
    expect((await post(person, '/tab/card-setup', { agreed: true })).response.status).toBe(200);
    expect((await api('/tab/card', person.session())).body.card).toBeNull();
    const done = await post(person, '/tab/card-confirm', { setupIntentId: 'seti_new' });
    expect(done.response.status).toBe(200);
    expect(done.body).toEqual({ card: { brand: 'visa', last4: '4242' } });
    expect((await api('/tab/card', person.session())).body.card).toEqual({ brand: 'visa', last4: '4242' });
    const row = await env.DB.prepare('SELECT payment_method_id, card_brand, card_last4, confirmed_at FROM tab_cards WHERE user_id = ?').bind(userId).first();
    expect(row.payment_method_id).toBe('pm_1');
    expect(row.confirmed_at).toBeTruthy();
  });

  it('refuses before the person agreed, a body without the id, and where Stripe is not configured makes nothing', async () => {
    const { person } = await agreed('tab-confirm-early');
    stubStripe();
    expect((await post(person, '/tab/card-confirm', { setupIntentId: 'seti_new' })).response.status).toBe(400);
    expect((await post(person, '/tab/card-confirm', {})).response.status).toBe(400);
    env.STRIPE_SECRET_KEY = undefined;
    expect((await post(person, '/tab/card-confirm', { setupIntentId: 'seti_new' })).body).toEqual({ card: null, simulated: true });
  });

  it('refuses someone else\'s set-up, a set-up of another purpose, another customer\'s, and one that did not succeed', async () => {
    const { person, userId, meta } = await agreed('tab-confirm-bad');
    stubStripe({ customer: 'cus_refusals', seti: { metadata: meta } });
    await post(person, '/tab/card-setup', { agreed: true });
    const confirm = () => post(person, '/tab/card-confirm', { setupIntentId: 'seti_new' });
    stubStripe({ customer: 'cus_refusals', seti: { metadata: { userId: 'someone-else', purpose: 'tab' } } });
    expect((await confirm()).response.status).toBe(403);
    stubStripe({ customer: 'cus_refusals', seti: { metadata: { userId, purpose: 'card-check' } } });
    expect((await confirm()).response.status).toBe(403);
    stubStripe({ customer: 'cus_refusals', seti: { metadata: meta, customer: 'cus_other' } });
    expect((await confirm()).response.status).toBe(403);
    stubStripe({ customer: 'cus_refusals', seti: { metadata: meta, status: 'requires_payment_method', payment_method: null } });
    expect((await confirm()).response.status).toBe(400);
    stubStripe({ customer: 'cus_refusals', seti: { metadata: meta }, pm: { customer: 'cus_other' } });
    expect((await confirm()).response.status).toBe(400);
    stubStripe({ customer: 'cus_refusals', seti: { metadata: meta }, pm: { type: 'us_bank_account' } });
    expect((await confirm()).response.status).toBe(400);
    const row = await env.DB.prepare('SELECT payment_method_id FROM tab_cards WHERE user_id = ?').bind(userId).first();
    expect(row.payment_method_id).toBeNull();
  });
});
