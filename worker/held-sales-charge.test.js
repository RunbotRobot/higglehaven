// #5272 leaf 2 (held sales; design on the issue): with HELD_SALES_ENABLED on, an ordinary buyer may buy a priced product from a seller whose
// payout set-up is not complete. The charge is on the platform alone (no destination, no application fee), the order is written as always, and
// the seller's share (the goods and shipping less the commission) is recorded in the held ledger in the same batch. Caps stop further sales.
// Off (the default), the same buyer is refused exactly as before. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { priceBasket } from './lib/basket-quote.js';
import { notOnSaleTemplateIds } from './lib/payouts-to-charge.js';
import { HELD_CAP_CENTS, HELD_CAP_SALES } from './lib/held-sales-state.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('hsc-admin')).session;
  seller = await signupSeller('hsc-seller'); // no payout account: stripe_onboarding_status stays not_started
  host = await signupAdmin('hsc-host');
  landletId = 'hsc-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

async function product(tag, priceCents) {
  const templateId = `hsc-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `hsc-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// Buy with Stripe faked at the fetch boundary; hands back the response and the form sent to /payment_intents (null when none was).
async function buy(instanceId, buyer, paymentIntentId, { switchOn = true } = {}) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  if (switchOn) env.HELD_SALES_ENABLED = 'true';
  let sent = null;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) sent = new URLSearchParams(String(init?.body || ''));
      return new Response(JSON.stringify({ id: paymentIntentId, client_secret: `cs_${paymentIntentId}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try {
    const res = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    return { res, sent };
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    delete env.HELD_SALES_ENABLED;
  }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
const heldRows = () => env.DB.prepare('SELECT purchase_id, seller_id, amount_cents, state FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).all().then((r) => r.results);

describe('selling before payouts are set up (#5272)', () => {
  it('with the switch off refuses an ordinary buyer exactly as it always did, and charges nothing', async () => {
    const instanceId = await product('off', 1000);
    const buyer = await signupBuilder('hsc-buyer-off');
    const { res, sent } = await buy(instanceId, buyer, 'pi_hsc_off', { switchOn: false });
    expect(res.response.status).toBe(403);
    expect(res.body.code).toBe('seller_not_ready');
    expect(sent).toBeNull();
    expect(await heldRows()).toEqual([]);
  });

  it('with the switch on charges on the platform alone, then records the seller\'s share with the order', async () => {
    const instanceId = await product('on', 1000);
    const buyer = await signupBuilder('hsc-buyer-on');
    const { res, sent } = await buy(instanceId, buyer, 'pi_hsc_on');
    expect(res.response.status, JSON.stringify(res.body)).toBe(200);
    expect(sent.get('amount')).toBe('1000');
    // Nothing is transferred and no fee is taken at the charge: the whole of it stays on the platform until the late Transfer.
    expect(sent.get('application_fee_amount')).toBeNull();
    expect(sent.get('transfer_data[destination]')).toBeNull();
    const metadata = metadataOf(sent);
    expect(metadata).toMatchObject({ held: 'true', sellerId: seller.sellerId, totalCents: '1000', commissionCents: '20' });

    const finalized = await finalizeSucceededPaymentIntent(env, { id: 'pi_hsc_on', status: 'succeeded', amount: 1000, metadata });
    const { purchase } = await finalized.json();
    expect(purchase).toMatchObject({ totalCents: 1000, commissionCents: 20 });
    const rows = await heldRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seller_id: seller.sellerId, amount_cents: 980, state: 'held', purchase_id: purchase.purchaseId });

    // The same payment arriving again (a redelivered webhook) writes nothing more.
    await finalizeSucceededPaymentIntent(env, { id: 'pi_hsc_on', status: 'succeeded', amount: 1000, metadata });
    expect(await heldRows()).toHaveLength(1);
  });

  it('says on the quote that the buyer pays by card, and the other ways a held sale is not offered', async () => {
    const instanceId = await product('quote', 500);
    const buyer = await signupBuilder('hsc-buyer-quote');
    env.HELD_SALES_ENABLED = 'true';
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const quote = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
      expect(quote.response.status, JSON.stringify(quote.body)).toBe(200);
      expect(quote.body.paysWithCard).toBe(true);
      expect(quote.body.tabOffer).toBeUndefined();
    } finally { delete env.HELD_SALES_ENABLED; env.STRIPE_SECRET_KEY = undefined; }
    const off = await api(`/instances/${instanceId}/purchase-quote`, buyer.session());
    expect(off.response.status).toBe(403);
  });

  it('stops a seller at the dollar cap and at the sales cap, with the sentence for it', async () => {
    const instanceId = await product('cap', 1000);
    const buyer = await signupBuilder('hsc-buyer-cap');
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
    // One held sale of $295.00: this sale's $9.80 share would take the total past $300.00.
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents) VALUES ('cap-1', ?, ?)").bind(seller.sellerId, HELD_CAP_CENTS - 500).run();
    const overDollars = await buy(instanceId, buyer, 'pi_hsc_cap1');
    expect(overDollars.res.response.status).toBe(403);
    expect(overDollars.res.body.code).toBe('held_cap_reached');
    expect(overDollars.sent).toBeNull();
    // Ten small held sales: the next is refused however small it is.
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
    for (let i = 0; i < HELD_CAP_SALES; i += 1) {
      await env.DB.prepare('INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents) VALUES (?, ?, 100)').bind(`cap-n-${i}`, seller.sellerId).run();
    }
    const overCount = await buy(instanceId, buyer, 'pi_hsc_cap2');
    expect(overCount.res.response.status).toBe(403);
    expect(overCount.res.body.code).toBe('held_cap_reached');
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
  });

  it('uses its own idempotency key and is paid by card only (second read of #5554)', async () => {
    const instanceId = await product('key', 1000);
    const buyer = await signupBuilder('hsc-buyer-key');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.HELD_SALES_ENABLED = 'true';
    let key = null;
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('stripe.com')) {
        if (url.endsWith('/payment_intents')) key = new Headers(init?.headers).get('Idempotency-Key');
        return new Response(JSON.stringify({ id: 'pi_hsc_key', client_secret: 'cs_hsc_key' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    try {
      const res = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ idempotencyKey: 'abc123' }) }));
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      expect(key).toMatch(/:held$/);
      env.PAYMENT_CHOICE_ENABLED = 'true';
      const bank = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'bank' }) }));
      expect(bank.response.status).toBe(400);
      expect(bank.body.code).toBe('bank_not_offered');
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
      delete env.HELD_SALES_ENABLED;
      delete env.PAYMENT_CHOICE_ENABLED;
    }
  });

  it('lets a cart carry a held sale, and not once the seller is at a cap (the cart\'s own tests: worker/held-sales-cart.test.js)', async () => {
    const instanceId = await product('cart', 1000);
    const buyer = await signupBuilder('hsc-buyer-cart');
    const user = await env.DB.prepare('SELECT * FROM users WHERE user_id = (SELECT user_id FROM builders WHERE builder_id = ?)').bind(buyer.builderId).first();
    env.HELD_SALES_ENABLED = 'true';
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
      const quote = await priceBasket(env, user, [{ instance_id: instanceId, quantity: 1 }]);
      expect(quote.payable).toBe(true);
      expect(quote.lines[0]).toMatchObject({ status: 'ok', paysWithCard: true });
      await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents) VALUES ('cart-cap', ?, ?)").bind(seller.sellerId, HELD_CAP_CENTS).run();
      const capped = await priceBasket(env, user, [{ instance_id: instanceId, quantity: 1 }]);
      expect(capped.payable).toBe(false);
      expect(capped.lines[0]).toMatchObject({ status: 'cannot_buy', code: 'held_cap_reached' });
    } finally {
      delete env.HELD_SALES_ENABLED; env.STRIPE_SECRET_KEY = undefined;
      await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
    }
  });

  it('does not sell as held from a seller whose account Stripe has stopped: not on sale, and Buy is refused as before held sales', async () => {
    const instanceId = await product('stopped', 1000);
    const buyer = await signupBuilder('hsc-buyer-stopped');
    const rows = [{ seller_id: seller.sellerId, price_cents: 1000, template_id: 'hsc-template-stopped' }];
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
    try {
      for (const status of ['not_started', 'pending', 'requirements_due']) { // still setting up: sold as held
        await env.DB.prepare('UPDATE sellers SET stripe_onboarding_status = ? WHERE seller_id = ?').bind(status, seller.sellerId).run();
        expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))], status).toEqual([]);
      }
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'action_needed' WHERE seller_id = ?").bind(seller.sellerId).run();
      expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))]).toEqual(['hsc-template-stopped']);
      const { res, sent } = await buy(instanceId, buyer, 'pi_hsc_stopped');
      expect(res.response.status).toBe(403);
      expect(res.body.code).toBe('seller_not_ready');
      expect(sent).toBeNull();
      expect(await heldRows()).toEqual([]);
    } finally {
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'not_started' WHERE seller_id = ?").bind(seller.sellerId).run();
    }
  });

  it('leaves the seller what an ordinary sale would, with the payment switch off and on', async () => {
    // An ordinary card sale is a destination charge: the seller is sent the whole charge and the application fee is taken back, so they
    // keep amount - fee. A held sale has neither; its ledger row must be that same figure, or holding would change what a seller earns.
    for (const [tag, vars] of [['plain', {}], ['choice', { PAYMENT_CHOICE_ENABLED: 'true' }]]) {
      Object.assign(env, vars);
      try {
        await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
        const instanceId = await product(`same-${tag}`, 2500);
        const heldBuyer = await signupBuilder(`hsc-buyer-same-held-${tag}`);
        const heldSale = await buy(instanceId, heldBuyer, `pi_hsc_same_held_${tag}`);
        expect(heldSale.res.response.status, JSON.stringify(heldSale.res.body)).toBe(200);
        expect(heldSale.sent.get('application_fee_amount')).toBeNull();
        await finalizeSucceededPaymentIntent(env, { id: `pi_hsc_same_held_${tag}`, status: 'succeeded', amount: Number(heldSale.sent.get('amount')), metadata: metadataOf(heldSale.sent) });
        const [row] = await heldRows();
        // The same product from the same seller once their payout account is complete: an ordinary sale.
        await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsc_same', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?").bind(new Date().toISOString(), seller.sellerId).run();
        const plainBuyer = await signupBuilder(`hsc-buyer-same-plain-${tag}`);
        const plainSale = await buy(instanceId, plainBuyer, `pi_hsc_same_plain_${tag}`);
        expect(plainSale.res.response.status, JSON.stringify(plainSale.res.body)).toBe(200);
        expect(plainSale.sent.get('transfer_data[destination]')).toBe('acct_hsc_same');
        const ordinaryNet = Number(plainSale.sent.get('amount')) - Number(plainSale.sent.get('application_fee_amount'));
        expect(heldSale.sent.get('amount'), `${tag}: the buyer is charged the same either way`).toBe(plainSale.sent.get('amount'));
        expect(row.amount_cents, `${tag}: held ${row.amount_cents}, an ordinary sale nets ${ordinaryNet}`).toBe(ordinaryNet);
      } finally {
        for (const key of Object.keys(vars)) delete env[key];
        await env.DB.prepare("UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started', stripe_updated_at = NULL WHERE seller_id = ?").bind(seller.sellerId).run();
        await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
      }
    }
  });

  it('leaves an admin buyer on the no-card test path it always had', async () => {
    const instanceId = await product('admin', 1000);
    const admin = await signupAdmin('hsc-buyer-admin');
    const { res, sent } = await buy(instanceId, admin, 'pi_hsc_admin');
    expect(res.response.status, JSON.stringify(res.body)).toBe(201);
    expect(sent).toBeNull();
    expect(await heldRows()).toEqual([]);
  });

  it('keeps a seller\'s products on sale while under a cap, and off sale once a cap is reached (only with the switch on)', async () => {
    const instanceId = await product('onsale', 1000);
    expect(instanceId).toBeTruthy();
    const rows = [{ seller_id: seller.sellerId, price_cents: 1000, template_id: 'hsc-template-onsale' }];
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
    // Switch off: a seller with no payouts is not on sale (the #5160 rule, as before).
    expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'false' }))]).toEqual(['hsc-template-onsale']);
    // Switch on, nothing held: on sale.
    expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))]).toEqual([]);
    // Switch on, at the dollar cap: off sale again.
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents) VALUES ('cap-on', ?, ?)").bind(seller.sellerId, HELD_CAP_CENTS).run();
    expect([...(await notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true' }))]).toEqual(['hsc-template-onsale']);
    await env.DB.prepare('DELETE FROM held_seller_shares WHERE seller_id = ?').bind(seller.sellerId).run();
  });
});
