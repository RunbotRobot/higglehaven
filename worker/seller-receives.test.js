// #5142 (part of #5126): GET /api/seller-receives, what a seller receives from one sale at a price, for the line under a
// price field in Sell. Nothing is said while the payment switch is off; with it on the figures are the checkout's own.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { computePurchaseAmounts, commissionRatesFor, paymentChoiceFor } from './lib/purchase-creation.js';
import { paymentFigures } from '../shared/payment-price.js';

let seller;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupBuilder('sr-seller');
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; });
const ask = (query, who = seller) => api(`/seller-receives${query}`, who.session());

describe('what a seller receives (#5142)', () => {
  it('says nothing while the payment switch is off, whatever is asked', async () => {
    for (const query of ['?priceCents=1000', '', '?priceCents=nonsense']) {
      const answer = await ask(query);
      expect(answer.response.status).toBe(200);
      expect(answer.body).toEqual({ shown: false });
    }
  });

  it('with the switch on, gives the checkout\'s own figures for the price on its own', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const answer = await ask('?priceCents=1000');
    expect(answer.response.status).toBe(200);
    // $10.00: the card companies charge 29 + 30 = 59; 3% of the other $9.41 is 28; the seller receives $9.13.
    expect(answer.body).toEqual({ shown: true, priceCents: 1000, cardChargeCents: 59, netPriceCents: 941, commissionCents: 28, commissionPercent: 3, receiveCents: 913 });
  });

  it('agrees with what a checkout by card and by bank works out, for a spread of prices', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    for (const priceCents of [50, 99, 199, 1999, 2500, 123456]) {
      const { body } = await ask(`?priceCents=${priceCents}`);
      const rates = commissionRatesFor(env);
      const byCard = computePurchaseAmounts({ price_cents: priceCents }, {}, null, null, rates, paymentChoiceFor(env, 'card'));
      const byBank = computePurchaseAmounts({ price_cents: priceCents }, {}, null, null, rates, paymentChoiceFor(env, 'bank'));
      expect(body.receiveCents, `${priceCents} by card`).toBe(byCard.sellerReceivesCents);
      expect(body.receiveCents, `${priceCents} by bank`).toBe(byBank.sellerReceivesCents); // the same whichever way the shopper pays
      expect(body.cardChargeCents).toBe(paymentFigures(priceCents, 'card').cardChargeCents);
      expect(body.netPriceCents).toBe(byBank.chargeCents); // what a bank payment pays
      expect(body.netPriceCents - body.commissionCents).toBe(body.receiveCents);
      expect(body.priceCents - body.cardChargeCents).toBe(body.netPriceCents);
    }
  });

  it('refuses what is not a price, in a sentence', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    for (const query of ['', '?priceCents=', '?priceCents=0', '?priceCents=-5', '?priceCents=9.5', '?priceCents=abc', '?priceCents=1e3', '?priceCents=99999999999']) {
      const answer = await ask(query);
      expect(answer.response.status, query).toBe(400);
      expect(typeof answer.body.error).toBe('string');
    }
  });

  it('is not a public route: signed out, it is refused like the rest of the world', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    env.SIGNED_OUT_WORLD_CLOSED = 'true'; // as on the live site; the test bindings pin it off for the suites that read signed out
    try {
      const answer = await api('/seller-receives?priceCents=1000');
      expect(answer.response.status).toBe(401);
      expect(answer.body).toMatchObject({ code: 'sign_in_required' });
    } finally { env.SIGNED_OUT_WORLD_CLOSED = 'false'; }
  });
});
