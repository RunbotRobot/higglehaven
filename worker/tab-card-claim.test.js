// #5814 (leaf 8 of #5795, slice e): under the price model the card saved for a tab is one account's. Its fingerprint is claimed in the
// table the adult check at sign-up claims a credit card in, so one card cannot back a second account's tab. Stripe is stubbed. Own file.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { TAB_CARD_IN_USE_MESSAGE } from './lib/tab-card.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
const SWITCHES = ['TAB_PURCHASES_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED'];
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; for (const name of SWITCHES) delete env[name]; });
const on = (model = true) => { env.TAB_PURCHASES_ENABLED = 'true'; if (model) { env.PAYMENT_CHOICE_ENABLED = 'true'; env.BANK_PRICE_MODEL_ENABLED = 'true'; } };

// Stripe for one person's card set-up: `card` is what it says the saved card is. Calls are kept; a detach can be made to fail.
function stubStripe(userId, customerId, card, { calls = [], failDetach = false, paymentMethodId = 'pm_claim' } = {}) {
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.STRIPE_PUBLISHABLE_KEY = 'pk_test_x';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('api.stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ method: init?.method || 'GET', path });
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (path.endsWith('/detach')) return failDetach ? answer({ error: { message: 'down' } }, 500) : answer({ id: paymentMethodId });
    if (path === 'customers') return answer({ id: customerId });
    if (path === 'setup_intents') return answer({ id: 'seti_claim', client_secret: 'secret' });
    if (path.startsWith('setup_intents/')) return answer({ id: 'seti_claim', status: 'succeeded', customer: customerId, payment_method: paymentMethodId, metadata: { userId, purpose: 'tab' } });
    if (path.startsWith('payment_methods/')) return answer({ id: paymentMethodId, type: 'card', customer: customerId, card: { brand: 'visa', last4: '4242', ...card } });
    return answer({});
  };
  return calls;
}
const post = (person, path, body) => api(path, person.session({ method: 'POST', body: JSON.stringify(body) }));
let people = 0;
async function person(name) {
  const account = await signupBuilder(name);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM users WHERE username = ?').bind(name).first();
  people += 1;
  return { account, userId, customerId: `cus_claim_${people}` };
}
// Saves a card for the person's tab: the set-up, then the confirm. Answers the confirm.
async function save(who, card, options = {}) {
  const calls = stubStripe(who.userId, who.customerId, card, options);
  expect((await post(who.account, '/tab/card-setup', { agreed: true })).response.status).toBe(200);
  const done = await post(who.account, '/tab/card-confirm', { setupIntentId: 'seti_claim' });
  return { ...done, calls };
}
const claimOf = (fingerprint) => env.DB.prepare('SELECT user_id FROM card_fingerprints WHERE fingerprint = ?').bind(fingerprint).first();
const savedOf = (userId) => env.DB.prepare('SELECT payment_method_id, card_last4 FROM tab_cards WHERE user_id = ?').bind(userId).first();

describe('the card saved for a tab is one account\'s, under the price model (#5814)', () => {
  it('the first account to save a card claims it; a second account is refused in our words, keeps no card, and the card is taken off its Customer at Stripe', async () => {
    on();
    const first = await person('tcc-first');
    const second = await person('tcc-second');
    const saved = await save(first, { fingerprint: 'fp_shared' });
    expect(saved.response.status, JSON.stringify(saved.body)).toBe(200);
    expect(await claimOf('fp_shared')).toEqual({ user_id: first.userId });
    const refused = await save(second, { fingerprint: 'fp_shared' }, { paymentMethodId: 'pm_second' });
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toBe(TAB_CARD_IN_USE_MESSAGE);
    expect(refused.body.error).not.toMatch(/fingerprint|Stripe/i);
    expect(await savedOf(second.userId)).toEqual({ payment_method_id: null, card_last4: null });
    expect(refused.calls.filter((c) => c.path === 'payment_methods/pm_second/detach')).toHaveLength(1);
    expect(await claimOf('fp_shared')).toEqual({ user_id: first.userId });
    // The second account can still save a card of its own.
    expect((await save(second, { fingerprint: 'fp_own' }, { paymentMethodId: 'pm_own' })).response.status).toBe(200);
    expect(await savedOf(second.userId)).toMatchObject({ payment_method_id: 'pm_own' });
  });

  it('the same account saving its own card again is not refused', async () => {
    on();
    const who = await person('tcc-again');
    expect((await save(who, { fingerprint: 'fp_again' })).response.status).toBe(200);
    expect((await save(who, { fingerprint: 'fp_again' })).response.status).toBe(200);
    expect(await claimOf('fp_again')).toEqual({ user_id: who.userId });
  });

  it('a card another account verified its age with at sign-up cannot be a second account\'s tab card; its own account may use it', async () => {
    on();
    const owner = await person('tcc-owner');
    const other = await person('tcc-other');
    await env.DB.prepare('INSERT INTO card_fingerprints (fingerprint, user_id) VALUES (?, ?)').bind('fp_signup', owner.userId).run();
    expect((await save(other, { fingerprint: 'fp_signup' })).response.status).toBe(409);
    expect((await save(owner, { fingerprint: 'fp_signup' })).response.status).toBe(200);
  });

  it('a refused card that cannot be taken off at Stripe is still refused, and the owner can see which one was left', async () => {
    on();
    const first = await person('tcc-left-a');
    const second = await person('tcc-left-b');
    expect((await save(first, { fingerprint: 'fp_left' })).response.status).toBe(200);
    expect((await save(second, { fingerprint: 'fp_left' }, { failDetach: true, paymentMethodId: 'pm_left' })).response.status).toBe(409);
    const logged = await env.DB.prepare("SELECT target_id FROM admin_action_log WHERE action_type = 'tab_payment_method_detach_failed' AND target_id = 'pm_left'").first();
    expect(logged).toEqual({ target_id: 'pm_left' });
  });

  it('a card Stripe gives no fingerprint for is saved, with no claim', async () => {
    on();
    const who = await person('tcc-none');
    expect((await save(who, {})).response.status).toBe(200);
    expect(await savedOf(who.userId)).toMatchObject({ payment_method_id: 'pm_claim' });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM card_fingerprints WHERE user_id = ?').bind(who.userId).first()).n).toBe(0);
  });
});

describe('with the model off the tab\'s card is as it was (#5814)', () => {
  it('two accounts may save the same card, and nothing is claimed', async () => {
    on(false);
    const first = await person('tcc-off-a');
    const second = await person('tcc-off-b');
    expect((await save(first, { fingerprint: 'fp_off' })).response.status).toBe(200);
    expect((await save(second, { fingerprint: 'fp_off' })).response.status).toBe(200);
    expect(await claimOf('fp_off')).toBeNull();
  });
});
