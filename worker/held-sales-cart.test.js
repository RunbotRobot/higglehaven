// #5272 (held sales in the cart; design on the issue, 2026-12-24). With HELD_SALES_ENABLED on, a cart carries a product whose seller has
// not finished payout set-up: the cart is one charge on the platform as always, the ordinary sellers get their Transfer, and a held line
// gets a row in the held ledger with its order row and no Transfer until the late Transfer pays it once. The cart's own Transfer step
// and its retry never pay a held line; a refund of one voids its share or pulls the late Transfer back; a seller's held lines in one
// cart are counted together against their caps; and a cart with a held line is paid by card only. Switch off, nothing changes. Own D1.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';
import { transferSellerShares } from './lib/basket-checkout.js';
import { retryMissingBasketTransfers } from './lib/basket-sweeps.js';
import { transferHeldShares } from './lib/held-sales-transfer.js';
import { finalizeRefundReversal } from './lib/purchase-lifecycle.js';
import { getBasketOrder } from './lib/basket-orders.js';
import { HELD_CAP_MESSAGE, heldCartLinesRefused } from './lib/held-sales.js';
import { HELD_CAP_CENTS, HELD_CAP_SALES } from './lib/held-sales-state.js';

let adminSession;
let host;
const landletId = 'hsk-landlet';
let counter = 0;
let paymentCounter = 0; // payment ids are unique across the file, as Stripe's are

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('hsk-admin')).session;
  host = await signupAdmin('hsk-host');
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

async function paidSeller(label) {
  const seller = await signupSeller(label);
  // stripe_updated_at: read just now, so the purchase checks do not ask Stripe for the account again (the mock would not know it).
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?").bind(`acct_${label}`, new Date().toISOString(), seller.sellerId).run();
  return seller;
}
async function product(who, priceCents) {
  counter += 1;
  const templateId = `hsk-template-${counter}`;
  expect((await api('/catalog', who.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${counter}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: who.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hsk-instance-${counter}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: counter, y: 0 }) }))).response.status).toBe(201);
  return { instanceId, templateId, name: `Thing ${counter}` };
}

// Stripe at the fetch boundary, remembering what it was asked for and what it holds: refunds by payment, transfers and their reversals.
function mockStripe() {
  const calls = [];
  const transfers = new Map();
  const refunds = [];
  const originalFetch = globalThis.fetch;
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    const method = init?.method || 'GET';
    const form = new URLSearchParams(String(init?.body || ''));
    calls.push({ path, method, body: form });
    if (path === 'payment_intents' && method === 'POST') { paymentCounter += 1; return answer({ id: `pi_hsk_${paymentCounter}`, client_secret: 'cs', amount: Number(form.get('amount')), metadata: {} }); }
    if (path.startsWith('refunds?')) return answer({ data: refunds });
    if (path === 'refunds' && method === 'POST') { refunds.push({ id: `re_${calls.length}`, status: 'succeeded', amount: Number(form.get('amount')), metadata: { purchaseId: form.get('metadata[purchaseId]') } }); return answer(refunds.at(-1)); }
    if (path === 'transfers' && method === 'POST') {
      const transfer = { id: `tr_${calls.length}`, amount: Number(form.get('amount')), amount_reversed: 0, destination: form.get('destination'), transfer_group: form.get('transfer_group'), reversals: [] };
      transfers.set(transfer.id, transfer);
      return answer(transfer);
    }
    if (path.startsWith('transfers?')) {
      const group = new URLSearchParams(path.split('?')[1]).get('transfer_group');
      return answer({ data: [...transfers.values()].filter((t) => t.transfer_group === group) });
    }
    const one = path.match(/^transfers\/([^/?]+)(\/reversals)?/);
    if (one && transfers.has(one[1])) {
      const transfer = transfers.get(one[1]);
      if (one[2] && method === 'POST') {
        const reversal = { id: `trr_${calls.length}`, amount: Number(form.get('amount')), metadata: { purchaseId: form.get('metadata[purchaseId]') } };
        transfer.reversals.push(reversal);
        transfer.amount_reversed += reversal.amount;
        return answer(reversal);
      }
      return answer(one[2] ? { data: transfer.reversals } : transfer);
    }
    return answer({});
  };
  return { calls, transfers, refunds, posts: (path) => calls.filter((c) => c.method === 'POST' && c.path === path), restore() { globalThis.fetch = originalFetch; } };
}

// Run with the cart and held-sales switches on (and any others), Stripe mocked.
async function withSwitches(vars, run) {
  const set = { HELD_SALES_ENABLED: 'true', BASKET_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'test-stripe-key', ...vars };
  Object.assign(env, set);
  const stripe = mockStripe();
  try { return await run(stripe); } finally {
    stripe.restore();
    for (const key of Object.keys(set)) delete env[key];
    env.STRIPE_SECRET_KEY = undefined;
  }
}
const add = (who, instanceId) => api('/basket', who.session({ method: 'POST', body: JSON.stringify({ instanceId }) }));
const quote = (who) => api('/basket/quote', who.session());
const checkout = (who, body = {}) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify(body) }));
const heldRow = (id) => env.DB.prepare('SELECT * FROM held_seller_shares WHERE purchase_id = ?').bind(id).first();
const orderRow = (id) => env.DB.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(id).first();

// A paid cart of one buyer: each entry of `things` is { who, priceCents }. Returns the order's rows in line order.
async function paidCart(stripe, tag, things) {
  const buyer = await signupBuilder(`hsk-buyer-${tag}`);
  const made = [];
  for (const thing of things) {
    const p = await product(thing.who, thing.priceCents);
    made.push(p);
    expect((await add(buyer, p.instanceId)).response.status).toBe(201);
  }
  const started = await checkout(buyer);
  expect(started.response.status, JSON.stringify(started.body)).toBe(200);
  const pi = { id: started.body.paymentIntentId, status: 'succeeded', amount: started.body.totalCents, latest_charge: `ch_${tag}`, metadata: { basketOrderId: started.body.basketOrderId } };
  await finalizeSucceededPaymentIntent(env, pi);
  const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
  return { buyer, made, rows, pi, orderId: started.body.basketOrderId, charged: started.body.totalCents };
}

describe('a held product in the cart (#5272)', () => {
  it('with the switch off is the seller-not-ready line it always was', async () => {
    const seller = await signupSeller('hsk-off-seller');
    const { instanceId } = await product(seller, 1000);
    const buyer = await signupBuilder('hsk-off-buyer');
    expect((await add(buyer, instanceId)).response.status).toBe(201);
    env.BASKET_CHECKOUT_ENABLED = 'true';
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    try {
      const priced = (await quote(buyer)).body;
      expect(priced.payable).toBe(false);
      expect(priced.lines[0]).toMatchObject({ status: 'seller_not_ready' });
    } finally { delete env.BASKET_CHECKOUT_ENABLED; env.STRIPE_SECRET_KEY = undefined; }
  });

  it('is one charge: the ordinary seller is sent their part, the held line gets a ledger row and no Transfer', async () => {
    const heldSeller = await signupSeller('hsk-held-1');
    const ordinary = await paidSeller('hsk-paid-1');
    await withSwitches({}, async (stripe) => {
      const cart = await paidCart(stripe, 'one', [{ who: heldSeller, priceCents: 1000 }, { who: ordinary, priceCents: 2500 }]);
      expect(cart.charged).toBe(3500);
      expect(stripe.posts('payment_intents')).toHaveLength(1);
      expect(stripe.posts('payment_intents')[0].body.get('transfer_data[destination]')).toBeNull();
      const [heldLine, paidLine] = cart.rows;
      // The order's own lines say which was sold as held, and the ledger row is the held line's share: $10.00 less the 2% commission.
      const { lines } = await getBasketOrder(env, cart.orderId);
      expect(lines.map((line) => line.held)).toEqual([1, 0]);
      expect(await heldRow(heldLine.purchase_id)).toMatchObject({ seller_id: heldSeller.sellerId, amount_cents: 980, state: 'held' });
      expect(await heldRow(paidLine.purchase_id)).toBeNull();
      // One Transfer, to the ordinary seller, for their line alone.
      const sent = stripe.posts('transfers');
      expect(sent).toHaveLength(1);
      expect(sent[0].body.get('destination')).toBe('acct_hsk-paid-1');
      expect(sent[0].body.get('amount')).toBe('2450');
      expect((await orderRow(heldLine.purchase_id)).stripe_transfer_id).toBeNull();
      // The same payment arriving again writes nothing more and pays nobody again.
      await finalizeSucceededPaymentIntent(env, cart.pi);
      expect(stripe.posts('transfers')).toHaveLength(1);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM held_seller_shares WHERE seller_id = ?').bind(heldSeller.sellerId).first()).n).toBe(1);
    });
  });

  it('is never paid by the cart\'s own Transfer or its retry once the seller has a Stripe account, and is paid once by the late Transfer', async () => {
    const heldSeller = await signupSeller('hsk-held-2');
    const ordinary = await paidSeller('hsk-paid-2');
    await withSwitches({}, async (stripe) => {
      const cart = await paidCart(stripe, 'two', [{ who: heldSeller, priceCents: 1000 }, { who: ordinary, priceCents: 500 }]);
      const heldLine = cart.rows[0];
      expect(stripe.posts('transfers')).toHaveLength(1);
      // The seller starts set-up: an account exists, not yet complete. This is all the cart's Transfer step asks for.
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsk-held-2', stripe_onboarding_status = 'pending' WHERE seller_id = ?").bind(heldSeller.sellerId).run();
      const { order } = await getBasketOrder(env, cart.orderId);
      expect(await transferSellerShares(env, order, cart.pi)).toBeNull();
      expect((await retryMissingBasketTransfers(env, Date.now() + 3 * 86400000)).retried).toBe(0);
      expect(stripe.posts('transfers')).toHaveLength(1);
      // Set-up complete: the late Transfer pays the held line, once, from the balance (its own group, no source charge).
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(heldSeller.sellerId).run();
      await transferHeldShares(env, env.DB, heldSeller.sellerId);
      const late = stripe.posts('transfers').slice(1);
      expect(late).toHaveLength(1);
      expect(late[0].body.get('destination')).toBe('acct_hsk-held-2');
      expect(late[0].body.get('amount')).toBe('980');
      expect(late[0].body.get('transfer_group')).toBe(`held-${heldLine.purchase_id}`);
      expect(late[0].body.get('source_transaction')).toBeNull();
      expect((await heldRow(heldLine.purchase_id)).state).toBe('transferred');
      // And still nothing more from the cart's side, now that the line has a transfer id and the seller is complete.
      expect(await transferSellerShares(env, order, cart.pi)).toBeNull();
      await retryMissingBasketTransfers(env, Date.now() + 3 * 86400000);
      await transferHeldShares(env, env.DB, heldSeller.sellerId);
      expect(stripe.posts('transfers')).toHaveLength(2);
    });
  });

  it('one cart with a held line and an ordinary line of the same seller: the Transfer and its id are the ordinary line\'s alone', async () => {
    const seller = await signupSeller('hsk-mixed');
    const buyer = await signupBuilder('hsk-buyer-mixed');
    const first = await product(seller, 1000);
    const second = await product(seller, 600);
    await add(buyer, first.instanceId);
    await add(buyer, second.instanceId);
    await withSwitches({}, async (stripe) => {
      const started = await checkout(buyer);
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      // The case as it would arise: the seller's set-up completed between the two lines being priced, so the order holds one of each.
      await env.DB.prepare('UPDATE basket_order_lines SET held = 0 WHERE basket_order_id = ? AND line_no = 2').bind(started.body.basketOrderId).run();
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsk-mixed', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?").bind(new Date().toISOString(), seller.sellerId).run();
      await finalizeSucceededPaymentIntent(env, { id: started.body.paymentIntentId, status: 'succeeded', amount: started.body.totalCents, latest_charge: 'ch_mixed', metadata: { basketOrderId: started.body.basketOrderId } });
      const { results: rows } = await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(started.body.basketOrderId).all();
      const sent = stripe.posts('transfers');
      expect(sent).toHaveLength(1);
      expect(sent[0].body.get('amount')).toBe('588'); // the $6.00 line less its 2%, not both lines
      expect(rows[1].stripe_transfer_id).toBeTruthy();
      expect(rows[0].stripe_transfer_id).toBeNull(); // the held line carries no Transfer until its own late one
      expect((await heldRow(rows[0].purchase_id)).state).toBe('held');
      // The late Transfer then pays the held line, and a refund of it pulls back that Transfer, not the cart's.
      await transferHeldShares(env, env.DB, seller.sellerId);
      const late = [...stripe.transfers.values()].find((t) => t.transfer_group === `held-${rows[0].purchase_id}`);
      expect(late?.amount).toBe(980);
      await finalizeRefundReversal(env, await orderRow(rows[0].purchase_id));
      expect(late.reversals.map((r) => r.amount)).toEqual([980]);
      expect([...stripe.transfers.values()].find((t) => t.transfer_group === started.body.basketOrderId).reversals).toEqual([]);
    });
  });

  it('refunded while held: the buyer is refunded for the line, the share is voided, nothing is reversed and no Transfer ever goes', async () => {
    const heldSeller = await signupSeller('hsk-held-3');
    const ordinary = await paidSeller('hsk-paid-3');
    await withSwitches({}, async (stripe) => {
      const cart = await paidCart(stripe, 'three', [{ who: heldSeller, priceCents: 1000 }, { who: ordinary, priceCents: 500 }]);
      const heldLine = cart.rows[0];
      expect(await finalizeRefundReversal(env, await orderRow(heldLine.purchase_id))).toMatchObject({ refundCents: 990 });
      const refund = stripe.posts('refunds');
      expect(refund).toHaveLength(1);
      expect(refund[0].body.get('amount')).toBe('990');
      expect(refund[0].body.get('metadata[purchaseId]')).toBe(heldLine.purchase_id); // the cart line's own mark on the shared charge
      expect(refund[0].body.get('reverse_transfer')).toBeNull();
      expect(stripe.calls.some((c) => c.method === 'POST' && c.path.includes('/reversals'))).toBe(false);
      expect((await heldRow(heldLine.purchase_id)).state).toBe('voided');
      // The other line of the cart is untouched.
      expect((await orderRow(cart.rows[1].purchase_id)).refunded_at).toBeNull();
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsk-held-3', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(heldSeller.sellerId).run();
      await transferHeldShares(env, env.DB, heldSeller.sellerId);
      expect(stripe.posts('transfers')).toHaveLength(1); // only the ordinary seller's, from the day of the sale
    });
  });

  it('refunded after the late Transfer: the seller\'s part is pulled back out of that Transfer', async () => {
    const heldSeller = await signupSeller('hsk-held-4');
    await withSwitches({}, async (stripe) => {
      const cart = await paidCart(stripe, 'four', [{ who: heldSeller, priceCents: 1000 }]);
      const heldLine = cart.rows[0];
      expect(stripe.posts('transfers')).toHaveLength(0);
      await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsk-held-4', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(heldSeller.sellerId).run();
      await transferHeldShares(env, env.DB, heldSeller.sellerId);
      const [late] = [...stripe.transfers.values()];
      expect(late.amount).toBe(980);
      // The order row read before the Transfer was stored (a refund racing the sweep) still finds it, by its group.
      await finalizeRefundReversal(env, { ...(await orderRow(heldLine.purchase_id)), stripe_transfer_id: null });
      expect(stripe.posts('refunds')[0].body.get('amount')).toBe('990');
      expect(late.reversals).toEqual([{ id: late.reversals[0].id, amount: 980, metadata: { purchaseId: heldLine.purchase_id } }]);
    });
  });
});

describe('a seller\'s caps across one cart (#5272)', () => {
  it('counts the cart\'s held lines together: the first sale passes whatever its size, the next must fit', async () => {
    expect([...(await heldCartLinesRefused(env.DB, [
      { key: 'a', sellerId: 'nobody-1', shareCents: 40000 }, { key: 'b', sellerId: 'nobody-1', shareCents: 100 }, { key: 'c', sellerId: 'nobody-2', shareCents: 100 },
    ]))]).toEqual(['b']); // $400 is over the dollar cap but is a first sale; nothing fits after it; another seller is counted apart
    expect([...(await heldCartLinesRefused(env.DB, [
      { key: 'a', sellerId: 'nobody-3', shareCents: 10000 }, { key: 'b', sellerId: 'nobody-3', shareCents: 20000 }, { key: 'c', sellerId: 'nobody-3', shareCents: 1 },
    ]))]).toEqual(['c']); // $100 + $200 is the cap exactly; one more cent is not
    const many = Array.from({ length: HELD_CAP_SALES + 1 }, (_, i) => ({ key: `k${i}`, sellerId: 'nobody-4', shareCents: 100 }));
    expect([...(await heldCartLinesRefused(env.DB, many))]).toEqual([`k${HELD_CAP_SALES}`]);
    expect(HELD_CAP_CENTS).toBe(30000);
  });

  it('lists the line there is no room for as one that cannot be bought, and the checkout refuses the cart before any payment, naming it', async () => {
    const heldSeller = await signupSeller('hsk-cap-seller');
    const buyer = await signupBuilder('hsk-cap-buyer');
    const first = await product(heldSeller, 20000); // a share of $196.00
    const second = await product(heldSeller, 20000); // would make $392.00 held
    await add(buyer, first.instanceId);
    await add(buyer, second.instanceId);
    await withSwitches({}, async (stripe) => {
      const priced = (await quote(buyer)).body;
      expect(priced.payable).toBe(false);
      expect(priced.lines[0]).toMatchObject({ status: 'ok' });
      expect(priced.lines[1]).toMatchObject({ status: 'cannot_buy', code: 'held_cap_reached', message: HELD_CAP_MESSAGE });
      // The checkout prices the cart first and refuses one that is not payable, handing back the lines with the reason on the one at fault.
      const refused = await checkout(buyer);
      expect(refused.response.status).toBe(409);
      expect(refused.body.error).toBe('Some products in your cart cannot be bought right now. You were not charged.');
      expect(refused.body.lines[1]).toMatchObject({ instanceId: second.instanceId, code: 'held_cap_reached', message: HELD_CAP_MESSAGE });
      expect(stripe.posts('payment_intents')).toHaveLength(0);
      // With the second line taken out the cart is payable.
      expect((await api(`/basket/${second.instanceId}`, buyer.session({ method: 'DELETE' }))).response.status).toBe(200);
      expect((await quote(buyer)).body.payable).toBe(true);
    });
  });

  it('refuses a cart for a seller past the longest hold, like Buy does', async () => {
    const heldSeller = await signupSeller('hsk-old-seller');
    const buyer = await signupBuilder('hsk-old-buyer');
    const { instanceId } = await product(heldSeller, 1000);
    await add(buyer, instanceId);
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state, created_at) VALUES ('hsk-old-1', ?, 500, 'held', ?)")
      .bind(heldSeller.sellerId, new Date(Date.now() - 45 * 86400000).toISOString()).run();
    await withSwitches({ HELD_MAX_DAYS: '30' }, async (stripe) => {
      expect((await quote(buyer)).body.lines[0]).toMatchObject({ status: 'cannot_buy', code: 'held_cap_reached' });
      expect((await checkout(buyer)).response.status).toBe(409);
      expect(stripe.posts('payment_intents')).toHaveLength(0);
    });
    await withSwitches({}, async () => { expect((await quote(buyer)).body.payable).toBe(true); });
  });
});

describe('a cart with a held line is paid by card only (#5272)', () => {
  it('is not offered paying by bank, and a bank checkout is refused with nothing charged', async () => {
    const heldSeller = await signupSeller('hsk-bank-seller');
    const ordinary = await paidSeller('hsk-bank-paid');
    const buyer = await signupBuilder('hsk-bank-buyer');
    const other = await signupBuilder('hsk-bank-other');
    const heldThing = await product(heldSeller, 3000);
    const paidThing = await product(ordinary, 3000);
    await add(buyer, heldThing.instanceId);
    await add(buyer, paidThing.instanceId);
    await add(other, paidThing.instanceId);
    await withSwitches({ PAYMENT_CHOICE_ENABLED: 'true' }, async (stripe) => {
      const ways = await api('/basket/pay-ways', buyer.session({ method: 'POST', body: JSON.stringify({}) }));
      expect(ways.response.status, JSON.stringify(ways.body)).toBe(200);
      expect(ways.body.bank.offered).toBe(false);
      const refused = await checkout(buyer, { paymentMethod: 'bank' });
      expect(refused.response.status).toBe(400);
      expect(refused.body.code).toBe('bank_not_offered');
      expect(stripe.posts('payment_intents')).toHaveLength(0);
      // The same cart by card is fine, and a cart with no held line is still offered the bank.
      expect((await checkout(buyer, { paymentMethod: 'card' })).response.status).toBe(200);
      const plain = await api('/basket/pay-ways', other.session({ method: 'POST', body: JSON.stringify({}) }));
      expect(plain.body.bank.offered).toBe(true);
    });
  });
});
