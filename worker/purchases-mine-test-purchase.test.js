// #5534: GET /api/purchases/mine says which orders took the no-card path (`testPurchase`), so My purchases can mark them
// (#5120). The page used to decide it from a `paymentIntentId` this route never sent, so every paid order, a real card payment
// included, read "Test purchase: no card was asked for and nothing was charged."
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, withSession } from './test-helpers.js';

let host;
let buyer;
let buyerUserId;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  host = await signupBuilder('pmt-host');
  buyer = await signupBuilder('pmt-buyer');
  buyerUserId = (await api('/auth/me', withSession(buyer.sessionToken))).body.user.userId;
});

// An order as the purchase writers leave it: the payment's id for a card or bank payment, none for the no-card path.
const order = (id, { totalCents, paymentIntentId = null, method = 'card', basketOrderId = null }) => env.DB.prepare(`
  INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity,
    total_cents, commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, payment_method, basket_order_id)
  VALUES (?, 'i', 't', ?, ?, 'pmt-buyer', ?, 1, ?, 0, 0, 0, ?, ?, ?)
`).bind(id, host.builderId, buyerUserId, totalCents, totalCents, paymentIntentId, method, basketOrderId).run();

describe('GET /api/purchases/mine: which orders are test purchases (#5534)', () => {
  it('is true only for an order with a price and no payment on record, and never sends the payment id', async () => {
    await order('pmt-no-card', { totalCents: 500 });
    await order('pmt-card', { totalCents: 500, paymentIntentId: 'pi_pmt_card' });
    await order('pmt-bank', { totalCents: 941, paymentIntentId: 'pi_pmt_bank', method: 'bank' });
    await order('pmt-cart-line', { totalCents: 700, paymentIntentId: 'pi_pmt_cart', basketOrderId: 'bko_pmt' });
    await order('pmt-free', { totalCents: 0 });

    const mine = await api('/purchases/mine', buyer.session());
    expect(mine.response.status).toBe(200);
    const byId = Object.fromEntries(mine.body.purchases.map((p) => [p.purchaseId, p]));
    expect(byId['pmt-no-card'].testPurchase).toBe(true);
    expect(byId['pmt-card'].testPurchase).toBe(false);
    expect(byId['pmt-bank'].testPurchase).toBe(false);
    expect(byId['pmt-cart-line'].testPurchase).toBe(false);
    expect(byId['pmt-free'].testPurchase).toBe(false); // a free product is not a test: nothing was owed
    // The page needs the answer, not the payment: the id stays on the server.
    expect(JSON.stringify(mine.body)).not.toMatch(/pi_pmt_|paymentIntentId|payment_intent/);
  });

  // #5564: the page was built to write "$19.99 + $2.11 Washington sales tax" from `taxCents`, and this route never sent it, so a taxed
  // order read as its price alone.
  it('sends the sales tax an order carried, apart from what was paid for the product, and 0 for an order with none', async () => {
    // Written with its tax, as the purchase writers do: an order's tax is fixed when it is made (a trigger refuses a later change).
    await env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity,
        total_cents, commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, payment_method, tax_cents, tax_rate_bps, tax_location_code)
      VALUES ('pmt-taxed', 'i', 't', ?, ?, 'pmt-buyer', 1999, 1, 1999, 0, 0, 0, 'pi_pmt_taxed', 'card', 211, 1055, 1726)
    `).bind(host.builderId, buyerUserId).run();
    await order('pmt-untaxed', { totalCents: 1999, paymentIntentId: 'pi_pmt_untaxed' });
    const mine = await api('/purchases/mine', buyer.session());
    const byId = Object.fromEntries(mine.body.purchases.map((p) => [p.purchaseId, p]));
    expect(byId['pmt-taxed']).toMatchObject({ totalCents: 1999, chargedCents: 1999, taxCents: 211 });
    expect(byId['pmt-untaxed']).toMatchObject({ totalCents: 1999, chargedCents: 1999, taxCents: 0 });
    // The rate and the state's location code are the platform's bookkeeping, not the buyer's.
    expect(JSON.stringify(mine.body)).not.toMatch(/taxRateBps|tax_rate|taxLocationCode|1726/);
  });
});
