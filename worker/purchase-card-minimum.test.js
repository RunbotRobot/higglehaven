// #5135 leaf 2: a card payment under Stripe's 50-cent minimum is refused before any PaymentIntent with a coded sentence, and the
// quote says so ahead of the payment sheet, so a shopper never meets a generic failure. Nothing is charged either way.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { assertAboveCardMinimum } from './lib/purchase-creation.js';
import { CARD_MINIMUM_CENTS } from '../shared/card-minimum.js';
import { PLAYER_ERROR_COPY } from '../src/errorCopy.js';

let seller;
let host;
let landletId;
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('cm-admin')).session;
  seller = await signupSeller('cm-seller');
  host = await signupAdmin('cm-host');
  landletId = 'cm-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_cm', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

async function product(tag, priceCents, category = 'avatar') {
  const templateId = `cm-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `cm-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// With the test key set the buy is a card payment; Stripe is mocked and records whether a PaymentIntent was asked for.
async function withStripe(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const state = { intents: 0 };
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) state.intents += 1;
      return new Response(JSON.stringify({ id: 'pi_cm', client_secret: 'cs_cm' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try { return await fn(state); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}

describe('the check itself', () => {
  it('refuses a positive amount under the minimum with the code and the figure, and nothing else', () => {
    for (const cents of [1, 49, CARD_MINIMUM_CENTS - 1]) {
      let caught;
      try { assertAboveCardMinimum(cents); } catch (e) { caught = e; }
      expect(caught?.status, String(cents)).toBe(400);
      expect(caught.code).toBe('below_card_minimum');
    }
    for (const cents of [CARD_MINIMUM_CENTS, 51, 2500, 0, null, undefined]) expect(() => assertAboveCardMinimum(cents)).not.toThrow();
  });
  it('has player copy that names the one shared figure', () => {
    expect(PLAYER_ERROR_COPY.below_card_minimum).toContain('$0.50');
    expect(PLAYER_ERROR_COPY.below_card_minimum).toContain('You were not charged');
  });
});

describe('Buy under the minimum (#5135)', () => {
  it('says so in the quote and refuses before a PaymentIntent exists', async () => {
    const instanceId = await product('small', 49);
    const buyer = await signupAdmin('cm-buyer-small');
    await withStripe(async (state) => {
      const quote = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
      expect(quote.response.status).toBe(200);
      expect(quote.body.paysWithCard).toBe(true);
      expect(quote.body.belowCardMinimum).toBe(true);
      const buy = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
      expect(buy.response.status).toBe(400);
      expect(buy.body.code).toBe('below_card_minimum');
      expect(buy.body.minimumCents).toBe(CARD_MINIMUM_CENTS);
      expect(state.intents).toBe(0);
    });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases WHERE template_id = ?').bind('cm-template-small').first()).n).toBe(0);
  });

  it('lets exactly the minimum through to the payment sheet', async () => {
    const instanceId = await product('exact', CARD_MINIMUM_CENTS);
    const buyer = await signupAdmin('cm-buyer-exact');
    await withStripe(async (state) => {
      const quote = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
      expect(quote.body.belowCardMinimum).toBe(false);
      const buy = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
      expect(buy.response.status, JSON.stringify(buy.body)).toBe(200);
      expect(state.intents).toBe(1);
    });
  });
});
