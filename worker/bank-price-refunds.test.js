// #5811 (leaf 5 of #5795, slice b): refunds of orders priced by the price model, to the cent, through the real refund route.
// The rule does not change (a refund returns 99% of the bank price and all of the tax, never the card companies' charge; owner,
// #651), and section 5 of the design says where each party ends: by card higglehaven ends at nothing, by bank a few cents up, the
// seller's Transfer is pulled back for exactly what it sent, and the buyer is told what does not come back. Every order priced
// by the model is a cart's order (one product bought alone is a cart of one), so each of these goes through the cart line's
// refund. Behind BANK_PRICE_MODEL_ENABLED (off). Stripe is faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { transferHeldShares } from './lib/held-sales-transfer.js';
import { cardTotalCents, bankPriceCents, bankCostCents } from '../shared/bank-price.js';
import { cardChargeCents } from '../shared/payment-price.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('bprf-admin')).session;
});
const SWITCHES = ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SALES_TAX_ENABLED', 'HELD_SALES_ENABLED', 'STRIPE_WEBHOOK_SECRET'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const modelOn = () => { env.BASKET_CHECKOUT_ENABLED = 'true'; env.PAYMENT_CHOICE_ENABLED = 'true'; env.BANK_PRICE_MODEL_ENABLED = 'true'; };

// A host with a lándlet and one seller (with payouts) for each product, each an avatar placed once. A product is `{ bank }` (its
// seller typed the bank price) or `{ world }` (typed in the world; the migration's trigger gives it its bank price); `payouts: false`
// leaves its seller without a payout account, so with held sales on its sales are held.
async function world(tag, products) {
  const host = await signupBuilder(`bprf-host-${tag}`);
  const landletId = `bprf-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const out = { host, instanceIds: [], sellers: [] };
  for (const [i, product] of products.entries()) {
    const seller = await signupSeller(`bprf-s${i}-${tag}`);
    const templateId = `bprf-t${i}-${tag}`;
    const world = product.world ?? cardTotalCents(product.bank);
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: world, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    if (product.bank !== undefined) {
      await env.DB.prepare("UPDATE catalog_templates SET price_typed = 'bank', bank_price_cents = ?, price_cents = ? WHERE template_id = ?").bind(product.bank, world, templateId).run();
    }
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(`acct_${i}_${tag}`, new Date().toISOString(), seller.sellerId).run();
    const instanceId = `bprf-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    if (product.payouts === false) await env.DB.prepare("UPDATE sellers SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started' WHERE seller_id = ?").bind(seller.sellerId).run();
    out.instanceIds.push(instanceId);
    out.sellers.push(seller);
  }
  return out;
}

// Stripe, faked and keeping books: what was charged, what Stripe took of it, what was sent to and pulled back from each
// connected account, and what went back to the buyer. `platformCents()` is what is left on higglehaven's own balance.
function fakeStripe() {
  const calls = [];
  const intents = new Map();
  const refunds = [];
  const transfers = new Map();
  const emails = []; // every email handed to the mail provider (only sent where a test gives it a key)
  const book = { chargedCents: 0, feeCents: 0, transferredCents: 0, reversedCents: 0, refundedCents: 0 };
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  const answer = (object, status = 200) => new Response(JSON.stringify(object), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('webgis.dor.wa.gov')) return new Response('LocationCode=1726 Rate=0.1035 ResultCode=2', { status: 200 });
    if (url.includes('api.resend.com')) {
      emails.push(JSON.parse(String(init?.body || '{}')));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const body = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body });
    const metadata = Object.fromEntries([...body.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
    if (method === 'POST' && path === 'payment_intents') {
      const intent = { id: `pi_bprf_${intents.size + 1}_${crypto.randomUUID().slice(0, 6)}`, client_secret: 'cs_bprf', amount: Number(body.get('amount')), status: 'requires_payment_method', metadata, bank: body.get('payment_method_types[0]') === 'us_bank_account' };
      intents.set(intent.id, intent);
      return answer(intent);
    }
    if (method === 'GET' && path.startsWith('payment_intents/')) return answer(intents.get(path.split('/')[1].split('?')[0]) || { id: 'unknown' });
    if (method === 'GET' && path.startsWith('charges/')) {
      const intent = [...intents.values()].find((i) => `ch_${i.id}` === path.split('/')[1].split('?')[0]);
      return answer({ id: path.split('/')[1].split('?')[0], balance_transaction: intent ? { id: 'txn', fee: intent.feeCents } : null });
    }
    if (method === 'POST' && path === 'transfers') {
      const transfer = { id: `tr_bprf_${transfers.size + 1}`, amount: Number(body.get('amount')), amount_reversed: 0, destination: body.get('destination'), transfer_group: body.get('transfer_group'), metadata, reversals: [] };
      transfers.set(transfer.id, transfer);
      book.transferredCents += transfer.amount;
      return answer(transfer);
    }
    if (method === 'POST' && /^transfers\/[^/]+\/reversals$/.test(path)) {
      const transfer = transfers.get(path.split('/')[1]);
      const amount = Number(body.get('amount'));
      if (!transfer || transfer.amount_reversed + amount > transfer.amount) return answer({ error: { message: 'Reversal amount exceeds the transfer.' } }, 400);
      transfer.amount_reversed += amount;
      book.reversedCents += amount;
      transfer.reversals.push({ id: `trr_${calls.length}`, amount, metadata });
      return answer(transfer.reversals.at(-1));
    }
    if (method === 'GET' && path.startsWith('transfers?')) return answer({ data: [...transfers.values()].filter((t) => t.transfer_group && path.includes(encodeURIComponent(t.transfer_group))) });
    if (method === 'GET' && /^transfers\/[^/]+\/reversals/.test(path)) return answer({ data: transfers.get(path.split('/')[1])?.reversals || [] });
    if (method === 'GET' && path.startsWith('transfers/')) return answer(transfers.get(path.split('/')[1].split('?')[0]) || { id: 'unknown' });
    if (method === 'GET' && path.startsWith('refunds?')) return answer({ data: refunds.filter((r) => path.includes(encodeURIComponent(r.payment_intent))) });
    if (method === 'POST' && path === 'refunds') {
      const refund = { id: `re_bprf_${refunds.length + 1}`, payment_intent: body.get('payment_intent'), amount: Number(body.get('amount')), status: 'succeeded', metadata };
      refunds.push(refund);
      book.refundedCents += refund.amount;
      return answer(refund);
    }
    return answer({ id: `obj_${calls.length}` });
  };
  return {
    calls, intents, refunds, transfers, book, emails,
    // The payment goes through: Stripe takes its fee of it (the card companies' modelled charge, or the bank's cost, unless told otherwise).
    pay(paymentIntentId, feeCents = undefined) {
      const intent = intents.get(paymentIntentId);
      intent.status = 'succeeded';
      intent.latest_charge = `ch_${intent.id}`;
      intent.feeCents = feeCents ?? (intent.bank ? bankCostCents(intent.amount) : cardChargeCents(intent.amount));
      book.chargedCents += intent.amount;
      book.feeCents += intent.feeCents;
      return intent;
    },
    platformCents: () => book.chargedCents - book.feeCents - book.transferredCents + book.reversedCents - book.refundedCents,
    restore() { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; },
  };
}
async function withStripe(fn) {
  const stripe = fakeStripe();
  try { return await fn(stripe); } finally { stripe.restore(); }
}
const post = (path, who, body = {}) => api(path, who.session({ method: 'POST', body: JSON.stringify(body) }));
// One product bought alone and paid for; returns its order row.
async function bought(stripe, instanceId, buyer, body, feeCents = undefined) {
  const started = await post(`/instances/${instanceId}/purchase`, buyer, body);
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  await finalizeSucceededPaymentIntent(env, stripe.pay(started.body.paymentIntentId, feeCents));
  return env.DB.prepare('SELECT * FROM purchases WHERE payment_intent_id = ?').bind(started.body.paymentIntentId).first();
}
const refund = (purchase, seller) => api(`/purchases/${purchase.purchase_id}/refund`, seller.session({ method: 'POST' }));
const refundNotices = async (builderId) => (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%was refunded%' ORDER BY created_at, notification_id").bind(builderId).all()).results.map((r) => r.message);
const carryOf = async (sellerId) => (await env.DB.prepare('SELECT earnings_fraction_units AS units FROM sellers WHERE seller_id = ?').bind(sellerId).first()).units;
const higglesOf = async (builderId) => env.DB.prepare('SELECT higgles_balance_cents AS cents, higgles_fraction_units AS units FROM builders WHERE builder_id = ?').bind(builderId).first();
const sentBack = (stripe) => ({ refunds: stripe.refunds.map((r) => r.amount), reversals: stripe.calls.filter((c) => c.path.endsWith('/reversals')).map((c) => Number(c.body.get('amount'))) });

// #5813 (leaf 7 of #5795): after the payment, the receipt and My purchases name a bank payment's saving by how the order was
// priced. Under the model the saving is the part of the card companies' charge a card would have added ($0.70 on $20.00), not
// their whole charge ($0.90), so the words of #5142 ("what the card companies would have charged") would be untrue of it.
describe('what a buyer reads afterwards of an order priced by the model (#5813)', () => {
  it('paid $20.00 by bank: the receipt and My purchases name the $0.70 as part of the card companies\' charge, and the order says it was priced by the model', async () => {
    modelOn();
    const { instanceIds: [instanceId] } = await world('readbank', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-readbank');
    await withStripe(async (stripe) => {
      env.RESEND_API_KEY = 'test-resend-key';
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'bank' });
      expect(purchase).toMatchObject({ total_cents: 2000, bank_discount_cents: 70, payment_method: 'bank' });
      const receipts = stripe.emails.filter((mail) => mail.subject === 'Your higglehaven order');
      expect(receipts).toHaveLength(1);
      expect(receipts[0].text).toContain("Paid by bank. You saved $0.70, the part of the card companies' charge that a card would have added to this payment.");
      expect(receipts[0].text).not.toContain('would have charged');
      const mine = (await api('/purchases/mine', buyer.session())).body.purchases.find((p) => p.purchaseId === purchase.purchase_id);
      expect(mine).toMatchObject({ priceModel: true, paymentMethod: 'bank', bankDiscountCents: 70, chargedCents: 2000 });
    });
  });

  it('paid $20.70 by card: the order says it was priced by the model and the receipt says what the card was charged', async () => {
    modelOn();
    const { instanceIds: [instanceId] } = await world('readcard', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-readcard');
    await withStripe(async (stripe) => {
      env.RESEND_API_KEY = 'test-resend-key';
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card' });
      const receipts = stripe.emails.filter((mail) => mail.subject === 'Your higglehaven order');
      expect(receipts).toHaveLength(1);
      expect(receipts[0].text).toContain('$20.70');
      expect(receipts[0].text).not.toContain('You saved');
      const mine = (await api('/purchases/mine', buyer.session())).body.purchases.find((p) => p.purchaseId === purchase.purchase_id);
      expect(mine).toMatchObject({ priceModel: true, paymentMethod: 'card', chargedCents: 2070 });
    });
  });
});

describe('refunding one product priced by the model: the design\'s cases to the cent (#5811)', () => {
  it('$20.00 by bank, paid $20.70 by card: $19.80 goes back, the seller\'s $19.40 is pulled back, and higglehaven ends at nothing', async () => {
    modelOn();
    const { host, instanceIds: [instanceId], sellers: [seller] } = await world('card', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-card');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card' });
      expect(purchase).toMatchObject({ total_cents: 2000, commission_cents: 60, card_charge_cents: 70, payment_method: 'card' });
      expect(stripe.book).toMatchObject({ chargedCents: 2070, feeCents: 90, transferredCents: 1940 });
      expect(stripe.platformCents()).toBe(40); // the builder's 20 cents (owed as higgles) and higglehaven's own 20
      expect(await higglesOf(host.builderId)).toEqual({ cents: 20, units: 0 });

      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [1940] });
      expect(stripe.refunds[0].metadata.purchaseId).toBe(purchase.purchase_id);
      expect(stripe.platformCents()).toBe(0);
      expect(await higglesOf(host.builderId)).toEqual({ cents: 0, units: 0 }); // the builder's 20 cents is taken back
      // The buyer paid $20.70 and $19.80 comes back: the 90 cents that does not is what the card companies took.
      expect(await refundNotices(buyer.builderId)).toEqual([
        expect.stringMatching(/\$19\.80 is on its way back.*The card companies keep their charge on a refund, so \$0\.90 of what you paid does not come back\.$/),
      ]);
      // Pressed again, or delivered twice: nothing more moves.
      const again = await refund(purchase, seller);
      expect(again.response.status).not.toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [1940] });
    });
  });

  it('the same product paid $20.00 by bank: $19.80 goes back, the bank keeps its 16 cents, and higglehaven ends 4 cents up', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('bank', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-bank');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'bank' });
      expect(purchase).toMatchObject({ total_cents: 2000, commission_cents: 60, card_charge_cents: 0, bank_discount_cents: 70, payment_method: 'bank' });
      expect(stripe.book).toMatchObject({ chargedCents: 2000, feeCents: 16, transferredCents: 1940 });
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [1940] });
      expect(stripe.platformCents()).toBe(4);
      const [notice] = await refundNotices(buyer.builderId);
      expect(notice).toContain('$19.80 is on its way back');
      expect(notice).not.toContain('card companies');
    });
  });

  it('a price typed in the world, $20.00 ($19.31 by bank): $19.12 goes back, the $18.73 sent is pulled back and the carry it left is taken back', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('typed', [{ world: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-typed');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card' });
      expect(purchase).toMatchObject({ total_cents: 1931, commission_cents: 58, card_charge_cents: 69 });
      expect(await carryOf(seller.sellerId)).toBe(70_000); // $18.7307 owed, $18.73 sent
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1912], reversals: [1873] }); // 99% of $19.31 is $19.1169
      expect(await carryOf(seller.sellerId)).toBe(0);
      expect(stripe.platformCents()).toBe(0); // paid $20.00, the card companies took 88 cents, $19.12 went back
      expect((await refundNotices(buyer.builderId))[0]).toContain('so $0.88 of what you paid does not come back.');
    });
  });

  it('a Washington buyer at 10.35%: the $2.14 of tax goes back in full on top of the $19.80, and the seller\'s part is the same $19.40', async () => {
    modelOn();
    env.SALES_TAX_ENABLED = 'true';
    const { instanceIds: [instanceId], sellers: [seller] } = await world('wa', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-wa');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card', taxZip: '98101' });
      expect(purchase).toMatchObject({ total_cents: 2000, tax_cents: 214, card_charge_cents: 70 });
      expect(stripe.book).toMatchObject({ chargedCents: 2284, feeCents: cardChargeCents(2284), transferredCents: 1940 });
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980 + 214], reversals: [1940] });
      // The card companies charged on the tax as well (6 cents of their 96): that part comes off higglehaven, as the design says.
      expect(stripe.platformCents()).toBe(-6);
      expect((await refundNotices(buyer.builderId))[0]).toContain('so $0.90 of what you paid does not come back.');
    });
  });

  it('a sale whose seller was sent the carry\'s extra cent (49 of 48.5): the 49 cents sent is what is pulled back', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('carry', [{ bank: 50 }]);
    const first = await signupBuilder('bprf-buyer-carry-1');
    const second = await signupBuilder('bprf-buyer-carry-2');
    await withStripe(async (stripe) => {
      const a = await bought(stripe, instanceId, first, { paymentMethod: 'card' });
      const b = await bought(stripe, instanceId, second, { paymentMethod: 'card' });
      expect([a.total_cents - a.commission_cents, b.total_cents - b.commission_cents]).toEqual([48, 49]);
      expect(await carryOf(seller.sellerId)).toBe(0);
      const done = await refund(b, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe).reversals).toEqual([49]);
      expect(await carryOf(seller.sellerId)).toBe(500_000); // back to where the first sale left it
      // Then the first: its 48 cents, and the carry back to nothing.
      expect((await refund(a, seller)).response.status).toBe(200);
      expect(sentBack(stripe).reversals).toEqual([49, 48]);
      expect(await carryOf(seller.sellerId)).toBe(0);
      expect(stripe.book.transferredCents - stripe.book.reversedCents).toBe(0);
    });
  });
});

describe('refunding one line of a cart priced by the model (#5811)', () => {
  it('two sellers, $12.00 and $7.50 by bank, paid $20.20 by card: one line refunded returns $11.88 and pulls back only that seller\'s $11.64', async () => {
    modelOn();
    const { instanceIds, sellers } = await world('cart', [{ bank: 1200 }, { bank: 750 }]);
    const buyer = await signupBuilder('bprf-buyer-cart');
    await withStripe(async (stripe) => {
      for (const instanceId of instanceIds) expect((await post('/basket', buyer, { instanceId })).response.status).toBe(201);
      const started = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      await finalizeSucceededPaymentIntent(env, stripe.pay(started.body.paymentIntentId));
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      expect(rows.map((r) => [r.total_cents, r.commission_cents, r.card_charge_cents])).toEqual([[1200, 36, 43], [750, 23, 27]]);
      expect(stripe.book).toMatchObject({ chargedCents: 2020, feeCents: 89, transferredCents: 1164 + 727 });
      const done = await refund(rows[0], sellers[0]);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1188], reversals: [1164] });
      expect([...stripe.transfers.values()].map((t) => [t.amount, t.amount_reversed])).toEqual([[1164, 1164], [727, 0]]);
      // The line was charged $12.43 of the cart's $20.20 and $11.88 comes back.
      expect((await refundNotices(buyer.builderId))[0]).toContain('so $0.55 of what you paid does not come back.');
      // Then the other line: the cart is refunded whole and higglehaven ends at nothing or a cent either way of it.
      expect((await refund(rows[1], sellers[1])).response.status).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1188, 743], reversals: [1164, 727] });
      expect(Math.abs(stripe.platformCents())).toBeLessThanOrEqual(1);
    });
  });
});

describe('with the model off a refund is what it is today (#5811)', () => {
  it('a cart line paid by card under the payment choice alone: 99% of the net price back, the buyer told the card charge as stored', async () => {
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { instanceIds, sellers } = await world('off', [{ bank: 2000 }, { bank: 750 }]);
    const buyer = await signupBuilder('bprf-buyer-off');
    await withStripe(async (stripe) => {
      for (const instanceId of instanceIds) expect((await post('/basket', buyer, { instanceId })).response.status).toBe(201);
      const started = await post('/basket/checkout', buyer, { paymentMethod: 'card' });
      await finalizeSucceededPaymentIntent(env, stripe.pay(started.body.paymentIntentId));
      const row = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? AND basket_line_no = 1').bind(started.body.basketOrderId).first();
      expect(row.seller_share_units).toBeNull();
      const done = await refund(row, sellers[0]);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(stripe.refunds[0].amount).toBe(Math.round(row.total_cents * 0.99));
      expect((await refundNotices(buyer.builderId))[0]).toContain(`so $${(row.card_charge_cents / 100).toFixed(2)} of what you paid does not come back.`);
    });
  });
});

// #5817: the way back. If the switch is turned off again, an order that was made under the model is still an order of the model:
// its row holds its own shares, and the refund reads the row, not the switch.
describe('an order made under the model, refunded after the switch is off again (#5817)', () => {
  it('$20.00 by bank, paid $20.70 by card, then the model is switched off: the same $19.80 goes back, the same $19.40 is pulled back, nothing is left', async () => {
    modelOn();
    const { host, instanceIds: [instanceId], sellers: [seller] } = await world('back', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-back');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card' });
      expect(stripe.book).toMatchObject({ chargedCents: 2070, feeCents: 90, transferredCents: 1940 });

      env.BANK_PRICE_MODEL_ENABLED = 'false';
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [1940] });
      expect(stripe.platformCents()).toBe(0);
      expect(await higglesOf(host.builderId)).toEqual({ cents: 0, units: 0 });
      expect(await refundNotices(buyer.builderId)).toEqual([
        expect.stringMatching(/\$19\.80 is on its way back.*so \$0\.90 of what you paid does not come back\.$/),
      ]);
      // My purchases still shows it as an order of the model, with what the card was charged.
      const mine = await api('/purchases/mine', buyer.session());
      expect(mine.body.purchases.find((p) => p.purchaseId === purchase.purchase_id)).toMatchObject({ priceModel: true, chargedCents: 2070 });
    });
  });

  it('the same order paid $20.00 by bank, then the model is switched off: $19.80 goes back and higglehaven ends 4 cents up, as with the switch on', async () => {
    modelOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('backbank', [{ bank: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-backbank');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'bank' });
      env.BANK_PRICE_MODEL_ENABLED = 'false';
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [1940] });
      expect(stripe.platformCents()).toBe(4);
    });
  });
});

describe('a held sale priced by the model (#5811)', () => {
  const heldOn = () => { modelOn(); env.HELD_SALES_ENABLED = 'true'; };
  const ledger = (purchaseId) => env.DB.prepare('SELECT state, amount_cents FROM held_seller_shares WHERE purchase_id = ?').bind(purchaseId).first();
  const completePayouts = (seller) => env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_bprf_late', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();

  it('refunded while its share is still held: $19.80 goes back from higglehaven\'s own charge, nothing was sent so nothing is pulled back, and the share never goes', async () => {
    heldOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('held', [{ bank: 2000, payouts: false }]);
    const buyer = await signupBuilder('bprf-buyer-held');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'card' });
      expect(purchase).toMatchObject({ total_cents: 2000, commission_cents: 60, card_charge_cents: 70 });
      expect(await ledger(purchase.purchase_id)).toEqual({ state: 'held', amount_cents: 1940 });
      expect(stripe.book).toMatchObject({ chargedCents: 2070, feeCents: 90, transferredCents: 0 });
      const done = await refund(purchase, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [1980], reversals: [] });
      expect((await ledger(purchase.purchase_id)).state).toBe('voided');
      expect(stripe.platformCents()).toBe(0);
      expect((await refundNotices(buyer.builderId))[0]).toContain('so $0.90 of what you paid does not come back.');
      // The seller finishes payouts afterwards: there is nothing to send.
      await completePayouts(seller);
      await transferHeldShares(env, env.DB, seller.sellerId);
      expect(stripe.book.transferredCents).toBe(0);
    });
  });

  it('refunded after its late Transfer: the Transfer carried the cents the carry decided (48 then 49), and the 49 sent is what is pulled back', async () => {
    heldOn();
    const { instanceIds: [instanceId], sellers: [seller] } = await world('late', [{ bank: 50, payouts: false }]);
    const first = await signupBuilder('bprf-buyer-late-1');
    const second = await signupBuilder('bprf-buyer-late-2');
    await withStripe(async (stripe) => {
      // By card: a held sale is not offered by bank.
      const a = await bought(stripe, instanceId, first, { paymentMethod: 'card' });
      const b = await bought(stripe, instanceId, second, { paymentMethod: 'card' });
      expect([(await ledger(a.purchase_id)).amount_cents, (await ledger(b.purchase_id)).amount_cents]).toEqual([48, 49]);
      await completePayouts(seller);
      await transferHeldShares(env, env.DB, seller.sellerId);
      expect([...stripe.transfers.values()].map((t) => [t.transfer_group, t.amount])).toEqual([[`held-${a.purchase_id}`, 48], [`held-${b.purchase_id}`, 49]]);
      const done = await refund(b, seller);
      expect(done.response.status, JSON.stringify(done.body)).toBe(200);
      // 99% of 50 cents is 49.5, sent as 50: at this size the buyer gets the whole price back.
      expect(sentBack(stripe)).toEqual({ refunds: [50], reversals: [49] });
      expect([...stripe.transfers.values()].map((t) => t.amount_reversed)).toEqual([0, 49]);
      expect(await carryOf(seller.sellerId)).toBe(500_000);
    });
  });
});

describe('a bank payment returned after it arrived, for an order priced by the model (#5811)', () => {
  // The event Stripe sends for a returned bank payment, as its test mode sent it (#5393).
  async function postReturn(paymentIntentId, amountCents) {
    const dispute = { id: `dp_bprf_${paymentIntentId}`, object: 'dispute', payment_intent: paymentIntentId, charge: 'py_bprf', amount: amountCents, status: 'lost', reason: 'debit_not_authorized', balance_transactions: [{ amount: -amountCents, fee: 1500, reporting_category: 'dispute' }] };
    const rawBody = JSON.stringify({ id: `evt_bprf_${paymentIntentId}`, type: 'charge.dispute.funds_withdrawn', created: Math.floor(Date.now() / 1000), data: { object: dispute } });
    const ts = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
    const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody });
  }

  it('a price typed in the world, $20.00, paid $19.31 by bank: the $18.73 sent is taken back from the seller, the carry it left with it, and no refund is sent', async () => {
    modelOn();
    env.STRIPE_WEBHOOK_SECRET = 'whsec_bprf';
    const { host, instanceIds: [instanceId], sellers: [seller] } = await world('ret', [{ world: 2000 }]);
    const buyer = await signupBuilder('bprf-buyer-ret');
    await withStripe(async (stripe) => {
      const purchase = await bought(stripe, instanceId, buyer, { paymentMethod: 'bank' });
      expect(purchase).toMatchObject({ total_cents: 1931, commission_cents: 58, card_charge_cents: 0, payment_method: 'bank' });
      expect(stripe.book).toMatchObject({ chargedCents: 1931, feeCents: 15, transferredCents: 1873 });
      expect(await carryOf(seller.sellerId)).toBe(70_000);
      expect((await higglesOf(host.builderId)).cents * 1_000_000 + (await higglesOf(host.builderId)).units).toBe(19_310_000); // 1% of $19.31, exactly

      expect((await postReturn(purchase.payment_intent_id, 1931)).status).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [], reversals: [1873] }); // the bank already took the buyer's money back
      expect([...stripe.transfers.values()][0].reversals[0].metadata.bankReturnFor).toBe(purchase.purchase_id);
      expect(await env.DB.prepare('SELECT * FROM bank_returns WHERE purchase_id = ?').bind(purchase.purchase_id).first()).toMatchObject({
        returned_cents: 1931, seller_share_cents: 1873, recovered_cents: 1873, recovery_state: 'recovered', dispute_fee_cents: 1500,
      });
      expect((await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first()).refunded_at).toBeTruthy();
      expect(await carryOf(seller.sellerId)).toBe(0);
      expect(await higglesOf(host.builderId)).toEqual({ cents: 0, units: 0 });
      // The same event delivered again moves nothing more.
      expect((await postReturn(purchase.payment_intent_id, 1931)).status).toBe(200);
      expect(sentBack(stripe)).toEqual({ refunds: [], reversals: [1873] });
      expect(await carryOf(seller.sellerId)).toBe(0);
    });
  });
});
