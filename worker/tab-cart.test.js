// #5784 (slice 3a): the tab's door in the cart. A cart too small for a card, of products a tab takes, does from its pay button what Buy does
// for one such product (worker/lib/tab-buy.js runs both): together its lines go on the shopper's tab, or together they collect it in one
// payment on the saved card. `POST /api/basket/checkout { payOnTab: true }`, and the cart quote's `tabOffer`. Behind TAB_PURCHASES_ENABLED
// (off). Stripe is faked at the fetch boundary and keeps books. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { addLineToTab } from './lib/tab-ledger.js';
import { cardTotalCents } from '../shared/bank-price.js';
import { cardChargeCents } from '../shared/payment-price.js';
import { TAB_CAP_BANK_CENTS } from './lib/tab-model.js';
import { putProductsOnTab } from './lib/tab-buy.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tct-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SALES_TAX_ENABLED', 'TAB_PURCHASES_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const bothOn = () => { for (const name of ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'TAB_PURCHASES_ENABLED']) env[name] = 'true'; };

// A host with a lándlet and, for each bank price given, its own seller (with payouts) and an avatar placed once.
async function world(tag, bankPrices) {
  const host = await signupBuilder(`tct-host-${tag}`);
  const landletId = `tct-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const out = { host, instanceIds: [], sellers: [], templateIds: [] };
  for (const [i, spec] of bankPrices.entries()) {
    const bank = typeof spec === 'number' ? spec : spec.bank;
    const category = typeof spec === 'number' ? 'avatar' : spec.category;
    const seller = await signupSeller(`tct-s${i}-${tag}`);
    const templateId = `tct-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: bank === 0 ? 0 : cardTotalCents(bank), sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    // A digital good that is not an avatar or an animation (nothing to ship, and not a product a tab takes).
    if (category !== 'avatar') await env.DB.prepare("UPDATE catalog_templates SET metadata_json = '{\"digitalGoodDisclaimer\":true}' WHERE template_id = ?").bind(templateId).run();
    const instanceId = `tct-i${i}-${tag}`;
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
      const intent = { id: `pi_tct_${intents.size + 1}_${crypto.randomUUID().slice(0, 6)}`, client_secret: 'cs_tct', amount: Number(body.get('amount')), status: 'requires_payment_method', metadata, offSession: !!body.get('customer') };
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
      const transfer = { id: `tr_tct_${transfers.length + 1}`, amount: Number(body.get('amount')), destination: body.get('destination'), metadata };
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


// With the model off a product is its price in the world: avatars at these prices, one seller each, on one lándlet.
async function plainWorld(tag, prices) {
  const host = await signupBuilder(`tct-phost-${tag}`);
  const landletId = `tct-plot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const instanceIds = [];
  for (const [i, priceCents] of prices.entries()) {
    const seller = await signupSeller(`tct-ps${i}-${tag}`);
    const templateId = `tct-pt${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({ templateId, name: `Plain ${i} ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?").bind(`acct_p${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `tct-pi${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instanceIds.push(instanceId);
  }
  return instanceIds;
}

const inCart = async (who, ids) => { for (const instanceId of ids) expect((await post('/basket', who, { instanceId })).response.status).toBe(201); };
const cartQuote = async (who) => (await api('/basket/quote', who.session())).body;
const cartOf = async (userId) => (await env.DB.prepare('SELECT instance_id FROM basket_lines WHERE user_id = ? ORDER BY instance_id').bind(userId).all()).results.map((r) => r.instance_id);
const payOnTab = (who, body = {}) => post('/basket/checkout', who, { payOnTab: true, ...body });
const ownedCount = async (builderId) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM owned_avatars WHERE builder_id = ? AND template_id LIKE ?').bind(builderId, 'tct-%').first()).n;

describe('a cart on the tab, under the price model (#5784)', () => {
  it('two small products together (9 and 6 cents by bank): the quote says so, pay puts both on the tab, each is the shopper\'s and leaves the cart, each seller is paid at once', async () => {
    bothOn();
    const { instanceIds, templateIds } = await world('add', [9, 6]);
    const buyer = await shopper('tct-buyer-add');
    await withStripe(async (stripe) => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 15, bankCents: 15, capCents: 18 });
      const paid = await payOnTab(buyer);
      expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
      expect(paid.body).toMatchObject({ requiresPayment: false, tab: { onTab: true, tabCents: 15, addedCents: 15 } });
      expect(paid.body.tab.remaining).toBeUndefined();
      const tab = await tabOf(buyer.userId);
      expect(tab).toMatchObject({ state: 'open', amount_cents: 15 });
      expect(await tabLines(tab.tab_id)).toEqual(expect.arrayContaining([{ amount_cents: 9, tax_cents: 0 }, { amount_cents: 6, tax_cents: 0 }]));
      expect(await cartOf(buyer.userId)).toEqual([]);
      expect(await ownedCount(buyer.builderId)).toBe(2);
      // Each sale is an order from this moment, on the tab and with no payment; 97% of 9 is 8.73 (8 sent), of 6 is 5.82 (5 sent).
      const rows = await ordersOf(buyer.builderId);
      expect(rows.map((r) => [r.template_id, r.total_cents, r.card_charge_cents, r.payment_intent_id]).sort()).toEqual([[templateIds[0], 9, 0, null], [templateIds[1], 6, 0, null]].sort());
      expect(stripe.transfers.map((t) => t.amount).sort()).toEqual([5, 8]);
      expect(stripe.payments()).toEqual([]);
    });
  });

  it('a cart that takes the tab past its cap collects it: one payment on the saved card for the tab and every line, the cart\'s lines carrying what the card adds', async () => {
    bothOn();
    const { instanceIds: [first, second, third], templateIds } = await world('collect', [10, 5, 4]);
    const buyer = await shopper('tct-buyer-collect');
    await withStripe(async (stripe) => {
      await inCart(buyer, [first]);
      expect((await payOnTab(buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 10 });
      await inCart(buyer, [second, third]);
      // 10 on the tab and 9 in the cart: 19 cents of bank prices, whose card total is 50.
      expect((await cartQuote(buyer)).tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 10, chargeCents: 50, bankCents: 9, capCents: 18 });
      const paid = await payOnTab(buyer);
      expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
      expect(paid.body).toMatchObject({ requiresPayment: false, tab: { onTab: false, charged: true, chargedCents: 50 } });
      expect(stripe.payments().map((p) => [p.amount, p.status, p.offSession])).toEqual([[50, 'succeeded', true]]);
      const rows = await ordersOf(buyer.builderId);
      expect(rows.map((r) => [r.template_id, r.total_cents])).toEqual([[templateIds[0], 10], [templateIds[1], 5], [templateIds[2], 4]]);
      // The tab's line carries none of what the card adds; the cart's two lines carry all 31 cents of it between them.
      expect(rows[0].card_charge_cents).toBe(0);
      expect(rows[1].card_charge_cents + rows[2].card_charge_cents).toBe(31);
      expect(new Set(rows.map((r) => r.payment_intent_id))).toEqual(new Set([stripe.payments()[0].id]));
      expect((await tabOf(buyer.userId)).state).toBe('settled');
      expect(await cartOf(buyer.userId)).toEqual([]);
      expect(await ownedCount(buyer.builderId)).toBe(3);
      // 50 charged, 31 to the card companies, and of the 19 left the sellers were sent 9 (at the sale), 4 and 3.
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9, 4, 3]);
      expect(stripe.book).toMatchObject({ chargedCents: 50, feeCents: 31, transferredCents: 16 });
    });
  });

  it('a cart a card can take by itself (10 and 10: 51 cents by card) is not a tab cart: no offer, the tab way is refused with nothing written, and the sheet takes it', async () => {
    bothOn();
    const { instanceIds } = await world('big', [10, 10]);
    const buyer = await shopper('tct-buyer-big');
    await withStripe(async (stripe) => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toBeUndefined();
      const refused = await payOnTab(buyer);
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('tab_not_available');
      expect(await tabOf(buyer.userId)).toBeNull();
      expect(await ownedCount(buyer.builderId)).toBe(0);
      expect((await cartOf(buyer.userId)).length).toBe(2);
      const started = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(started.body.totalCents).toBe(cardTotalCents(20));
      expect(stripe.payments().map((p) => p.offSession)).toEqual([false]);
    });
  });

  it('a cart with a product a tab does not take (not an avatar or an animation) is not a tab cart, and too small for a card it is refused as it always was', async () => {
    bothOn();
    const { instanceIds } = await world('kind', [5, { bank: 5, category: 'decor' }]);
    const buyer = await shopper('tct-buyer-kind');
    await withStripe(async (stripe) => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toBeUndefined();
      const refused = await payOnTab(buyer);
      expect([refused.response.status, refused.body.code]).toEqual([400, 'tab_not_available']);
      expect(await tabOf(buyer.userId)).toBeNull();
      const sheet = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect([sheet.response.status, sheet.body.code]).toEqual([400, 'below_card_minimum']);
      expect(stripe.payments()).toEqual([]);
      expect((await cartOf(buyer.userId)).length).toBe(2);
    });
  });

  it('no card saved yet: the offer says so, and paying is refused with nothing written until one is', async () => {
    bothOn();
    const { instanceIds } = await world('nocard', [7]);
    const buyer = await signupBuilder('tct-buyer-nocard');
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(buyer.builderId).first();
    await withStripe(async () => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toMatchObject({ action: 'add', hasCard: false, bankCents: 7 });
      const refused = await payOnTab(buyer);
      expect([refused.response.status, refused.body.code]).toEqual([409, 'tab_needs_card']);
      expect(await tabOf(userId)).toBeNull();
      expect(await cartOf(userId)).toEqual(instanceIds);
      expect(await ownedCount(buyer.builderId)).toBe(0);
    });
  });

  it('a free product in the same cart is taken with it, once the priced lines are the shopper\'s', async () => {
    bothOn();
    const { instanceIds: [priced, free] } = await world('free', [8, 0]);
    const buyer = await shopper('tct-buyer-free');
    await withStripe(async (stripe) => {
      await inCart(buyer, [priced, free]);
      expect((await cartQuote(buyer)).tabOffer).toMatchObject({ action: 'add', bankCents: 8, newTabCents: 8 });
      const paid = await payOnTab(buyer);
      expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
      expect(paid.body.tab).toMatchObject({ onTab: true, tabCents: 8 });
      expect(paid.body.freePurchases.map((p) => p.instanceId)).toEqual([free]);
      expect(await cartOf(buyer.userId)).toEqual([]);
      expect(await ownedCount(buyer.builderId)).toBe(2);
      expect(stripe.payments()).toEqual([]);
    });
  });

  it('with Washington tax and no address on file: the ZIP is asked for before anything is written, and with it each line keeps its own tax', async () => {
    bothOn();
    env.SALES_TAX_ENABLED = 'true';
    const { instanceIds } = await world('tax', [10, 8]);
    const buyer = await shopper('tct-buyer-tax');
    await withStripe(async () => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toMatchObject({ action: 'add', bankCents: 18, taxUnknown: true });
      const asked = await payOnTab(buyer);
      expect([asked.response.status, asked.body.code]).toEqual([400, 'tax_zip_needed']);
      expect(await tabOf(buyer.userId)).toBeNull();
      expect((await cartOf(buyer.userId)).length).toBe(2);
      // 10.35% of 10 cents is 1 cent, and of 8 cents is 1 cent: the tab owes 20, and holds 18 cents of prices.
      const paid = await payOnTab(buyer, { taxZip: '98101' });
      expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
      expect(paid.body.tab).toMatchObject({ onTab: true, tabCents: 20, taxCents: 2, addedCents: 20 });
      expect((await tabLines((await tabOf(buyer.userId)).tab_id)).map((l) => [l.amount_cents, l.tax_cents]).sort()).toEqual([[10, 1], [8, 1]].sort());
    });
  });

  it('a tab whose card refused takes no cart that would not collect it: the offer is a refusal and paying says the tab is busy', async () => {
    bothOn();
    const { instanceIds: [first, second] } = await world('failed', [10, 3]);
    const buyer = await shopper('tct-buyer-failed');
    await withStripe(async () => {
      await inCart(buyer, [first]);
      expect((await payOnTab(buyer)).response.status).toBe(200);
      await env.DB.prepare("UPDATE purchase_tabs SET state = 'failed' WHERE user_id = ?").bind(buyer.userId).run();
      await inCart(buyer, [second]);
      expect((await cartQuote(buyer)).tabOffer).toEqual({ action: 'refuse', hasCard: true, reason: 'tab_failed' });
      const refused = await payOnTab(buyer);
      expect([refused.response.status, refused.body.code, refused.body.reason]).toEqual([409, 'tab_busy', 'tab_failed']);
      expect(await cartOf(buyer.userId)).toEqual([second]);
    });
  });

  it('another purchase reaches the tab between two lines: what went on is said and stays, the rest is still in the cart', async () => {
    bothOn();
    const { instanceIds: [a, b, c], host } = await world('race', [9, 9, 5]);
    const buyer = await shopper('tct-buyer-race');
    await withStripe(async () => {
      await inCart(buyer, [a, b]);
      const [user, buyerBuilder] = [
        await env.DB.prepare('SELECT * FROM users WHERE user_id = ?').bind(buyer.userId).first(),
        await env.DB.prepare('SELECT * FROM builders WHERE builder_id = ?').bind(buyer.builderId).first(),
      ];
      const entries = [];
      for (const instanceId of [a, b]) {
        const instance = await env.DB.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(instanceId).first();
        const template = await env.DB.prepare('SELECT * FROM catalog_templates WHERE template_id = ?').bind(instance.template_id).first();
        entries.push({ instance, template, landlet: { owner_builder_id: host.builderId } });
      }
      // The database as the function sees it: after its first write (the first line going on the tab), a purchase from somewhere else puts 5 more cents on it.
      let hooked = false;
      const other = await env.DB.prepare('SELECT * FROM placed_instances WHERE instance_id = ?').bind(c).first();
      const db = new Proxy(env.DB, {
        get(target, key) {
          if (key !== 'batch') { const value = target[key]; return typeof value === 'function' ? value.bind(target) : value; }
          return async (statements) => {
            const out = await target.batch(statements);
            if (!hooked) {
              hooked = true;
              const added = await addLineToTab(target, { userId: buyer.userId, purchaseId: 'tct-race-other', priceCents: 5, capPriceCents: TAB_CAP_BANK_CENTS, line: { instanceId: c, templateId: other.template_id } });
              expect(added.added).toBe(true);
            }
            return out;
          };
        },
      });
      const out = await putProductsOnTab(env, db, { user, buyerBuilder, entries, fromCart: true });
      expect(out.tab).toMatchObject({ onTab: true, tabCents: 14, addedCents: 9, remaining: 1 });
      expect(await cartOf(buyer.userId)).toEqual([b]);
      expect(await ownedCount(buyer.builderId)).toBe(1);
    });
  });
});

describe('with a switch off (#5784)', () => {
  it('tabs off: the cart quote says nothing of a tab and the tab way of paying is a 404', async () => {
    for (const name of ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED']) env[name] = 'true';
    const { instanceIds } = await world('off', [9]);
    const buyer = await shopper('tct-buyer-off');
    await withStripe(async () => {
      await inCart(buyer, instanceIds);
      expect((await cartQuote(buyer)).tabOffer).toBeUndefined();
      expect((await payOnTab(buyer)).response.status).toBe(404);
      expect(await tabOf(buyer.userId)).toBeNull();
      expect(await cartOf(buyer.userId)).toEqual(instanceIds);
    });
  });

  it('the model off: a cart goes on the tab at its prices in the world (20 and 20 cents), and one that brings it to 50 collects it', async () => {
    env.TAB_PURCHASES_ENABLED = 'true';
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const made = await plainWorld('plain', [20, 20, 15]);
    const buyer = await shopper('tct-buyer-plain');
    await withStripe(async (stripe) => {
      await inCart(buyer, made.slice(0, 2));
      expect((await cartQuote(buyer)).tabOffer).toEqual({ action: 'add', hasCard: true, tabCents: 0, newTabCents: 40 });
      expect((await payOnTab(buyer)).body.tab).toMatchObject({ onTab: true, tabCents: 40 });
      expect(stripe.payments()).toEqual([]);
      await inCart(buyer, made.slice(2));
      expect((await cartQuote(buyer)).tabOffer).toEqual({ action: 'charge', hasCard: true, tabCents: 40, chargeCents: 55 });
      expect((await payOnTab(buyer)).body.tab).toMatchObject({ onTab: false, charged: true });
      expect(stripe.payments().map((p) => [p.amount, p.status])).toEqual([[55, 'succeeded']]);
      expect(await cartOf(buyer.userId)).toEqual([]);
      expect((await tabOf(buyer.userId)).state).toBe('settled');
    });
  });
});
