// #5814 (leaf 8 of #5795, slice c): a tab sale whose seller is paid at the sale, as its own step (frontTabSale), called directly on a line
// put on the tab the way Buy puts it there. Stripe is faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { cardTotalCents } from '../shared/bank-price.js';
import { addLineToTab } from './lib/tab-ledger.js';
import { TAB_CAP_BANK_CENTS } from './lib/tab-model.js';
import { frontTabSale, payFrontedSeller, reserveSellerFronting, releaseSellerFronting, frontTransferKey, TAB_FRONT_CAP_UNITS } from './lib/tab-front.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('tfr-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'TAB_PURCHASES_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const bothOn = () => { for (const name of SWITCHES) env[name] = 'true'; };

// A host with a lándlet and one seller (with payouts) whose avatars, one for each bank price given, are placed on it.
async function world(tag, bankPrices) {
  const host = await signupBuilder(`tfr-host-${tag}`);
  const landletId = `tfr-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const seller = await signupSeller(`tfr-seller-${tag}`);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_${tag}`, new Date().toISOString(), seller.sellerId).run();
  const instanceIds = [];
  for (const [i, bank] of bankPrices.entries()) {
    const templateId = `tfr-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: cardTotalCents(bank), sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    const instanceId = `tfr-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    instanceIds.push(instanceId);
  }
  return { host, seller, instanceIds };
}

async function shopper(label) {
  const account = await signupBuilder(label);
  const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(account.builderId).first();
  const now = new Date().toISOString();
  await env.DB.prepare('INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(userId, `cus_${crypto.randomUUID()}`, 'pm_x', 'visa', '4242', now, now).run();
  return { ...account, userId };
}

// Stripe: Transfers only. `refuse` makes it answer as it does when the balance is short.
function fakeStripe() {
  const calls = [];
  const transfers = [];
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (object, status = 200) => new Response(JSON.stringify(object), { status, headers: { 'content-type': 'application/json' } });
  const stripe = {
    calls, transfers, refuse: false, beforeTransfer: null,
    made: () => calls.filter((c) => c.method === 'POST' && c.path === 'transfers'),
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; },
  };
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    const key = new Headers(init?.headers || {}).get('idempotency-key');
    calls.push({ path, method, body, key });
    if (method === 'GET' && path.startsWith('transfers?')) return answer({ data: transfers.filter((t) => path.includes(encodeURIComponent(t.transfer_group))) });
    if (method === 'POST' && /^transfers\/[^/]+\/reversals$/.test(path)) return answer({ id: `trr_${calls.length}`, amount: Number(body.get('amount')) });
    if (method === 'POST' && path === 'transfers') {
      if (stripe.beforeTransfer) await stripe.beforeTransfer();
      if (stripe.refuse) return answer({ error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'You have insufficient available funds in your Stripe account.' } }, 400);
      const transfer = { id: `tr_tfr_${transfers.length + 1}`, amount: Number(body.get('amount')), destination: body.get('destination'), transfer_group: body.get('transfer_group'), source_transaction: body.get('source_transaction') };
      transfers.push(transfer);
      return answer(transfer);
    }
    return answer({ id: `obj_${calls.length}` });
  };
  return stripe;
}
async function withStripe(fn) {
  const stripe = fakeStripe();
  try { return await fn(stripe); } finally { stripe.restore(); }
}

// The product goes on the shopper's tab the way Buy puts it there (the ledger's line under the model's cap, and the grant with no purchase
// behind it yet), without Buy's own call of the step under test; answers what frontTabSale needs.
async function onTab(instanceId, buyer) {
  const row = await env.DB.prepare(`
    SELECT t.template_id, t.seller_id, t.name, t.bank_price_cents, l.owner_builder_id, (SELECT label FROM builders WHERE builder_id = ?) AS buyer_label
    FROM placed_instances i JOIN catalog_templates t ON t.template_id = i.template_id JOIN landlets l ON l.landlet_id = i.landlet_id WHERE i.instance_id = ?
  `).bind(buyer.builderId, instanceId).first();
  const linePurchaseId = `tabline:${row.template_id}:${buyer.builderId}`;
  const added = await addLineToTab(env.DB, {
    userId: buyer.userId, purchaseId: linePurchaseId, sellerId: row.seller_id, priceCents: row.bank_price_cents, capPriceCents: TAB_CAP_BANK_CENTS,
    line: { instanceId, templateId: row.template_id, buyerBuilderId: buyer.builderId, landletOwnerBuilderId: row.owner_builder_id, productName: row.name, buyerLabel: row.buyer_label, isAvatarCategory: true },
  });
  expect(added, JSON.stringify(added)).toMatchObject({ added: true });
  await env.DB.prepare('INSERT OR IGNORE INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(buyer.builderId, row.template_id).run();
  return { userId: buyer.userId, buyerBuilderId: buyer.builderId, tabId: added.tabId, linePurchaseId };
}
const sellerRow = (sellerId) => env.DB.prepare('SELECT earnings_fraction_units AS carry, tab_fronted_units AS fronted FROM sellers WHERE seller_id = ?').bind(sellerId).first();
const orderOf = (purchaseId) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
const count = async (sql, ...binds) => (await env.DB.prepare(sql).bind(...binds).first()).n;

describe('a tab sale written as an order at the sale, its seller paid from higglehaven\'s balance (#5814)', () => {
  it('10 cents by bank: the order stands with no payment and its tab, the seller is sent 9 cents and carries 0.7, the builder is credited, the cap counts 9.7', async () => {
    bothOn();
    const { host, seller, instanceIds: [instanceId] } = await world('one', [10]);
    const buyer = await shopper('tfr-buyer-one');
    await withStripe(async (stripe) => {
      const sale = await onTab(instanceId, buyer);
      const out = await frontTabSale(env, sale);
      expect(out).toMatchObject({ fronted: true, transfer: { transferred: true, cents: 9 } });
      const order = await orderOf(out.purchaseId);
      expect(order).toMatchObject({
        total_cents: 10, commission_cents: 1, card_charge_cents: 0, tax_cents: 0, payment_method: 'card', payment_intent_id: null,
        tab_id: sale.tabId, basket_order_id: out.basketOrderId, basket_line_no: 1, seller_share_units: 9_700_000, seller_id: seller.sellerId,
        buyer_builder_id: buyer.builderId, stripe_transfer_id: 'tr_tfr_1', refunded_at: null,
      });
      expect(await env.DB.prepare('SELECT status, tab_id, payment_intent_id, total_cents FROM basket_orders WHERE basket_order_id = ?').bind(out.basketOrderId).first())
        .toEqual({ status: 'paid', tab_id: sale.tabId, payment_intent_id: null, total_cents: 10 });
      // One Transfer, from the balance (no charge to draw on), in the order's own group.
      expect(stripe.transfers).toEqual([{ id: 'tr_tfr_1', amount: 9, destination: 'acct_one', transfer_group: out.basketOrderId, source_transaction: null }]);
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 700_000, fronted: 9_700_000 });
      expect(await env.DB.prepare('SELECT higgles_balance_cents AS cents, higgles_fraction_units AS units FROM builders WHERE builder_id = ?').bind(host.builderId).first()).toEqual({ cents: 0, units: 100_000 });
      // The tab still owes the 10 cents, its line now points at its order, and the product is the shopper's through that order.
      expect(await env.DB.prepare('SELECT state, amount_cents FROM purchase_tabs WHERE tab_id = ?').bind(sale.tabId).first()).toEqual({ state: 'open', amount_cents: 10 });
      expect((await env.DB.prepare('SELECT order_purchase_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(sale.linePurchaseId).first()).order_purchase_id).toBe(out.purchaseId);
      expect((await env.DB.prepare('SELECT purchase_id FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(buyer.builderId, order.template_id).first()).purchase_id).toBe(out.purchaseId);
    });
  });

  it('run again, or twice at once: one order, one Transfer, the cap and the carry moved once', async () => {
    bothOn();
    const { seller, instanceIds: [instanceId] } = await world('twice', [10]);
    const buyer = await shopper('tfr-buyer-twice');
    await withStripe(async (stripe) => {
      const sale = await onTab(instanceId, buyer);
      const [a, b] = await Promise.all([frontTabSale(env, sale), frontTabSale(env, sale)]);
      const c = await frontTabSale(env, sale);
      expect(new Set([a.purchaseId, b.purchaseId, c.purchaseId]).size).toBe(1);
      expect([a.fronted, b.fronted, c.fronted]).toEqual([true, true, true]);
      expect(c.transfer).toMatchObject({ transferred: false, reason: 'already' });
      expect(stripe.transfers).toHaveLength(1);
      expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE tab_id = ?', sale.tabId)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM basket_orders WHERE user_id = ? AND status = 'paid'", buyer.userId)).toBe(1);
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 700_000, fronted: 9_700_000 });
    });
  });

  it('a 1-cent sale sends nothing yet (0.97 of a cent goes to the carry) and asks Stripe for no Transfer; the next cent\'s worth is sent with a later sale', async () => {
    bothOn();
    const { seller, instanceIds: [first, second] } = await world('cent', [1, 1]);
    const buyer = await shopper('tfr-buyer-cent');
    await withStripe(async (stripe) => {
      const out = await frontTabSale(env, await onTab(first, buyer));
      expect(out).toMatchObject({ fronted: true, transfer: { transferred: false, reason: 'nothing_to_send' } });
      expect(stripe.made()).toEqual([]);
      expect(await orderOf(out.purchaseId)).toMatchObject({ total_cents: 1, commission_cents: 1, seller_share_units: 970_000, stripe_transfer_id: null });
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 970_000, fronted: 970_000 });
      // The second cent: 0.97 + 0.97 = 1.94, so 1 cent is sent now.
      const next = await frontTabSale(env, await onTab(second, buyer));
      expect(next.transfer).toMatchObject({ transferred: true, cents: 1 });
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 940_000, fronted: 1_940_000 });
    });
  });

  it('a Transfer Stripe refuses for want of balance leaves the order standing; the next try uses a new key and pays it once', async () => {
    bothOn();
    const { seller, instanceIds: [instanceId] } = await world('short', [10]);
    const buyer = await shopper('tfr-buyer-short');
    await withStripe(async (stripe) => {
      stripe.refuse = true;
      const out = await frontTabSale(env, await onTab(instanceId, buyer));
      expect(out).toMatchObject({ fronted: true, transfer: { transferred: false, reason: 'refused' } });
      expect(await orderOf(out.purchaseId)).toMatchObject({ total_cents: 10, stripe_transfer_id: null, refunded_at: null });
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 700_000, fronted: 9_700_000 });
      expect((await payFrontedSeller(env, out.purchaseId)).reason).toBe('refused');
      stripe.refuse = false;
      expect(await payFrontedSeller(env, out.purchaseId)).toMatchObject({ transferred: true, cents: 9 });
      expect(await payFrontedSeller(env, out.purchaseId)).toMatchObject({ transferred: false, reason: 'already' });
      // Each refusal moved on to the next key, so Stripe's saved refusal is never what the later try gets back.
      expect(stripe.made().map((c) => c.key)).toEqual([frontTransferKey(out.purchaseId, 0), frontTransferKey(out.purchaseId, 1), frontTransferKey(out.purchaseId, 2)]);
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9]);
      expect((await orderOf(out.purchaseId)).stripe_transfer_id).toBe('tr_tfr_1');
    });
  });

  it('a Transfer already made for the order (its id was never written) is found, not made twice', async () => {
    bothOn();
    const { instanceIds: [instanceId] } = await world('found', [10]);
    const buyer = await shopper('tfr-buyer-found');
    await withStripe(async (stripe) => {
      const out = await frontTabSale(env, await onTab(instanceId, buyer));
      await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = NULL WHERE purchase_id = ?').bind(out.purchaseId).run();
      expect(await payFrontedSeller(env, out.purchaseId)).toMatchObject({ transferred: true, transferId: 'tr_tfr_1' });
      expect(stripe.transfers).toHaveLength(1);
    });
  });
});

describe('the cron pays a fronted seller whose Transfer was refused (#5814)', () => {
  it('tries again on each run until it goes, then leaves the order alone', async () => {
    bothOn();
    const { sweepTabs } = await import('./lib/tab-sweeps.js');
    const { instanceIds: [instanceId] } = await world('cron', [10]);
    const buyer = await shopper('tfr-buyer-cron');
    await withStripe(async (stripe) => {
      stripe.refuse = true;
      const out = await frontTabSale(env, await onTab(instanceId, buyer));
      expect(out.transfer.reason).toBe('refused');
      expect(await sweepTabs(env)).toEqual({ resumed: 0, frontedPaid: 0 });
      stripe.refuse = false;
      expect(await sweepTabs(env)).toEqual({ resumed: 0, frontedPaid: 1 });
      expect((await orderOf(out.purchaseId)).stripe_transfer_id).toBe('tr_tfr_1');
      expect(await sweepTabs(env)).toEqual({ resumed: 0 }); // nothing is waiting any more
      expect(stripe.transfers.map((t) => t.amount)).toEqual([9]);
    });
  });
});

describe('faults the second read of #5875 named (#5814)', () => {
  it('a refund that lands while the Transfer is being made: the money just sent is pulled back at once, under the refund\'s own key', async () => {
    bothOn();
    const { instanceIds: [instanceId] } = await world('refrace', [10]);
    const buyer = await shopper('tfr-buyer-refrace');
    await withStripe(async (stripe) => {
      stripe.refuse = true;
      const out = await frontTabSale(env, await onTab(instanceId, buyer));
      expect(out.transfer.reason).toBe('refused');
      stripe.refuse = false;
      // Between the order being read as standing and Stripe making the Transfer, a refund wins its guard.
      stripe.beforeTransfer = () => env.DB.prepare("UPDATE purchases SET refunded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ?").bind(out.purchaseId).run();
      expect(await payFrontedSeller(env, out.purchaseId)).toMatchObject({ transferred: false, reason: 'not_standing', reversed: true, transferId: 'tr_tfr_1' });
      const reversals = stripe.calls.filter((c) => c.path === 'transfers/tr_tfr_1/reversals');
      expect(reversals.map((c) => [c.body.get('amount'), c.key])).toEqual([['9', `refund-reversal:${out.purchaseId}`]]);
      // Afterwards the order is simply not standing: nothing more is sent.
      stripe.beforeTransfer = null;
      expect((await payFrontedSeller(env, out.purchaseId)).reason).toBe('not_standing');
      expect(stripe.transfers).toHaveLength(1);
    });
  });

  it('a fronted line whose order can never be written does not stop the shopper paying for other things: the tab is not carried, a collection of it is refused, and the owner can see it', async () => {
    bothOn();
    const { tabToCarry, startTabSettlement } = await import('./lib/tab-settle.js');
    const { frontedOrdersReady } = await import('./lib/tab-front.js');
    const { instanceIds: [instanceId] } = await world('stuck', [10]);
    const buyer = await shopper('tfr-buyer-stuck');
    await withStripe(async () => {
      const sale = await onTab(instanceId, buyer);
      // The step stopped between claiming the line and writing its order, and the placed product was then removed.
      await env.DB.prepare("UPDATE purchase_tab_lines SET order_purchase_id = 'basket:bko_never_written:1' WHERE purchase_id = ?").bind(sale.linePurchaseId).run();
      await env.DB.prepare('DELETE FROM placed_instances WHERE instance_id = ?').bind(instanceId).run();
      expect(await frontedOrdersReady(env, sale)).toBe(false);
      expect(await tabToCarry(env, env.DB, buyer.userId, 'card')).toBeNull();
      expect(await startTabSettlement(env, { userId: buyer.userId, buyerBuilderId: buyer.builderId, tabId: sale.tabId })).toEqual({ refused: 'tab_busy' });
      expect(await env.DB.prepare('SELECT state, amount_cents FROM purchase_tabs WHERE tab_id = ?').bind(sale.tabId).first()).toEqual({ state: 'open', amount_cents: 10 });
      // One row for the owner however many times it is met.
      expect(await count("SELECT COUNT(*) AS n FROM admin_action_log WHERE action_type = 'tab_fronted_order_unfinished' AND target_id = ?", sale.tabId)).toBe(1);
    });
  });
});

describe('when a tab sale is not fronted (#5814)', () => {
  it('a seller this sale would take past $5.00 of uncollected sales is not fronted, and nothing is written; exactly $5.00 is', async () => {
    bothOn();
    const { seller, instanceIds: [first, second] } = await world('cap', [10, 10]);
    const [buyerA, buyerB] = [await shopper('tfr-buyer-cap-a'), await shopper('tfr-buyer-cap-b')];
    await withStripe(async (stripe) => {
      // $5.00 less 9.7 cents, plus one unit: a 10-cent sale (9.7 cents of the seller's) no longer fits.
      await env.DB.prepare('UPDATE sellers SET tab_fronted_units = ? WHERE seller_id = ?').bind(TAB_FRONT_CAP_UNITS - 9_700_000 + 1, seller.sellerId).run();
      const saleA = await onTab(first, buyerA);
      expect(await frontTabSale(env, saleA)).toEqual({ fronted: false, reason: 'seller_cap' });
      expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE seller_id = ?', seller.sellerId)).toBe(0);
      expect(await count('SELECT COUNT(*) AS n FROM basket_orders WHERE user_id = ?', buyerA.userId)).toBe(0);
      expect(stripe.made()).toEqual([]);
      expect((await env.DB.prepare('SELECT order_purchase_id FROM purchase_tab_lines WHERE purchase_id = ?').bind(saleA.linePurchaseId).first()).order_purchase_id).toBeNull();
      expect((await sellerRow(seller.sellerId)).fronted).toBe(TAB_FRONT_CAP_UNITS - 9_700_000 + 1);
      // One unit lower, the same sale takes the seller to exactly $5.00 and is fronted.
      await env.DB.prepare('UPDATE sellers SET tab_fronted_units = ? WHERE seller_id = ?').bind(TAB_FRONT_CAP_UNITS - 9_700_000, seller.sellerId).run();
      expect((await frontTabSale(env, await onTab(second, buyerB))).fronted).toBe(true);
      expect((await sellerRow(seller.sellerId)).fronted).toBe(TAB_FRONT_CAP_UNITS);
    });
  });

  it('two sales at once that cannot both fit under the cap: exactly one is fronted', async () => {
    bothOn();
    const { seller, instanceIds: [first, second] } = await world('race', [10, 10]);
    const [buyerA, buyerB] = [await shopper('tfr-buyer-race-a'), await shopper('tfr-buyer-race-b')];
    await withStripe(async () => {
      const [saleA, saleB] = [await onTab(first, buyerA), await onTab(second, buyerB)];
      await env.DB.prepare('UPDATE sellers SET tab_fronted_units = ? WHERE seller_id = ?').bind(TAB_FRONT_CAP_UNITS - 9_700_000, seller.sellerId).run();
      const both = await Promise.all([frontTabSale(env, saleA), frontTabSale(env, saleB)]);
      expect(both.map((r) => r.fronted).sort()).toEqual([false, true]);
      expect((await sellerRow(seller.sellerId)).fronted).toBe(TAB_FRONT_CAP_UNITS);
      expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE seller_id = ?', seller.sellerId)).toBe(1);
    });
  });

  it('a seller who cannot be paid now (payouts not complete, stopped) is not fronted, and their room under the cap is untouched', async () => {
    bothOn();
    const { seller, instanceIds: [instanceId] } = await world('unpaid', [10]);
    const buyer = await shopper('tfr-buyer-unpaid');
    await withStripe(async (stripe) => {
      const sale = await onTab(instanceId, buyer);
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'pending' WHERE seller_id = ?").bind(seller.sellerId).run();
      expect(await frontTabSale(env, sale)).toEqual({ fronted: false, reason: 'seller_not_payable' });
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
      await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) SELECT seller_id, user_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).run();
      expect(await frontTabSale(env, sale)).toEqual({ fronted: false, reason: 'seller_not_payable' });
      expect(await sellerRow(seller.sellerId)).toEqual({ carry: 0, fronted: 0 });
      expect(stripe.calls).toEqual([]);
    });
  });

  it('with either switch off, a line that is not there, or a tab being collected: nothing', async () => {
    bothOn();
    const { instanceIds: [instanceId] } = await world('off', [10]);
    const buyer = await shopper('tfr-buyer-off');
    await withStripe(async () => {
      const sale = await onTab(instanceId, buyer);
      expect(await frontTabSale(env, { ...sale, linePurchaseId: 'tabline:none:none' })).toEqual({ fronted: false, reason: 'no_line' });
      await env.DB.prepare("UPDATE purchase_tabs SET state = 'charging' WHERE tab_id = ?").bind(sale.tabId).run();
      expect(await frontTabSale(env, sale)).toEqual({ fronted: false, reason: 'tab_not_open' });
      await env.DB.prepare("UPDATE purchase_tabs SET state = 'open' WHERE tab_id = ?").bind(sale.tabId).run();
      delete env.BANK_PRICE_MODEL_ENABLED;
      expect(await frontTabSale(env, sale)).toEqual({ fronted: false, reason: 'off' });
      env.BANK_PRICE_MODEL_ENABLED = 'true';
      delete env.TAB_PURCHASES_ENABLED;
      expect(await frontTabSale(env, sale)).toEqual({ fronted: false, reason: 'off' });
      expect(await count('SELECT COUNT(*) AS n FROM purchases WHERE buyer_builder_id = ?', buyer.builderId)).toBe(0);
    });
  });
});

describe('the seller\'s room under the cap (#5814)', () => {
  it('is taken only while it fits, given back never below nothing, and holds $5.00 exactly', async () => {
    const seller = await signupSeller('tfr-seller-room');
    expect(TAB_FRONT_CAP_UNITS).toBe(500_000_000);
    expect(await reserveSellerFronting(env.DB, seller.sellerId, 499_999_999)).toBe(true);
    expect(await reserveSellerFronting(env.DB, seller.sellerId, 2)).toBe(false);
    expect(await reserveSellerFronting(env.DB, seller.sellerId, 1)).toBe(true);
    expect((await sellerRow(seller.sellerId)).fronted).toBe(500_000_000);
    await releaseSellerFronting(env.DB, seller.sellerId, 9_700_000);
    expect((await sellerRow(seller.sellerId)).fronted).toBe(490_300_000);
    await releaseSellerFronting(env.DB, seller.sellerId, 900_000_000);
    expect((await sellerRow(seller.sellerId)).fronted).toBe(0);
    await expect(reserveSellerFronting(env.DB, seller.sellerId, 1.5)).rejects.toThrow(RangeError);
    expect(await reserveSellerFronting(env.DB, 'no-such-seller', 1)).toBe(false);
  });
});
