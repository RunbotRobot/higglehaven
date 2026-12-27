// #5814 (leaf 8 of #5795, slices b and d): the tab priced by the price model, through the real routes. The seller is paid at the sale
// (the sale is written as an order then, worker/lib/tab-front.js) and the shopper's money is collected later. A tab holds bank prices, at most 18 cents of them; the purchase that
// takes it past that collects the lot in one card payment of the card total of every bank price in it, with all of what the card adds on
// the purchase that collects. Behind TAB_PURCHASES_ENABLED and BANK_PRICE_MODEL_ENABLED (both off). Stripe is faked at the fetch boundary
// and keeps books. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { addLineToTab } from './lib/tab-ledger.js';
import { cardTotalCents } from '../shared/bank-price.js';
import { cardChargeCents } from '../shared/payment-price.js';
import { TAB_CAP_BANK_CENTS } from './lib/tab-model.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tum-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SALES_TAX_ENABLED', 'TAB_PURCHASES_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const bothOn = () => { for (const name of ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'TAB_PURCHASES_ENABLED']) env[name] = 'true'; };

// A host with a lándlet and, for each bank price given, its own seller (with payouts) and an avatar placed once.
async function world(tag, bankPrices) {
  const host = await signupBuilder(`tum-host-${tag}`);
  const landletId = `tum-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const out = { host, instanceIds: [], sellers: [], templateIds: [] };
  for (const [i, bank] of bankPrices.entries()) {
    const seller = await signupSeller(`tum-s${i}-${tag}`);
    const templateId = `tum-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: cardTotalCents(bank), sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    // The migration's trigger gives every product its bank price beside the price in the world.
    expect((await env.DB.prepare('SELECT bank_price_cents AS bank FROM catalog_templates WHERE template_id = ?').bind(templateId).first()).bank).toBe(bank);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `tum-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    out.instanceIds.push(instanceId);
    out.sellers.push(seller);
    out.templateIds.push(templateId);
  }
  return out;
}

// A shopper with a card saved and agreed for a tab.
async function shopper(label) {
  const account = await signupBuilder(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(account.builderId).first();
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(userId, `cus_${crypto.randomUUID()}`, 'pm_x', 'visa', '4242', now, now).run();
  return { ...account, userId };
}

// Stripe, faked and keeping books. A tab's off-session payment succeeds when it is confirmed; a sheet's payment when the test says so.
function fakeStripe() {
  const calls = [];
  const intents = new Map();
  const transfers = [];
  const book = { chargedCents: 0, feeCents: 0, transferredCents: 0 };
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (object, status = 200) => new Response(JSON.stringify(object), { status, headers: { 'content-type': 'application/json' } });
  const succeed = (intent) => {
    if (intent.status === 'succeeded') return intent;
    intent.status = 'succeeded';
    intent.latest_charge = `ch_${intent.id}`;
    intent.feeCents = cardChargeCents(intent.amount);
    book.chargedCents += intent.amount;
    book.feeCents += intent.feeCents;
    return intent;
  };
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('webgis.dor.wa.gov')) return new Response('LocationCode=1726 Rate=0.1035 ResultCode=2', { status: 200 });
    if (url.includes('api.resend.com')) return new Response('{}', { status: 200 });
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body });
    const metadata = Object.fromEntries([...body.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
    if (method === 'POST' && path === 'payment_intents') {
      const intent = { id: `pi_tum_${intents.size + 1}_${crypto.randomUUID().slice(0, 6)}`, client_secret: 'cs_tum', amount: Number(body.get('amount')), status: 'requires_payment_method', metadata, offSession: !!body.get('customer') };
      intents.set(intent.id, intent);
      return answer(intent);
    }
    const one = path.match(/^payment_intents\/([^/?]+)(?:\/(confirm|cancel))?/);
    if (one) {
      const intent = intents.get(one[1]);
      if (!intent) return answer({ error: { message: 'No such payment' } }, 404);
      if (one[2] === 'confirm') succeed(intent);
      if (one[2] === 'cancel') intent.status = 'canceled';
      return answer(intent);
    }
    if (method === 'GET' && path.startsWith('charges/')) {
      const intent = [...intents.values()].find((i) => `ch_${i.id}` === path.split('/')[1].split('?')[0]);
      return answer({ id: 'ch', balance_transaction: intent ? { id: 'txn', fee: intent.feeCents } : null });
    }
    if (method === 'POST' && path === 'transfers') {
      const transfer = { id: `tr_tum_${transfers.length + 1}`, amount: Number(body.get('amount')), destination: body.get('destination'), metadata };
      transfers.push(transfer);
      book.transferredCents += transfer.amount;
      return answer(transfer);
    }
    if (method === 'GET' && path.startsWith('transfers')) return answer({ data: [] });
    return answer({ id: `obj_${calls.length}` });
  };
  return {
    calls, intents, transfers, book, succeed,
    payments: () => [...intents.values()],
    platformCents: () => book.chargedCents - book.feeCents - book.transferredCents,
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; },
  };
}
async function withStripe(fn) {
  const stripe = fakeStripe();
  try { return await fn(stripe); } finally { stripe.restore(); }
}
const post = (path, who, body = {}) => api(path, who.session({ method: 'POST', body: JSON.stringify(body) }));
const quoteOf = async (instanceId, who) => (await api(`/instances/${instanceId}/purchase-quote`, who.session())).body;
const onTab = (instanceId, who, body = {}) => post(`/instances/${instanceId}/purchase`, who, { payOnTab: true, ...body });
const tabOf = (userId) => env.DB.prepare("SELECT * FROM purchase_tabs WHERE user_id = ? ORDER BY rowid DESC LIMIT 1").bind(userId).first();
const tabLines = async (tabId) => (await env.DB.prepare('SELECT amount_cents, tax_cents FROM purchase_tab_lines WHERE tab_id = ? ORDER BY created_at, purchase_id').bind(tabId).all()).results;
const ordersOf = async (builderId) => (await env.DB.prepare('SELECT template_id, total_cents, commission_cents, card_charge_cents, tax_cents, payment_method, seller_share_units, payment_intent_id FROM purchases WHERE buyer_builder_id = ? ORDER BY basket_line_no, created_at').bind(builderId).all()).results;
const frontedOf = async (sellerId) => (await env.DB.prepare('SELECT tab_fronted_units AS units FROM sellers WHERE seller_id = ?').bind(sellerId).first()).units;
const carryOf = async (sellerId) => (await env.DB.prepare('SELECT earnings_fraction_units AS units FROM sellers WHERE seller_id = ?').bind(sellerId).first()).units;

describe('buying on a tab under the price model (#5814)', () => {
  it('a 10-cent product (41 cents in the world) goes on the tab at its bank price: nothing is charged, it is the shopper\'s, and its seller is paid at once', async () => {
    bothOn();
    const { instanceIds: [instanceId], templateIds: [templateId] } = await world('add', [10]);
    const buyer = await shopper('tum-buyer-add');
    await withStripe(async (stripe) => {
      expect((await quoteOf(instanceId, buyer)).tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 10, bankCents: 10, capCents: 18 });
      const bought = await onTab(instanceId, buyer);
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      expect(bought.body.tab).toMatchObject({ onTab: true, tabCents: 10 });
      const tab = await tabOf(buyer.userId);
      expect(tab).toMatchObject({ state: 'open', amount_cents: 10 });
      expect(await tabLines(tab.tab_id)).toEqual([{ amount_cents: 10, tax_cents: 0 }]);
      // The sale is an order from this moment, with its tab and no payment yet; its seller has been sent 9 cents from higglehaven's balance.
      expect(await ordersOf(buyer.builderId)).toEqual([
        { template_id: templateId, total_cents: 10, commission_cents: 1, card_charge_cents: 0, tax_cents: 0, payment_method: 'card', seller_share_units: 9_700_000, payment_intent_id: null },
      ]);
      expect((await env.DB.prepare('SELECT tab_id FROM purchases WHERE buyer_builder_id = ?').bind(buyer.builderId).first()).tab_id).toBe(tab.tab_id);
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9]);
      expect(stripe.payments()).toEqual([]);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(buyer.builderId, templateId).first()).n).toBe(1);
    });
  });

  it('then a 9-cent product collects it: one card payment of 50 cents, the 31 the card adds on the product that collects, each seller sent the cents their carry decides', async () => {
    bothOn();
    const { instanceIds: [first, second], sellers: [sellerA, sellerB], templateIds } = await world('collect', [10, 9]);
    const buyer = await shopper('tum-buyer-collect');
    await withStripe(async (stripe) => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      // The first seller was paid at the sale, and has 9.7 cents of their $5.00 of uncollected sales in use.
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9]);
      expect(await frontedOf(sellerA.sellerId)).toBe(9_700_000);
      expect((await quoteOf(second, buyer)).tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 10, chargeCents: 50, bankCents: 9, capCents: 18 });
      const bought = await onTab(second, buyer);
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      expect(bought.body.tab).toMatchObject({ onTab: false, charged: true });
      // One payment, off-session on the saved card, of the card total of 19 cents of bank prices.
      expect(stripe.payments().map((p) => [p.amount, p.status, p.offSession])).toEqual([[50, 'succeeded', true]]);
      const rows = await ordersOf(buyer.builderId);
      expect(rows.map((r) => [r.template_id, r.total_cents, r.card_charge_cents, r.tax_cents, r.payment_method])).toEqual([
        [templateIds[0], 10, 0, 0, 'card'],
        [templateIds[1], 9, 31, 0, 'card'],
      ]);
      // 97% of 10 cents is 9.7: 9 sent, 0.7 carried. 97% of 9 is 8.73: 8 sent, 0.73 carried.
      expect(rows.map((r) => [r.seller_share_units, r.total_cents - r.commission_cents])).toEqual([[9_700_000, 9], [8_730_000, 8]]);
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9, 8]);
      expect([await carryOf(sellerA.sellerId), await carryOf(sellerB.sellerId)]).toEqual([700_000, 730_000]);
      // The card companies took 31 of the 50; the 19 left is every share of both sales, and 17 of it has gone to the sellers so far.
      expect(stripe.book).toMatchObject({ chargedCents: 50, feeCents: 31, transferredCents: 17 });
      expect(stripe.platformCents()).toBe(2);
      const tab = await tabOf(buyer.userId);
      expect(tab.state).toBe('settled');
      expect(await tabLines(tab.tab_id)).toEqual([]);
      // The sale made on the tab stayed one order: it now carries the collecting payment, and the collecting order held only the new
      // product as a line, with the 10 cents the tab owed as the part of its total that pays for the order already written.
      const paymentId = stripe.payments()[0].id;
      expect(rows.map((r) => r.payment_intent_id)).toEqual([paymentId, paymentId]);
      expect(await env.DB.prepare('SELECT total_cents, tab_collected_cents, (SELECT COUNT(*) FROM basket_order_lines l WHERE l.basket_order_id = o.basket_order_id) AS lines FROM basket_orders o WHERE payment_intent_id = ?').bind(paymentId).first())
        .toEqual({ total_cents: 50, tab_collected_cents: 10, lines: 1 });
      expect(await frontedOf(sellerA.sellerId)).toBe(0); // collected: their room under the cap is back
      expect(await frontedOf(sellerB.sellerId)).toBe(0); // paid from the collected money, never fronted
    });
  });

  it('a tab holds at most 18 cents of bank prices: 9 and 9 go on, and one more cent collects all 19', async () => {
    bothOn();
    const { instanceIds: [a, b, c] } = await world('cap', [9, 9, 1]);
    const buyer = await shopper('tum-buyer-cap');
    await withStripe(async (stripe) => {
      expect((await onTab(a, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 9 });
      expect((await onTab(b, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 18 });
      expect(TAB_CAP_BANK_CENTS).toBe(18);
      expect((await quoteOf(c, buyer)).tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 18, chargeCents: 50, bankCents: 1, capCents: 18 });
      expect((await onTab(c, buyer)).body.tab).toMatchObject({ charged: true });
      expect(stripe.payments().map((p) => p.amount)).toEqual([50]);
      expect((await ordersOf(buyer.builderId)).map((r) => [r.total_cents, r.card_charge_cents])).toEqual([[9, 0], [9, 0], [1, 31]]);
    });
  });

  it('a product a card can take alone (19 cents by bank, 50 in the world) is never a tab\'s; bought by card with a tab owed, its payment carries the tab at one card total', async () => {
    bothOn();
    const { instanceIds: [small, alone], templateIds } = await world('carry', [18, 19]);
    const buyer = await shopper('tum-buyer-carry');
    await withStripe(async (stripe) => {
      expect((await onTab(small, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 18 });
      expect('tabOffer' in (await quoteOf(alone, buyer))).toBe(false);
      const refused = await onTab(alone, buyer);
      expect(refused.response.status).toBe(400);
      // Bought the ordinary way, by card: one product alone is a cart of one, and it carries the tab. 37 cents of bank prices.
      const total = cardTotalCents(37);
      expect(total).toBe(69); // not the product's own 50 cents and the tab's 18
      // The sheet is told so before any payment exists; by bank the product is paid alone and the tab stays.
      const ways = await post(`/instances/${alone}/pay-ways`, buyer, {});
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.card).toEqual({ totalCents: total, taxCents: 0, tabCents: 18 });
      expect(ways.body.bank.totalCents).toBe(19);
      const started = await post(`/instances/${alone}/purchase`, buyer, { paymentMethod: 'card' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body).toMatchObject({ totalCents: total, tabCents: 18 });
      await finalizeSucceededPaymentIntent(env, stripe.succeed(stripe.intents.get(started.body.paymentIntentId)));
      const rows = await ordersOf(buyer.builderId);
      expect(rows.map((r) => [r.template_id, r.total_cents, r.card_charge_cents]).sort()).toEqual([
        [templateIds[0], 18, 0],
        [templateIds[1], 19, total - 37],
      ].sort());
      expect(stripe.book.chargedCents).toBe(total);
      expect((await tabOf(buyer.userId)).state).toBe('settled');
    });
  });

  it('with Washington tax: the line keeps the tax it was sold with on its bank price, and the product that collects is taxed on its price and what the card adds', async () => {
    bothOn();
    env.SALES_TAX_ENABLED = 'true';
    const { instanceIds: [first, second] } = await world('tax', [10, 9]);
    const buyer = await shopper('tum-buyer-tax');
    await withStripe(async (stripe) => {
      // 10.35% of 10 cents is 1 cent: the tab owes 11.
      const bought = await onTab(first, buyer, { taxZip: '98101' });
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      expect(bought.body.tab).toMatchObject({ onTab: true, tabCents: 11, taxCents: 1 });
      const collected = await onTab(second, buyer, { taxZip: '98101' });
      expect(collected.response.status, JSON.stringify(collected.body)).toBe(201);
      // 50 cents for the bank prices, the tab's 1 cent of tax, and 10.35% of the 40 cents the second product costs by card: 4 cents.
      expect(stripe.payments().map((p) => p.amount)).toEqual([55]);
      expect((await ordersOf(buyer.builderId)).map((r) => [r.total_cents, r.card_charge_cents, r.tax_cents])).toEqual([[10, 0, 1], [9, 31, 4]]);
    });
  });

  it('a cart paid by card carries the tab: one card total for the cart and the tab together, the addition on the cart\'s own lines; by bank the tab stays', async () => {
    bothOn();
    const { instanceIds: [small, big, other] } = await world('cart', [18, 1200, 800]);
    const buyer = await shopper('tum-buyer-cart');
    await withStripe(async (stripe) => {
      expect((await onTab(small, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 18 });
      for (const instanceId of [big, other]) expect((await post('/basket', buyer, { instanceId })).response.status).toBe(201);
      const ways = await post('/basket/pay-ways', buyer, {});
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      // $20.00 of the cart's bank prices and the tab's 18 cents: $20.89, a cent more than the cart's own card total ($20.70) and the tab.
      const total = cardTotalCents(2000 + 18);
      expect(total).toBe(cardTotalCents(2000) + 18 + 1);
      expect(ways.body.card).toMatchObject({ totalCents: total, tabCents: 18 });
      expect(ways.body.bank.totalCents).toBe(2000); // the tab is not in a bank payment
      const started = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body).toMatchObject({ totalCents: total, tabCents: 18 });
      await finalizeSucceededPaymentIntent(env, stripe.succeed(stripe.intents.get(started.body.paymentIntentId)));
      const rows = await ordersOf(buyer.builderId);
      expect(rows.reduce((sum, r) => sum + r.total_cents + r.card_charge_cents, 0)).toBe(total);
      expect(rows.filter((r) => r.total_cents === 18).map((r) => r.card_charge_cents)).toEqual([0]);
      expect(rows.filter((r) => r.total_cents !== 18).reduce((sum, r) => sum + r.card_charge_cents, 0)).toBe(total - 2018);
      expect((await tabOf(buyer.userId)).state).toBe('settled');
    });
  });
});

describe('refunding a tab sale before the tab is collected (#5814)', () => {
  it('the buyer paid nothing so nothing goes back: the order comes off their tab, the seller\'s 9 cents is pulled back, the builder\'s credit and the carry return', async () => {
    bothOn();
    const { host, instanceIds: [first, second], sellers: [sellerA], templateIds } = await world('undo', [10, 5]);
    const buyer = await shopper('tum-buyer-undo');
    await withStripe(async (stripe) => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      expect((await onTab(second, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 15 });
      const order = await env.DB.prepare('SELECT * FROM purchases WHERE buyer_builder_id = ? AND template_id = ?').bind(buyer.builderId, templateIds[0]).first();
      expect(order).toMatchObject({ total_cents: 10, payment_intent_id: null, stripe_transfer_id: 'tr_tum_1' });
      expect(await carryOf(sellerA.sellerId)).toBe(700_000);
      expect(await frontedOf(sellerA.sellerId)).toBe(9_700_000);

      const done = await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      // No refund is sent (there is no payment to refund); the Transfer made at the sale is reversed for the 9 cents it carried.
      expect(stripe.calls.filter((c) => c.method === 'POST' && c.path === 'refunds')).toEqual([]);
      expect(stripe.calls.filter((c) => c.path === 'transfers/tr_tum_1/reversals').map((c) => c.body.get('amount'))).toEqual(['9']);
      // The tab owes only the other product now, and the refunded one is no longer the shopper's.
      const tab = await tabOf(buyer.userId);
      expect(tab).toMatchObject({ state: 'open', amount_cents: 5 });
      expect(await tabLines(tab.tab_id)).toEqual([{ amount_cents: 5, tax_cents: 0 }]);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(buyer.builderId, templateIds[0]).first()).n).toBe(0);
      expect(await carryOf(sellerA.sellerId)).toBe(0);
      expect(await frontedOf(sellerA.sellerId)).toBe(0);
      expect(await env.DB.prepare('SELECT higgles_balance_cents AS cents, higgles_fraction_units AS units FROM builders WHERE builder_id = ?').bind(host.builderId).first()).toEqual({ cents: 0, units: 50_000 }); // only the other sale's 1%
      const notices = (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%refunded%'").bind(buyer.builderId).all()).results.map((r) => r.message);
      expect(notices).toEqual(['"Thing 0 undo" was refunded before your tab was collected. You were not charged for it, and the $0.10 it had put on your tab is no longer owed.']);
      // Pressed again: nothing more moves.
      expect((await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }))).response.status).not.toBe(200);
      expect(stripe.calls.filter((c) => /\/reversals$/.test(c.path))).toHaveLength(1);
    });
  });

  it('the only product on the tab: the tab is closed owing nothing, and the account can open one again', async () => {
    bothOn();
    const { instanceIds: [first, second], sellers: [sellerA], templateIds } = await world('undo-one', [10, 4]);
    const buyer = await shopper('tum-buyer-undo-one');
    await withStripe(async () => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      const order = await env.DB.prepare('SELECT purchase_id FROM purchases WHERE buyer_builder_id = ? AND template_id = ?').bind(buyer.builderId, templateIds[0]).first();
      expect((await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }))).response.status).toBe(200);
      expect(await tabOf(buyer.userId)).toMatchObject({ state: 'written_off', amount_cents: 0 });
      expect((await onTab(second, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 4 });
    });
  });

  it('while the tab is being collected the refund waits: it is refused, nothing moves, and it can be pressed again', async () => {
    bothOn();
    const { instanceIds: [first], sellers: [sellerA], templateIds } = await world('undo-busy', [10]);
    const buyer = await shopper('tum-buyer-undo-busy');
    await withStripe(async (stripe) => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      const order = await env.DB.prepare('SELECT purchase_id FROM purchases WHERE buyer_builder_id = ? AND template_id = ?').bind(buyer.builderId, templateIds[0]).first();
      await env.DB.prepare("UPDATE purchase_tabs SET state = 'charging' WHERE user_id = ?").bind(buyer.userId).run();
      const refused = await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }));
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe('This order is being paid for right now. Try again in a moment.');
      expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(order.purchase_id).first()).refunded_at).toBeNull();
      expect(stripe.calls.filter((c) => /\/reversals$/.test(c.path))).toEqual([]);
      await env.DB.prepare("UPDATE purchase_tabs SET state = 'open' WHERE user_id = ?").bind(buyer.userId).run();
      expect((await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }))).response.status).toBe(200);
    });
  });

  it('after the tab is collected the same order is refunded like any cart line: 99% of its price back from the collecting payment, its own Transfer reversed', async () => {
    bothOn();
    const { instanceIds: [first, second], sellers: [sellerA], templateIds } = await world('undo-late', [10, 9]);
    const buyer = await shopper('tum-buyer-undo-late');
    await withStripe(async (stripe) => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      expect((await onTab(second, buyer)).body.tab).toMatchObject({ charged: true });
      const order = await env.DB.prepare('SELECT purchase_id, payment_intent_id FROM purchases WHERE buyer_builder_id = ? AND template_id = ?').bind(buyer.builderId, templateIds[0]).first();
      expect(order.payment_intent_id).toBe(stripe.payments()[0].id);
      const done = await api(`/purchases/${order.purchase_id}/refund`, sellerA.session({ method: 'POST' }));
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      const refunds = stripe.calls.filter((c) => c.method === 'POST' && c.path === 'refunds');
      expect(refunds.map((c) => [c.body.get('payment_intent'), c.body.get('amount'), c.body.get('metadata[purchaseId]')])).toEqual([[order.payment_intent_id, '10', order.purchase_id]]); // 99% of 10 cents is 9.9, sent as 10
      expect(stripe.calls.filter((c) => c.path === 'transfers/tr_tum_1/reversals').map((c) => c.body.get('amount'))).toEqual(['9']);
    });
  });
});

describe('what reads an order sold on a tab and not yet collected (#5814)', () => {
  it('the buyer\'s list says it is on their tab, not a test; the seller\'s row says a refund sends nothing; it offers a thread; the seller can be paid out for it', async () => {
    bothOn();
    const { instanceIds: [first, second], sellers: [sellerA], templateIds } = await world('read', [10, 9]);
    const buyer = await shopper('tum-buyer-read');
    await withStripe(async () => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      const mine = (await api('/purchases/mine', buyer.session())).body.purchases.find((p) => p.productName === 'Thing 0 read');
      expect(mine).toMatchObject({ onTab: true, testPurchase: false, totalCents: 10 });
      const sold = (await api('/purchases?mine=seller', sellerA.session())).body.purchases.find((p) => p.productName === 'Thing 0 read');
      expect(sold).toMatchObject({ onTab: true, refundCents: null, totalCents: 10 });
      // Its Transfer exists, so the seller's share of it is payable like any digital good's.
      const { unpaidSellerPurchases } = await import('./lib/seller-payouts-tax.js');
      expect((await unpaidSellerPurchases(env.DB, sellerA.sellerId)).map((p) => p.purchase_id)).toEqual([sold.purchaseId]);
      // The buyer and the seller can write to each other about it.
      const thread = await post('/order-threads', buyer, { purchaseId: sold.purchaseId });
      expect([200, 201], JSON.stringify(thread.body)).toContain(thread.response.status);
      // Collected: it is an ordinary paid order to both.
      expect((await onTab(second, buyer)).body.tab).toMatchObject({ charged: true });
      const after = (await api('/purchases/mine', buyer.session())).body.purchases.find((p) => p.productName === 'Thing 0 read');
      expect(after.testPurchase).toBe(false);
      expect('onTab' in after).toBe(false);
      const soldAfter = (await api('/purchases?mine=seller', sellerA.session())).body.purchases.find((p) => p.productName === 'Thing 0 read');
      expect('onTab' in soldAfter).toBe(false);
      expect(soldAfter.refundCents).toBe(10);
      expect((await env.DB.prepare('SELECT tab_collected_at FROM purchases WHERE purchase_id = ?').bind(sold.purchaseId).first()).tab_collected_at).toBeTruthy();
      expect(templateIds).toHaveLength(2);
    });
  });

  it('the sales tax report counts its tax when the tab is collected, in that quarter, and not before', async () => {
    bothOn();
    env.SALES_TAX_ENABLED = 'true';
    const { instanceIds: [first, second] } = await world('taxrep', [10, 9]);
    const buyer = await shopper('tum-buyer-taxrep');
    const report = async () => {
      const out = await api('/auth/admin-sales-tax-report', adminSession());
      expect(out.response.status, JSON.stringify(out.body)).toBe(200);
      return out.body;
    };
    const taxOf = (body) => body.rows.reduce((sum, r) => sum + r.taxCollectedCents, 0);
    await withStripe(async () => {
      const before = taxOf(await report());
      expect((await onTab(first, buyer, { taxZip: '98101' })).body.tab).toMatchObject({ onTab: true, taxCents: 1 });
      expect(taxOf(await report())).toBe(before); // sold with 1 cent of tax, which nobody has paid yet
      expect((await onTab(second, buyer, { taxZip: '98101' })).body.tab).toMatchObject({ charged: true });
      expect(taxOf(await report())).toBe(before + 1 + 4); // the tab's 1 cent and the collecting product's 4
    });
  });

  it('a count and total shown before a bulk refund do not include money that will not be sent', async () => {
    bothOn();
    const { refundDetailsForBatch } = await import('./lib/refund-amounts.js');
    const { instanceIds: [first] } = await world('bulk', [10]);
    const buyer = await shopper('tum-buyer-bulk');
    await withStripe(async () => {
      expect((await onTab(first, buyer)).response.status).toBe(201);
      const order = await env.DB.prepare('SELECT * FROM purchases WHERE buyer_builder_id = ?').bind(buyer.builderId).first();
      expect((await refundDetailsForBatch(env.DB, [order])).get(order.purchase_id)).toEqual({ grossCents: 10, refundCents: 0, taxCents: 0 });
    });
  });
});

describe('a tab opened before the model, collected under it (#5814)', () => {
  it('what it holds is what the shopper owes: it takes no more lines, and the next small purchase collects it at the card total of both', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { instanceIds: [first, second] } = await world('before', [10, 9]);
    const buyer = await shopper('tum-buyer-before');
    await withStripe(async (stripe) => {
      // With the model off the first product goes on the tab at its price in the world, 41 cents.
      expect((await onTab(first, buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 41 });
      env.PAYMENT_CHOICE_ENABLED = 'true';
      env.BANK_PRICE_MODEL_ENABLED = 'true';
      // 41 cents owed and a 9-cent product: 50 cents of amounts owed, one card payment of their card total (82, not 41 + 40).
      const total = cardTotalCents(50);
      expect(total).toBe(82);
      expect((await quoteOf(second, buyer)).tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 41, chargeCents: total, bankCents: 9, capCents: 18 });
      expect((await onTab(second, buyer)).body.tab).toMatchObject({ charged: true });
      expect(stripe.payments().map((p) => p.amount)).toEqual([total]);
      expect((await ordersOf(buyer.builderId)).map((r) => [r.total_cents, r.card_charge_cents])).toEqual([[41, 0], [9, 32]]);
    });
  });
});

describe('the ledger\'s cap on a tab\'s prices (#5814)', () => {
  const line = (n) => ({ instanceId: `tum-cap-i${n}`, templateId: `tum-cap-t${n}` });
  it('holds 18 cents of prices whatever their tax, refuses the line that would pass it, and two at once cannot both get in', async () => {
    const userId = (await shopper('tum-buyer-ledger')).userId;
    const add = (n, priceCents, tax = null) => addLineToTab(env.DB, { userId, purchaseId: `tum-cap-${n}`, priceCents, tax, line: line(n), capPriceCents: 18 });
    expect(await add(1, 10, { taxCents: 1, rateBps: 1035, locationCode: 1726 })).toMatchObject({ added: true, tabCents: 11 });
    expect(await add(2, 9)).toEqual({ added: false, reason: 'tab_full_or_busy' }); // 19 cents of prices
    // Two Buys of 4 cents at the same moment: together they would make 18, so both fit; a third of 1 cent then does not.
    const both = await Promise.all([add(3, 4), add(4, 4)]);
    expect(both.map((r) => r.added)).toEqual([true, true]);
    expect(await add(5, 1)).toEqual({ added: false, reason: 'tab_full_or_busy' });
    expect((await tabOf(userId)).amount_cents).toBe(19); // 18 of prices and the 1 cent of tax
    expect(await add(6, 19)).toEqual({ added: false, reason: 'not_tabbable' });
  });

  it('two lines that cannot both fit, added at once: exactly one gets in', async () => {
    const userId = (await shopper('tum-buyer-race')).userId;
    const add = (n, priceCents) => addLineToTab(env.DB, { userId, purchaseId: `tum-race-${n}`, priceCents, line: line(`r${n}`), capPriceCents: 18 });
    expect((await add(0, 10)).added).toBe(true);
    const both = await Promise.all([add(1, 6), add(2, 6)]);
    expect(both.filter((r) => r.added)).toHaveLength(1);
    expect((await tabOf(userId)).amount_cents).toBe(16);
  });
});

describe('a cart payment holds a tab only as it read it (#5814)', () => {
  it('a product that went on the tab after the order read it is not lost: the hold fails, and with the amount unchanged it succeeds', async () => {
    const { holdTabForOrder } = await import('./lib/tab-settle.js');
    const userId = (await shopper('tum-buyer-hold')).userId;
    const add = (n, priceCents) => addLineToTab(env.DB, { userId, purchaseId: `tum-hold-${n}`, priceCents, line: { instanceId: `tum-hold-i${n}`, templateId: `tum-hold-t${n}` } });
    const { tabId } = await add(1, 10);
    // An order was made carrying the 10 cents; before it holds the tab, a 5-cent product goes on it.
    expect((await add(2, 5)).added).toBe(true);
    expect(await holdTabForOrder(env, { tabId, basketOrderId: 'bko_tum_hold_a', owedCents: 10 })).toBe(false);
    expect(await tabOf(userId)).toMatchObject({ state: 'open', amount_cents: 15, basket_order_id: null });
    expect(await holdTabForOrder(env, { tabId, basketOrderId: 'bko_tum_hold_b', owedCents: 15 })).toBe(true);
    expect(await tabOf(userId)).toMatchObject({ state: 'charging', charge_mode: 'interactive', basket_order_id: 'bko_tum_hold_b' });
  });
});

describe('what the page is told so it can say a tab in the words of the price model (#5813)', () => {
  it('a product that goes on the tab: the answer says what went on (its bank price, not the 41 cents it shows in the world), and My purchases carries the cap', async () => {
    bothOn();
    const { instanceIds: [instanceId] } = await world('words-add', [10]);
    const buyer = await shopper('tum-buyer-words-add');
    await withStripe(async () => {
      const bought = await onTab(instanceId, buyer);
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      expect(bought.body.tab).toMatchObject({ onTab: true, tabCents: 10, addedCents: 10 });
      expect(bought.body.tab.taxCents).toBeUndefined();
      const mine = await api('/purchases/mine', buyer.session());
      expect(mine.body.tab).toMatchObject({ state: 'open', owedCents: 10, minimumCents: 50, capCents: 18 });
      expect(mine.body.tab.lines.map((line) => line.priceCents)).toEqual([10]);
    });
  });

  it('the product that collects the tab: the answer says what the card was charged for it and the tab together', async () => {
    bothOn();
    const { instanceIds: [first, second] } = await world('words-charge', [10, 12]);
    const buyer = await shopper('tum-buyer-words-charge');
    await withStripe(async (stripe) => {
      expect((await onTab(first, buyer)).body.tab).toMatchObject({ onTab: true, addedCents: 10 });
      const bought = await onTab(second, buyer);
      expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
      // 22 cents of bank prices, one card payment of their card total: 54, not the 41 and 43 the two show in the world.
      expect(cardTotalCents(22)).toBe(54);
      expect(bought.body.tab).toEqual({ onTab: false, charged: true, productName: bought.body.tab.productName, chargedCents: 54 });
      expect(stripe.payments().map((p) => p.amount)).toEqual([54]);
      expect((await api('/purchases/mine', buyer.session())).body.tab).toBeUndefined(); // nothing is owed any more
    });
  });

  it('with Washington tax the figures name it: what went on the tab includes the line\'s tax, and the collecting product\'s tax is the one its order carries', async () => {
    bothOn();
    env.SALES_TAX_ENABLED = 'true';
    const { instanceIds: [first, second] } = await world('words-tax', [10, 12]);
    const buyer = await shopper('tum-buyer-words-tax');
    try {
      await withStripe(async (stripe) => {
        const added = await onTab(first, buyer, { taxZip: '98101' });
        expect(added.response.status, JSON.stringify(added.body)).toBe(201);
        const line = (await tabLines((await tabOf(buyer.userId)).tab_id))[0];
        expect(added.body.tab).toMatchObject({ onTab: true, addedCents: 10 + line.tax_cents, ...(line.tax_cents > 0 ? { taxCents: line.tax_cents } : {}) });
        const bought = await onTab(second, buyer, { taxZip: '98101' });
        expect(bought.response.status, JSON.stringify(bought.body)).toBe(201);
        const charged = stripe.payments().map((p) => p.amount);
        expect(charged).toHaveLength(1);
        expect(bought.body.tab.chargedCents).toBe(charged[0]);
        const own = await env.DB.prepare('SELECT tax_cents FROM purchases WHERE buyer_builder_id = ? AND instance_id = ?').bind(buyer.builderId, second).first();
        if (own.tax_cents > 0) expect(bought.body.tab.taxCents).toBe(own.tax_cents);
      });
    } finally {
      delete env.SALES_TAX_ENABLED;
    }
  });
});

describe('with the model off the tab is what it is today (#5814)', () => {
  it('a 30-cent product goes on the tab at its price in the world, and the ledger keeps its one cap', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const { instanceIds: [instanceId] } = await world('off', [10]); // 41 cents in the world
    const buyer = await shopper('tum-buyer-off');
    await withStripe(async () => {
      expect((await quoteOf(instanceId, buyer)).tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 41 });
      // #5813: and none of the figures the model's words are made from.
      const plain = await onTab(instanceId, buyer);
      expect(plain.body.tab).toMatchObject({ onTab: true, tabCents: 41 });
      expect(plain.body.tab.addedCents).toBeUndefined();
      expect((await api('/purchases/mine', buyer.session())).body.tab.capCents).toBeUndefined();
    });
  });
});
