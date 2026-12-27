// #5809 (leaf 3 of #5795): the price model through the real routes, behind BANK_PRICE_MODEL_ENABLED (off). One product and a cart,
// by card and by bank, with shipping and with a Washington rate: the quote, the pay-ways answer, the cart's quote and both
// checkouts price by a product's bank price, and with the switch off every figure is what it is today. The figures are the
// design's worked cases (#5795). Stripe and the state's rate service are faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { bankPriceCents, cardTotalCents } from '../shared/bank-price.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('bpr-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SALES_TAX_ENABLED', 'SHIPPING_COSTS_ENABLED', 'HELD_SALES_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const modelOn = () => { env.BASKET_CHECKOUT_ENABLED = 'true'; env.PAYMENT_CHOICE_ENABLED = 'true'; env.BANK_PRICE_MODEL_ENABLED = 'true'; };
const choiceOnly = () => { env.BASKET_CHECKOUT_ENABLED = 'true'; env.PAYMENT_CHOICE_ENABLED = 'true'; };

// A host with a lándlet, a buyer, and one seller for each product, each product placed once. A product is
// `{ world }` (a price typed in the world; the migration's trigger gives it its bank price) or `{ bank }` (a seller who typed
// the bank price: both prices written as the Sell save path of leaf 6 will write them), `physical` with `shipCents` to the US.
async function world(tag, products) {
  const host = await signupBuilder(`bpr-host-${tag}`);
  const buyer = await signupBuilder(`bpr-buyer-${tag}`);
  const landletId = `bpr-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const instanceIds = [];
  const sellerIds = [];
  for (const [i, product] of products.entries()) {
    const seller = await signupSeller(`bpr-s${i}-${tag}`);
    sellerIds.push(seller.sellerId);
    const templateId = `bpr-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, ...(product.physical ? {} : { category: 'avatar' }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 },
      priceCents: product.world ?? product.cardCents, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    if (product.bank !== undefined) {
      await env.DB.prepare("UPDATE catalog_templates SET price_typed = 'bank', bank_price_cents = ?, price_cents = ? WHERE template_id = ?").bind(product.bank, product.cardCents, templateId).run();
    }
    if (product.shipCents !== undefined) {
      await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify({ shippingZones: ['us'], shippingZoneCosts: { us: product.shipCents } }), templateId).run();
    }
    if (!product.noPayouts) {
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
        .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    }
    const instanceId = `bpr-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instanceIds.push(instanceId);
  }
  return { buyer, instanceIds, sellerIds, tag };
}
// $20.00 by bank, which is $20.70 in the world.
const TWENTY = { bank: 2000, cardCents: 2070 };

async function withStripe(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  const intents = new Map();
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('webgis.dor.wa.gov')) return new Response('LocationCode=1726 Rate=0.1035 ResultCode=2', { status: 200 }); // 10.35%, the design's row
    if (url.includes('api.resend.com')) return new Response('{}', { status: 200 });
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const body = new URLSearchParams(String(init?.body || ''));
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    calls.push({ path, method, body });
    const answer = (object) => new Response(JSON.stringify(object), { status: 200, headers: { 'content-type': 'application/json' } });
    // A charge read back: the test says what Stripe took (`calls.fee`: a number, 'unknown' for a charge with no balance transaction yet, or
    // 'fails'); unset, the charge is answered like any other object and carries no fee.
    if (method === 'GET' && path.startsWith('charges/') && calls.fee !== undefined) {
      if (calls.fee === 'fails') return new Response(JSON.stringify({ error: { message: 'No such charge' } }), { status: 404, headers: { 'content-type': 'application/json' } });
      return answer({ id: path.split('/')[1].split('?')[0], balance_transaction: calls.fee === 'unknown' ? null : { id: 'txn_bpr', fee: calls.fee } });
    }
    // A payment that was made is remembered, so one that can still be paid is read back as itself (a double tap is handed it again).
    if (method === 'GET' && path.startsWith('payment_intents/') && intents.has(path.split('/')[1].split('?')[0])) return answer(intents.get(path.split('/')[1].split('?')[0]));
    const made = { id: `pi_bpr_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_bpr', amount: Number(body.get('amount')) };
    if (method === 'POST' && path === 'payment_intents') {
      const metadata = Object.fromEntries([...body.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
      intents.set(made.id, { ...made, status: 'requires_payment_method', metadata });
    }
    return answer(made);
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const created = (calls) => calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').map((c) => c.body);
const sentOf = (body) => ({ amount: Number(body.get('amount')), fee: Number(body.get('application_fee_amount')), seller: Number(body.get('amount')) - Number(body.get('application_fee_amount')), method: body.get('payment_method_types[0]') });
const post = (path, who, body = {}) => api(path, who.session({ method: 'POST', body: JSON.stringify(body) }));
// What a cart-shaped payment was started with: one charge on the platform (no fee, no destination), in its order's transfer group.
const startedOf = (body) => ({ amount: Number(body.get('amount')), method: body.get('payment_method_types[0]'), fee: body.get('application_fee_amount'), destination: body.get('transfer_data[destination]'), group: body.get('transfer_group') });
const finish = (started, amount, extra = {}) => finalizeSucceededPaymentIntent(env, { id: started.paymentIntentId, status: 'succeeded', amount, latest_charge: `ch_${started.paymentIntentId}`, metadata: { basketOrderId: started.basketOrderId, ...extra } }, { answeringBuyer: true });
const transfersOf = (calls) => calls.filter((c) => c.path === 'transfers').map((c) => ({ amount: Number(c.body.get('amount')), sellerId: c.body.get('metadata[sellerId]') }));
const carryOf = async (sellerId) => (await env.DB.prepare('SELECT earnings_fraction_units AS units FROM sellers WHERE seller_id = ?').bind(sellerId).first()).units;
const rowOf = (paymentIntentId) => env.DB.prepare('SELECT total_cents, commission_cents, builder_share_cents, builder_share_units, platform_share_cents, payment_method, card_charge_cents, bank_discount_cents, seller_share_units FROM purchases WHERE payment_intent_id = ?').bind(paymentIntentId).first();
const quoteOf = (instanceId, who) => api(`/instances/${instanceId}/purchase-quote`, who.session());
const payWays = (instanceId, who, body = {}) => post(`/instances/${instanceId}/pay-ways`, who, body);
const buy = (instanceId, who, body = {}) => post(`/instances/${instanceId}/purchase`, who, body);
const addToCart = async (who, instanceIds) => { for (const instanceId of instanceIds) expect((await post('/basket', who, { instanceId })).response.status).toBe(201); };
const lineRows = async (id) => (await env.DB.prepare('SELECT total_cents, commission_cents, builder_share_units, card_charge_cents, bank_discount_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(id).all()).results;

describe('one product under the price model (#5809; paid for and finished as a cart of one, #5810)', () => {
  it('$20.00 by bank: the quote says both prices, pay-ways $20.70 and $20.00, and the seller is sent $19.40 when the payment is finished', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('one', [TWENTY]);
    await withStripe(async (calls) => {
      const quote = await quoteOf(instanceId, buyer);
      expect(quote.body).toMatchObject({ paysWithCard: true, unitPriceCents: 2070, unitBankPriceCents: 2000, choosesHowToPay: true });
      const ways = await payWays(instanceId, buyer);
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.card).toMatchObject({ totalCents: 2070, taxCents: 0 });
      expect(ways.body.bank).toMatchObject({ offered: true, totalCents: 2000, savingCents: 70, taxCents: 0 });

      // One charge on the platform, no destination and no fee: the seller is paid by a Transfer when the payment is finished.
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ requiresPayment: true, chargeCents: 2070, totalCents: 2070, paymentMethod: 'card', bankDiscountCents: 0 });
      expect(startedOf(created(calls)[0])).toEqual({ amount: 2070, method: 'card', fee: null, destination: null, group: card.body.basketOrderId });
      // A double tap is handed the same payment, not a second order.
      const again = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' });
      expect(again.body.basketOrderId).toBe(card.body.basketOrderId);
      expect(created(calls)).toHaveLength(1);

      const bank = await buy(instanceId, buyer, { paymentMethod: 'bank', idempotencyKey: 'b1' });
      expect(bank.response.status, JSON.stringify(bank.body)).toBe(200);
      expect(bank.body).toMatchObject({ requiresPayment: true, chargeCents: 2000, paymentMethod: 'bank', bankDiscountCents: 70 });
      expect(startedOf(created(calls)[1])).toMatchObject({ amount: 2000, method: 'us_bank_account', fee: null, destination: null });

      const finished = await (await finish(card.body, 2070)).json();
      // The answer reads as Buy's own always did (`purchase`), and as a cart's (`purchases`).
      expect(finished.purchases).toHaveLength(1);
      expect(finished.purchase.id ?? finished.purchase.purchaseId).toBeTruthy();
      expect(transfersOf(calls)).toEqual([{ amount: 1940, sellerId }]);
      expect(await rowOf(card.body.paymentIntentId)).toEqual({ total_cents: 2000, commission_cents: 60, builder_share_cents: 20, builder_share_units: 20_000_000, platform_share_cents: 40, payment_method: 'card', card_charge_cents: 70, bank_discount_cents: 0, seller_share_units: 1_940_000_000 });
    });
  });

  it('the same product with the model off is priced as it is today, and with every switch off as it was before the choice', async () => {
    const { buyer, instanceIds: [instanceId] } = await world('off', [TWENTY]);
    await withStripe(async (calls) => {
      // The payment choice alone (what is live): $20.70 in the world, the card companies' 90 cents off first, then 3%. A destination charge.
      choiceOnly();
      const quote = await quoteOf(instanceId, buyer);
      expect(quote.body.unitPriceCents).toBe(2070);
      expect('unitBankPriceCents' in quote.body).toBe(false);
      const ways = await payWays(instanceId, buyer);
      expect([ways.body.card.totalCents, ways.body.bank.totalCents, ways.body.bank.savingCents]).toEqual([2070, 1980, 90]);
      const started = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' });
      expect(started.response.status).toBe(200);
      expect('basketOrderId' in started.body).toBe(false);
      expect(sentOf(created(calls)[0])).toEqual({ amount: 2070, fee: 149, seller: 1921, method: 'card' });
      expect(created(calls)[0].get('transfer_data[destination]')).toBe('acct_0_off');
      // BANK_PRICE_MODEL_ENABLED without the payment choice does nothing: the 2% of before the choice.
      delete env.PAYMENT_CHOICE_ENABLED;
      env.BANK_PRICE_MODEL_ENABLED = 'true';
      expect((await payWays(instanceId, buyer)).response.status).toBe(404);
      expect((await buy(instanceId, buyer, { idempotencyKey: 'c2' })).response.status).toBe(200);
      expect(sentOf(created(calls)[1])).toEqual({ amount: 2070, fee: 41, seller: 2029, method: 'card' });
    });
  });

  it('a price typed in the world ($20.00) is what a card pays; by bank it is $19.31; the seller is sent $18.73 and 0.07 of a cent is carried', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('typed', [{ world: 2000 }]);
    const stored = await env.DB.prepare('SELECT price_cents, bank_price_cents, price_typed FROM catalog_templates WHERE template_id = ?').bind('bpr-t0-typed').first();
    expect(stored).toEqual({ price_cents: 2000, bank_price_cents: 1931, price_typed: 'card' }); // the trigger of migration 0308
    await withStripe(async (calls) => {
      expect((await quoteOf(instanceId, buyer)).body).toMatchObject({ unitPriceCents: 2000, unitBankPriceCents: 1931 });
      const ways = await payWays(instanceId, buyer);
      expect([ways.body.card.totalCents, ways.body.bank.totalCents, ways.body.bank.savingCents]).toEqual([2000, 1931, 69]);
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(startedOf(created(calls)[0])).toMatchObject({ amount: 2000, method: 'card', fee: null, destination: null });
      const bank = await buy(instanceId, buyer, { paymentMethod: 'bank', idempotencyKey: 'b1' });
      expect(bank.response.status, JSON.stringify(bank.body)).toBe(200);
      expect(startedOf(created(calls)[1])).toMatchObject({ amount: 1931, method: 'us_bank_account' });
      await finish(card.body, 2000);
      expect(transfersOf(calls)).toEqual([{ amount: 1873, sellerId }]); // $18.7307 exactly
      expect(await carryOf(sellerId)).toBe(70_000);
    });
  });

  it('bought alone twice at 50 cents by bank (48.5 cents owed each time): the seller is sent 48 cents, then 49', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('carry', [{ bank: 50, cardCents: cardTotalCents(50) }]);
    const second = await signupBuilder('bpr-buyer-carry-2');
    await withStripe(async (calls) => {
      const a = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'a' });
      expect(a.response.status, JSON.stringify(a.body)).toBe(200);
      await finish(a.body, a.body.chargeCents);
      const b = await buy(instanceId, second, { paymentMethod: 'card', idempotencyKey: 'b' });
      expect(b.response.status, JSON.stringify(b.body)).toBe(200);
      await finish(b.body, b.body.chargeCents);
      expect(transfersOf(calls).map((t) => t.amount)).toEqual([48, 49]);
      expect(await carryOf(sellerId)).toBe(0);
    });
  });

  it('an avatar is bought once: two of it alone is refused before any payment', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId] } = await world('once', [TWENTY]);
    await withStripe(async (calls) => {
      const refused = await buy(instanceId, buyer, { paymentMethod: 'card', quantity: 2, idempotencyKey: 'c1' });
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toMatch(/bought once.*You were not charged\.$/);
      expect(created(calls)).toHaveLength(0);
      expect((await buy(instanceId, buyer, { paymentMethod: 'card', quantity: 0, idempotencyKey: 'c2' })).response.status).toBe(400);
    });
  });

  // #5272, behind its own switch (off): a seller who has not finished payout set-up. Bought alone under the model it is the cart's held
  // line: one charge on the platform, nothing transferred, and the seller's share held in the ledger, its cents decided by the carry.
  it('a held sale bought alone: nothing is transferred, and what is held for the seller follows the carry (48 cents, then 49)', async () => {
    modelOn();
    env.HELD_SALES_ENABLED = 'true';
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('held', [{ bank: 50, cardCents: cardTotalCents(50), noPayouts: true }]);
    const second = await signupBuilder('bpr-buyer-held-2');
    await withStripe(async (calls) => {
      const refusedBank = await buy(instanceId, buyer, { paymentMethod: 'bank', idempotencyKey: 'b' });
      expect(refusedBank.body.code).toBe('bank_not_offered'); // a held sale is paid by card only
      for (const [who, key] of [[buyer, 'a'], [second, 'b2']]) {
        const started = await buy(instanceId, who, { paymentMethod: 'card', idempotencyKey: key });
        expect(started.response.status, JSON.stringify(started.body)).toBe(200);
        expect(startedOf(created(calls).at(-1))).toMatchObject({ amount: cardTotalCents(50), fee: null, destination: null });
        await finish(started.body, started.body.chargeCents);
      }
      expect(transfersOf(calls)).toEqual([]);
      const { results: held } = await env.DB.prepare("SELECT amount_cents, state FROM held_seller_shares WHERE seller_id = ? ORDER BY amount_cents").bind(sellerId).all();
      expect(held).toEqual([{ amount_cents: 48, state: 'held' }, { amount_cents: 49, state: 'held' }]);
      expect(await carryOf(sellerId)).toBe(0);
    });
  });

  it('a Washington buyer at 10.35% pays $22.84 by card and $22.07 by bank; the tax stays out of every share', async () => {
    modelOn();
    env.SALES_TAX_ENABLED = 'true';
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('wa', [TWENTY]);
    await withStripe(async (calls) => {
      const ways = await payWays(instanceId, buyer, { taxZip: '98101' });
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.card).toMatchObject({ totalCents: 2284, taxCents: 214 });
      expect(ways.body.bank).toMatchObject({ totalCents: 2207, taxCents: 207, savingCents: 70 });
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', taxZip: '98101', idempotencyKey: 'c1' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ chargeCents: 2284, taxCents: 214 });
      expect(startedOf(created(calls)[0])).toMatchObject({ amount: 2284, method: 'card', fee: null });
      const bank = await buy(instanceId, buyer, { paymentMethod: 'bank', taxZip: '98101', idempotencyKey: 'b1' });
      expect(bank.response.status, JSON.stringify(bank.body)).toBe(200);
      expect(startedOf(created(calls)[1])).toMatchObject({ amount: 2207, method: 'us_bank_account' });
      await finish(card.body, 2284);
      expect(transfersOf(calls)).toEqual([{ amount: 1940, sellerId }]); // the $2.14 of tax stays on the platform's balance
    });
  });

  it('$20.00 with $6.00 shipping is $26.82 by card and $26.00 by bank, and the seller is sent $25.22', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('ship', [{ ...TWENTY, physical: true, shipCents: 600 }]);
    env.SHIPPING_COSTS_ENABLED = 'true'; // after the product is made: the test writes its US amount straight into the row
    await withStripe(async (calls) => {
      const ways = await payWays(instanceId, buyer, { shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect([ways.body.card.totalCents, ways.body.bank.totalCents, ways.body.bank.savingCents, ways.body.shippingCents]).toEqual([2682, 2600, 82, 600]);
      // #5813: the card's own price figure carries the bank price with that shipping in it beside the card price.
      const priced = await api(`/instances/${instanceId}/purchase-quote?priceForMe=1`, buyer.session());
      expect(priced.body, JSON.stringify(priced.body)).toMatchObject({ shippingIncluded: { totalCents: 2682, bankCents: 2600 } });
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', shippingAddress: TEST_SHIPPING_ADDRESS, idempotencyKey: 'c1' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ chargeCents: 2682, shippingCents: 600 });
      expect(startedOf(created(calls)[0])).toMatchObject({ amount: 2682, method: 'card', fee: null });
      const finished = await (await finish(card.body, 2682, { shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) })).json();
      expect(typeof finished.deliveryConfirmUrl).toBe('string'); // a shipped product bought alone still gets its delivery link
      expect(transfersOf(calls)).toEqual([{ amount: 2522, sellerId }]);
    });
  });

  // #5817: a shipping amount stored before the switch is card-side ($1.83 with $12.17 is $14.00 in the world). The model reads the
  // amount as bank-side, so left as it is the same product would cost $14.24 at the switch. Migration 0314 converts each stored amount
  // once (worker/shipping-amounts-bank-side.test.js holds its arithmetic); this is the figure it stores for this product, met by the
  // real routes on each side of the switch.
  it('a product priced before the switch with $12.17 shipping is $14.00 before it, $14.24 after it unconverted, and $14.00 with the converted amount', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId], tag } = await world('shipkeep', [{ world: 183, physical: true, shipCents: 1217 }]);
    env.SHIPPING_COSTS_ENABLED = 'true';
    const cardTotal = async () => (await payWays(instanceId, buyer, { shippingAddress: TEST_SHIPPING_ADDRESS })).body.card.totalCents;
    await withStripe(async (calls) => {
      expect(await cardTotal()).toBe(1400); // today: the price in the world and the amount
      env.BANK_PRICE_MODEL_ENABLED = 'true';
      expect(await cardTotal()).toBe(1424); // the model, with the stored amount read as bank-side
      await env.DB.prepare('UPDATE catalog_templates SET metadata_json = ? WHERE template_id = ?').bind(JSON.stringify({ shippingZones: ['us'], shippingZoneCosts: { us: 1193 } }), `bpr-t0-${tag}`).run();
      expect(await cardTotal()).toBe(1400); // the model, with the amount the migration stores
      const card = await buy(instanceId, buyer, { paymentMethod: 'card', shippingAddress: TEST_SHIPPING_ADDRESS, idempotencyKey: 'keep1' });
      expect(card.body, JSON.stringify(card.body)).toMatchObject({ chargeCents: 1400 });
      await finish(card.body, 1400, { shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) });
      // The seller receives 97% of the bank price with its shipping: $1.49 and $11.93 is $13.42, of which $13.01 (and part of a cent carried).
      expect(transfersOf(calls)).toEqual([{ amount: 1301, sellerId }]);
    });
  });

  it('a bank price of 40 cents (72 by card) is card only, and the answer says why, with the minimum from the server (#5813)', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId] } = await world('lowbank', [{ bank: 40, cardCents: 72 }]);
    await withStripe(async () => {
      const ways = await payWays(instanceId, buyer, {});
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.bank).toMatchObject({ offered: false, notOfferedReason: 'below_bank_minimum', bankMinimumCents: 50, totalCents: 40 });
      expect(ways.body.card.totalCents).toBe(72);
    });
  });

  it('with the model off a total under the bank minimum is not offered and carries no reason, as before (#5813)', async () => {
    choiceOnly();
    const { buyer, instanceIds: [instanceId] } = await world('lowoff', [{ world: 40 }]);
    await withStripe(async () => {
      const ways = await payWays(instanceId, buyer, {});
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.bank.offered).toBe(false);
      expect('notOfferedReason' in ways.body.bank).toBe(false);
    });
  });

  it('a price in the world with no bank price is refused before any payment, and a cart lists it as not for sale', async () => {
    // Made before the model is on, as any such product must have been: with it on the save path refuses the price (leaf 6, #5812).
    const { buyer, instanceIds: [instanceId] } = await world('tiny', [{ world: 20 }]);
    modelOn();
    await withStripe(async (calls) => {
      const refused = await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' });
      expect(refused.response.status).toBe(409);
      expect(refused.body.code).toBe('not_for_sale');
      expect(refused.body.error).toMatch(/You were not charged\.$/);
      expect((await payWays(instanceId, buyer)).response.status).toBe(409);
      expect(created(calls)).toHaveLength(0);
      await addToCart(buyer, [instanceId]);
      const cart = await api('/basket/quote', buyer.session());
      expect(cart.response.status, JSON.stringify(cart.body)).toBe(200);
      expect(cart.body.payable).toBe(false);
      expect(cart.body.lines[0]).toMatchObject({ status: 'not_for_sale', code: 'not_for_sale' });
      expect(cart.body.totals).toMatchObject({ totalCents: 0, bankTotalCents: 0 });
    });
  });
});

describe('a cart under the price model (#5809)', () => {
  const TWO = [{ bank: 1200, cardCents: 1254 }, { bank: 750, cardCents: 796 }];

  it('two sellers, $12.00 and $7.50 by bank: the quote reads $20.50 of lines, 30 cents off for one card charge, $20.20 by card and $19.50 by bank', async () => {
    modelOn();
    const { buyer, instanceIds } = await world('cart', TWO);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const quote = await api('/basket/quote', buyer.session());
      expect(quote.response.status, JSON.stringify(quote.body)).toBe(200);
      expect(quote.body.payable).toBe(true);
      expect(quote.body.lines.map((l) => [l.unitPriceCents, l.lineTotalCents, l.lineBankCents])).toEqual([[1254, 1254, 1200], [796, 796, 750]]);
      expect(quote.body.totals).toEqual({ goodsCents: 2050, shippingCents: 0, totalCents: 2020, linesCents: 2050, oneChargeDiscountCents: 30, bankTotalCents: 1950 });
      const ways = await post('/basket/pay-ways', buyer);
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.card.totalCents).toBe(2020);
      expect(ways.body.bank).toMatchObject({ offered: true, totalCents: 1950, savingCents: 70 });

      const card = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body).toMatchObject({ requiresPayment: true, totalCents: 2020, paymentMethod: 'card', bankDiscountCents: 0 });
      expect(Number(created(calls)[0].get('amount'))).toBe(2020);
      // Each line keeps its bank price, the part of the 70 cents a card added (43 and 27), and the commission that leaves its
      // seller the whole cents of 97% ($11.64, and $7.27 of $7.275).
      expect(await lineRows(card.body.basketOrderId)).toEqual([
        { total_cents: 1200, commission_cents: 36, builder_share_units: 12_000_000, card_charge_cents: 43, bank_discount_cents: 0 },
        { total_cents: 750, commission_cents: 23, builder_share_units: 7_500_000, card_charge_cents: 27, bank_discount_cents: 0 },
      ]);
    });
  });

  it('by bank the cart is one bank payment for the bank prices, and each line records what a card would have added', async () => {
    modelOn();
    const { buyer, instanceIds } = await world('cartbank', TWO);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const bank = await post('/basket/checkout', buyer, { paymentMethod: 'bank' });
      expect(bank.response.status, JSON.stringify(bank.body)).toBe(200);
      expect(bank.body).toMatchObject({ requiresPayment: true, totalCents: 1950, paymentMethod: 'bank', bankDiscountCents: 70 });
      expect(Number(created(calls)[0].get('amount'))).toBe(1950);
      expect(created(calls)[0].get('payment_method_types[0]')).toBe('us_bank_account');
      expect((await lineRows(bank.body.basketOrderId)).map((l) => [l.total_cents, l.commission_cents, l.card_charge_cents, l.bank_discount_cents])).toEqual([[1200, 36, 0, 43], [750, 23, 0, 27]]);
    });
  });

  it('a cart of one product is charged that product\'s price in the world, the same as buying it alone', async () => {
    modelOn();
    const { buyer, instanceIds } = await world('cartone', [{ world: 2000 }]);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const quote = await api('/basket/quote', buyer.session());
      expect(quote.body.totals).toEqual({ goodsCents: 2000, shippingCents: 0, totalCents: 2000, linesCents: 2000, oneChargeDiscountCents: 0, bankTotalCents: 1931 });
      const card = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(Number(created(calls)[0].get('amount'))).toBe(2000);
      expect(await lineRows(card.body.basketOrderId)).toEqual([{ total_cents: 1931, commission_cents: 58, builder_share_units: 19_310_000, card_charge_cents: 69, bank_discount_cents: 0 }]);
    });
  });

  // Second read of #5827 (higglehaven9): the checkout takes a free line out before pricing, so the quote must not count it as a second
  // thing in the payment. (The reader's sharper case, a free product that carries a shipping amount from a seller with no payout
  // account, is being closed at its source by #5829: such a product stops being free. This test holds before and after that.)
  it('a priced product beside a free one: the quote\'s Total is what the checkout charges, the priced product\'s price in the world', async () => {
    modelOn();
    let typedWorld = 2000; // a typed price one cent above its bank price's card total, so "alone" and "card total of the sum" differ
    while (cardTotalCents(bankPriceCents(typedWorld)) === typedWorld) typedWorld += 1;
    const { buyer, instanceIds } = await world('freebeside', [{ world: typedWorld }, { world: 0, noPayouts: true }]);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const quote = await api('/basket/quote', buyer.session());
      expect(quote.response.status, JSON.stringify(quote.body)).toBe(200);
      expect(quote.body.lines.map((l) => [l.status, l.paysWithCard, l.unitPriceCents, l.lineTotalCents])).toEqual([['ok', true, typedWorld, typedWorld], ['ok', false, 0, 0]]);
      expect(quote.body.totals).toEqual({ goodsCents: typedWorld, shippingCents: 0, totalCents: typedWorld, linesCents: typedWorld, oneChargeDiscountCents: 0, bankTotalCents: bankPriceCents(typedWorld) });
      const card = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(card.body.totalCents).toBe(typedWorld);
      expect(Number(created(calls)[0].get('amount'))).toBe(quote.body.totals.totalCents);
      expect(card.body.freePurchases).toHaveLength(1); // the free product is taken with no payment
    });
  });

  it('the same cart with the model off is quoted and charged as it is today', async () => {
    choiceOnly();
    const { buyer, instanceIds } = await world('cartoff', TWO);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const quote = await api('/basket/quote', buyer.session());
      expect(quote.body.totals).toEqual({ goodsCents: 2050, shippingCents: 0, totalCents: 2050 });
      expect(quote.body.lines.every((l) => !('lineBankCents' in l))).toBe(true);
      const ways = await post('/basket/pay-ways', buyer);
      // The card companies' charge on $20.50 is 89 cents: that is what paying by bank takes off today.
      expect([ways.body.card.totalCents, ways.body.bank.totalCents, ways.body.bank.savingCents]).toEqual([2050, 1961, 89]);
      const card = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(card.response.status, JSON.stringify(card.body)).toBe(200);
      expect(Number(created(calls)[0].get('amount'))).toBe(2050);
      const rows = await lineRows(card.body.basketOrderId);
      expect(rows.map((l) => l.total_cents + l.card_charge_cents)).toEqual([1254, 796]);
      expect(rows.reduce((sum, l) => sum + l.card_charge_cents, 0)).toBe(89);
    });
  });
});

// Finishing a payment priced by the model: the seller's whole cents come from their carry (worker/lib/seller-carry.js, #5810), and the
// cart's own Transfer sends what the order rows say.
describe('finishing a cart priced by the model (#5809, #5810)', () => {
  it('a cart by card: each seller is transferred the whole cents of their 97% ($11.64, and $7.27 of $7.275)', async () => {
    modelOn();
    const { buyer, instanceIds, sellerIds } = await world('fincart', [{ bank: 1200, cardCents: 1254 }, { bank: 750, cardCents: 796 }]);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      const started = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      await finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: 2020, latest_charge: 'ch_bpr_cart', metadata: { basketOrderId: started.body.basketOrderId } });
      const { results } = await env.DB.prepare('SELECT seller_id, total_cents, commission_cents, card_charge_cents, builder_share_units FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(results.map((r) => [r.total_cents, r.commission_cents, r.card_charge_cents, r.builder_share_units])).toEqual([[1200, 36, 43, 12_000_000], [750, 23, 27, 7_500_000]]);
      const transfers = calls.filter((c) => c.path === 'transfers');
      expect(sellerIds.map((id) => Number(transfers.find((c) => c.body.get('metadata[sellerId]') === id)?.body.get('amount')))).toEqual([1164, 727]);
    });
  });
});

describe('the fee Stripe really took is stored on the order when the payment is finished (#5810)', () => {
  const feeOf = async (basketOrderId) => (await env.DB.prepare('SELECT stripe_fee_cents FROM basket_orders WHERE basket_order_id = ?').bind(basketOrderId).first()).stripe_fee_cents;
  const chargeReads = (calls) => calls.filter((c) => c.method === 'GET' && c.path.startsWith('charges/'));

  it('once, from the charge\'s balance transaction: a card from abroad took $1.21 where the model reckoned 90 cents', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId] } = await world('fee', [TWENTY]);
    await withStripe(async (calls) => {
      const started = (await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' })).body;
      expect(await feeOf(started.basketOrderId)).toBeNull();
      calls.fee = 121; // 2.9% and 30 cents on $20.70 is 90 cents; a card from abroad costs 1.5% more
      await finish(started, 2070);
      expect(await feeOf(started.basketOrderId)).toBe(121);
      expect(chargeReads(calls)).toHaveLength(1);
      expect(chargeReads(calls)[0].path).toBe(`charges/ch_${started.paymentIntentId}?expand%5B%5D=balance_transaction`);
      // The webhook finishing the same payment afterwards asks nothing more and changes nothing.
      calls.fee = 999;
      await finish(started, 2070);
      expect(await feeOf(started.basketOrderId)).toBe(121);
      expect(chargeReads(calls)).toHaveLength(1);
    });
  });

  it('a fee not known yet, or a read that fails, never fails the payment and is tried again at the next finish', async () => {
    modelOn();
    const { buyer, instanceIds: [instanceId], sellerIds: [sellerId] } = await world('feelate', [TWENTY]);
    await withStripe(async (calls) => {
      const started = (await buy(instanceId, buyer, { paymentMethod: 'card', idempotencyKey: 'c1' })).body;
      calls.fee = 'fails';
      const finished = await (await finish(started, 2070)).json();
      expect(finished.purchases).toHaveLength(1); // the order is finished and the seller paid whatever the read did
      expect(transfersOf(calls)).toEqual([{ amount: 1940, sellerId }]);
      expect(await feeOf(started.basketOrderId)).toBeNull();
      calls.fee = 'unknown';
      await finish(started, 2070);
      expect(await feeOf(started.basketOrderId)).toBeNull();
      calls.fee = 90;
      await finish(started, 2070);
      expect(await feeOf(started.basketOrderId)).toBe(90);
      expect(transfersOf(calls)).toHaveLength(1); // and the seller was transferred once
    });
  });

  it('with the model off nothing is read and nothing is stored', async () => {
    choiceOnly();
    const { buyer, instanceIds } = await world('feeoff', [{ bank: 1200, cardCents: 1254 }, { bank: 750, cardCents: 796 }]);
    await addToCart(buyer, instanceIds);
    await withStripe(async (calls) => {
      calls.fee = 89;
      const started = (await post('/basket/checkout', buyer, { paymentMethod: 'card' })).body;
      await finish(started, started.totalCents);
      expect(chargeReads(calls)).toHaveLength(0);
      expect(await feeOf(started.basketOrderId)).toBeNull();
    });
  });
});
