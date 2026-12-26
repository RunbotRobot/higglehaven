// #5810 (leaf 4 of #5795): the seller's 97% in whole cents through a carry per seller, decided in the batch that writes the
// order row. The statements are run against the real database (D1 binds numbers as REALs; see worker/lib/builder-share.js),
// and carts are finished through the real routes with Stripe faked at the fetch boundary. Behind BANK_PRICE_MODEL_ENABLED
// (off): with it off no order carries an exact seller share and no carry moves. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { sellerCarryStatements, takesSellerCarry } from './lib/seller-carry.js';
import { heldShareStatement } from './lib/held-sales.js';
import { sellerTransfer, sharesOfBankPrice, cardTotalCents } from '../shared/bank-price.js';
import { SHARE_UNITS_PER_CENT as U } from '../shared/money.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('sc-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const modelOn = () => { env.BASKET_CHECKOUT_ENABLED = 'true'; env.PAYMENT_CHOICE_ENABLED = 'true'; env.BANK_PRICE_MODEL_ENABLED = 'true'; };

// A host with a lándlet and one seller for each entry of `products` ({ bank } in cents, typed as a bank price), each product
// placed once (shipped products: shipping costs are off, so nothing is added for sending them). `sameSeller` puts every product with the first seller.
async function world(tag, products, { sameSeller = false } = {}) {
  const host = await signupBuilder(`sc-host-${tag}`);
  const landletId = `sc-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const instanceIds = [];
  const sellerIds = [];
  let seller = null;
  for (const [i, product] of products.entries()) {
    if (!seller || !sameSeller) {
      seller = await signupSeller(`sc-s${i}-${tag}`);
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
        .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    }
    sellerIds.push(seller.sellerId);
    const templateId = `sc-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 },
      priceCents: cardTotalCents(product.bank), sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    await env.DB.prepare("UPDATE catalog_templates SET price_typed = 'bank', bank_price_cents = ?, price_cents = ? WHERE template_id = ?").bind(product.bank, cardTotalCents(product.bank), templateId).run();
    const instanceId = `sc-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instanceIds.push(instanceId);
  }
  return { instanceIds, sellerIds, tag };
}

async function withStripe(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) return new Response('{}', { status: 200 });
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path: url.split('/v1/')[1], method: init?.method || 'GET', body });
    return new Response(JSON.stringify({ id: `obj_sc_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_sc', amount: Number(body.get('amount')) }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
}
const post = (path, who, body = {}) => api(path, who.session({ method: 'POST', body: JSON.stringify(body) }));
const carryOf = async (sellerId) => (await env.DB.prepare('SELECT earnings_fraction_units AS units FROM sellers WHERE seller_id = ?').bind(sellerId).first()).units;
const transfersTo = (calls, sellerId) => calls.filter((c) => c.path === 'transfers' && c.body.get('metadata[sellerId]') === sellerId).map((c) => Number(c.body.get('amount')));
const rowsOf = async (basketOrderId) => (await env.DB.prepare('SELECT purchase_id, seller_id, total_cents, commission_cents, builder_share_cents, platform_share_cents, seller_share_units, platform_share_units FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(basketOrderId).all()).results;

// One buyer puts `lines` ([instanceId, quantity]) in a cart and starts paying by card. Returns the started checkout.
async function startCart(tag, lines) {
  const buyer = await signupBuilder(`sc-buyer-${tag}`);
  for (const [instanceId, quantity] of lines) {
    expect((await post('/basket', buyer, { instanceId, quantity })).response.status).toBe(201);
  }
  const started = await post('/basket/checkout', buyer, { paymentMethod: 'card', shippingAddress: TEST_SHIPPING_ADDRESS });
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  return started.body;
}
const succeeded = (started) => ({ id: started.paymentIntentId, status: 'succeeded', amount: started.totalCents, latest_charge: `ch_${started.paymentIntentId}`, metadata: { basketOrderId: started.basketOrderId, shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS) } });

describe('a cart line\'s seller cents come from the seller\'s carry (#5810)', () => {
  it('five at 10 cents by bank is 48.5 cents owed: the first cart sends 48 and carries half a cent, the second sends 49', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellerIds: [sellerId] } = await world('half', [{ bank: 10 }]);
    await withStripe(async (calls) => {
      const first = await startCart('half-1', [[instanceId, 5]]);
      expect(first.totalCents).toBe(cardTotalCents(50));
      // Nothing is decided at checkout: the line holds the whole cents of its own share, and the carry has not moved.
      const line = await env.DB.prepare('SELECT total_cents, commission_cents, seller_share_units, platform_share_units FROM basket_order_lines WHERE basket_order_id = ?').bind(first.basketOrderId).first();
      expect(line).toEqual({ total_cents: 50, commission_cents: 2, seller_share_units: 48_500_000, platform_share_units: 500_000 });
      expect(await carryOf(sellerId)).toBe(0);
      await finalizeSucceededPaymentIntent(env, succeeded(first));
      expect((await rowsOf(first.basketOrderId)).map((r) => [r.total_cents, r.commission_cents, r.builder_share_cents, r.platform_share_cents, r.seller_share_units, r.platform_share_units]))
        .toEqual([[50, 2, 0, 2, 48_500_000, 500_000]]);
      expect(await carryOf(sellerId)).toBe(500_000);
      const second = await startCart('half-2', [[instanceId, 5]]);
      await finalizeSucceededPaymentIntent(env, succeeded(second));
      expect((await rowsOf(second.basketOrderId)).map((r) => [r.total_cents, r.commission_cents, r.platform_share_cents])).toEqual([[50, 1, 1]]);
      expect(await carryOf(sellerId)).toBe(0);
      expect(transfersTo(calls, sellerId)).toEqual([48, 49]); // 97 cents on a dollar of bank prices, exactly
    });
  });

  it('two lines of one seller in a cart share the carry, and another seller\'s carry is its own', async () => {
    modelOn();
    // 33 and 34 cents from one seller (32.01 and 32.98 cents owed: 64.99 together), 75 cents from another (72.75 owed).
    const { instanceIds, sellerIds } = await world('lines', [{ bank: 33 }, { bank: 34 }], { sameSeller: true });
    const other = await world('lines-b', [{ bank: 75 }]);
    await withStripe(async (calls) => {
      const started = await startCart('lines-1', [[instanceIds[0], 1], [instanceIds[1], 1], [other.instanceIds[0], 1]]);
      await finalizeSucceededPaymentIntent(env, succeeded(started));
      const rows = await rowsOf(started.basketOrderId);
      // The first line leaves 0.01 of a cent in the carry, which the second line's 32.98 turns into 32.99: still 32 cents.
      expect(rows.map((r) => r.total_cents - r.commission_cents)).toEqual([32, 32, 72]);
      expect(await carryOf(sellerIds[0])).toBe(990_000);
      expect(await carryOf(other.sellerIds[0])).toBe(750_000);
      expect(transfersTo(calls, sellerIds[0])).toEqual([64]);
      expect(transfersTo(calls, other.sellerIds[0])).toEqual([72]);
      // The same cart again: the first seller is now owed 0.99 + 64.99 = 65.98 cents, so 65 are sent; the other 0.75 + 72.75 = 73.5, so 73.
      const again = await startCart('lines-2', [[instanceIds[0], 1], [instanceIds[1], 1], [other.instanceIds[0], 1]]);
      await finalizeSucceededPaymentIntent(env, succeeded(again));
      expect(transfersTo(calls, sellerIds[0])).toEqual([64, 65]);
      expect(transfersTo(calls, other.sellerIds[0])).toEqual([72, 73]);
      expect([await carryOf(sellerIds[0]), await carryOf(other.sellerIds[0])]).toEqual([980_000, 500_000]);
    });
  });

  it('a payment finished twice at once moves the carry once, and a checkout never finished moves nothing', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellerIds: [sellerId] } = await world('twice', [{ bank: 10 }]);
    await withStripe(async (calls) => {
      const abandoned = await startCart('twice-0', [[instanceId, 5]]);
      expect(abandoned.basketOrderId).toBeTruthy();
      expect(await carryOf(sellerId)).toBe(0); // quoted and started, never paid: nothing is spent from the carry
      const started = await startCart('twice-1', [[instanceId, 5]]);
      const pi = succeeded(started);
      const results = await Promise.allSettled([finalizeSucceededPaymentIntent(env, pi), finalizeSucceededPaymentIntent(env, pi), finalizeSucceededPaymentIntent(env, pi)]);
      expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
      const rows = await rowsOf(started.basketOrderId);
      expect(rows).toHaveLength(1);
      expect(rows[0].commission_cents).toBe(2);
      expect(await carryOf(sellerId)).toBe(500_000);
      await finalizeSucceededPaymentIntent(env, pi); // and once more, later (a redelivered webhook)
      expect(await carryOf(sellerId)).toBe(500_000);
      expect(new Set(transfersTo(calls, sellerId))).toEqual(new Set([48]));
    });
  });

  it('two different payments finished at once each take their turn at the carry', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellerIds: [sellerId] } = await world('pair', [{ bank: 10 }]);
    await withStripe(async (calls) => {
      const a = await startCart('pair-a', [[instanceId, 5]]);
      const b = await startCart('pair-b', [[instanceId, 5]]);
      await Promise.all([finalizeSucceededPaymentIntent(env, succeeded(a)), finalizeSucceededPaymentIntent(env, succeeded(b))]);
      const sent = [...(await rowsOf(a.basketOrderId)), ...(await rowsOf(b.basketOrderId))].map((r) => r.total_cents - r.commission_cents).sort();
      expect(sent).toEqual([48, 49]);
      expect(await carryOf(sellerId)).toBe(0);
      expect(transfersTo(calls, sellerId).sort()).toEqual([48, 49]);
    });
  });

  it('with the model off a cart is finished as it is today: no exact seller share is stored and no carry moves', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { instanceIds: [instanceId], sellerIds: [sellerId] } = await world('off', [{ bank: 2000 }]);
    await env.DB.prepare('UPDATE sellers SET earnings_fraction_units = 999999 WHERE seller_id = ?').bind(sellerId).run(); // even a full carry is left alone
    await withStripe(async (calls) => {
      const started = await startCart('off-1', [[instanceId, 1]]);
      await finalizeSucceededPaymentIntent(env, succeeded(started));
      const [row] = await rowsOf(started.basketOrderId);
      // $20.70 in the world today: the card companies' 90 cents off, then 3% of $19.80 (59 cents), so the seller is sent $19.21.
      expect([row.total_cents, row.commission_cents, row.seller_share_units, row.platform_share_units]).toEqual([1980, 59, null, null]);
      expect(await carryOf(sellerId)).toBe(999_999);
      expect(transfersTo(calls, sellerId)).toEqual([1921]);
    });
  });
});

describe('the carry\'s statements against the real database (#5810)', () => {
  // One real order row to work on, made through the routes; each case sets its total and the seller's carry, then runs the batch.
  let purchaseId;
  let sellerId;
  beforeAll(async () => {
    modelOn();
    const made = await world('sql', [{ bank: 2000 }]);
    sellerId = made.sellerIds[0];
    await withStripe(async () => {
      const started = await startCart('sql-1', [[made.instanceIds[0], 1]]);
      await finalizeSucceededPaymentIntent(env, succeeded(started));
      purchaseId = (await rowsOf(started.basketOrderId))[0].purchase_id;
    });
    for (const name of SWITCHES) delete env[name];
  });
  const setUp = (bankCents, carryUnits) => env.DB.batch([
    env.DB.prepare('UPDATE purchases SET total_cents = ?, commission_cents = ?, builder_share_cents = ?, platform_share_cents = 0 WHERE purchase_id = ?')
      .bind(bankCents, bankCents - Math.floor(sharesOfBankPrice(bankCents).sellerUnits / U), Math.floor(bankCents / 100), purchaseId),
    env.DB.prepare('UPDATE sellers SET earnings_fraction_units = ? WHERE seller_id = ?').bind(carryUnits, sellerId),
  ]);
  const read = () => env.DB.prepare('SELECT p.total_cents, p.commission_cents, p.builder_share_cents, p.platform_share_cents, s.earnings_fraction_units AS carry FROM purchases p, sellers s WHERE p.purchase_id = ? AND s.seller_id = ?').bind(purchaseId, sellerId).first();

  it('agree with the model for every carry and price tried: whole cents now, the rest carried, never a fraction of a cent stored', async () => {
    for (const bankCents of [1, 10, 33, 49, 50, 99, 100, 2000, 99_999]) {
      for (const carryUnits of [0, 1, 29_999, 30_000, 500_000, 970_000, 999_999]) {
        await setUp(bankCents, carryUnits);
        const shareUnits = sharesOfBankPrice(bankCents).sellerUnits;
        await env.DB.batch(sellerCarryStatements(env.DB, { purchaseId, sellerId, shareUnits }));
        const expected = sellerTransfer(carryUnits, shareUnits);
        const after = await read();
        expect([after.total_cents - after.commission_cents, after.carry], `bank ${bankCents} carry ${carryUnits}`).toEqual([expected.cents, expected.carryUnits]);
        expect(Number.isInteger(after.commission_cents) && Number.isInteger(after.carry)).toBe(true);
        expect(after.commission_cents).toBeGreaterThanOrEqual(0);
        expect(after.platform_share_cents).toBe(after.commission_cents - after.builder_share_cents);
        expect(after.platform_share_cents).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('a thousand sales at 10 cents send the seller $97.00, with under a cent left in the carry', async () => {
    await setUp(10, 0);
    const shareUnits = sharesOfBankPrice(10).sellerUnits;
    let sentCents = 0;
    const counts = new Map();
    for (let sale = 0; sale < 1000; sale += 1) {
      await env.DB.batch([
        env.DB.prepare('UPDATE purchases SET commission_cents = 1 WHERE purchase_id = ?').bind(purchaseId), // the row as a new order is written: 9 cents of its own
        ...sellerCarryStatements(env.DB, { purchaseId, sellerId, shareUnits }),
      ]);
      const after = await read();
      const cents = after.total_cents - after.commission_cents;
      sentCents += cents;
      counts.set(cents, (counts.get(cents) || 0) + 1);
    }
    expect(sentCents).toBe(9700);
    expect(Object.fromEntries(counts)).toEqual({ 9: 300, 10: 700 }); // the design's row: 10 cents on 700 sales, 9 on 300
    expect((await read()).carry).toBe(0);
  });

  it('a seller whose row is gone changes nothing, and a held sale\'s ledger follows its order row', async () => {
    await setUp(50, 500_000);
    await env.DB.batch(sellerCarryStatements(env.DB, { purchaseId, sellerId: 'seller-that-never-was', shareUnits: 48_500_000 }));
    expect(await read()).toMatchObject({ commission_cents: 2, carry: 500_000 });
    // A held line: its ledger row is written with the whole cents quoted (48), then follows the order row to 49.
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE purchase_id = ?').bind(purchaseId).run();
    await env.DB.batch([
      heldShareStatement(env.DB, { purchaseId, sellerId, amountCents: 48 }),
      ...sellerCarryStatements(env.DB, { purchaseId, sellerId, shareUnits: 48_500_000, held: true }),
    ]);
    expect(await read()).toMatchObject({ commission_cents: 1, carry: 0 });
    expect((await env.DB.prepare('SELECT amount_cents FROM held_seller_shares WHERE purchase_id = ?').bind(purchaseId).first()).amount_cents).toBe(49);
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE purchase_id = ?').bind(purchaseId).run();
  });

  it('only a cart line with an exact seller share takes part', () => {
    expect(takesSellerCarry({ sellerShareUnits: 48_500_000 }, { basketOrderId: 'b', lineNo: 1 })).toBe(true);
    expect(takesSellerCarry({ sellerShareUnits: 48_500_000 }, null)).toBe(false); // one product alone is a destination charge
    expect(takesSellerCarry({ sellerShareUnits: null }, { basketOrderId: 'b', lineNo: 1 })).toBe(false); // priced before the model
    expect(takesSellerCarry({}, { basketOrderId: 'b', lineNo: 1 })).toBe(false);
    expect(() => sellerCarryStatements(env.DB, { purchaseId: 'p', sellerId: 's', shareUnits: 0.5 })).toThrow(TypeError);
  });
});
