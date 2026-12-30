// #5924 (leaf 2, #5991): a cart paid from the buyer's own seller earnings, behind SELLER_SPEND_EARNINGS_ENABLED (off). The payment
// provider is the repo's own stateful fake (scripts/fake-stripe-lib.mjs) answered at the fetch boundary, so the debit really moves cents
// from the buyer's connected balance to the platform's and the sellers' Transfers really leave it. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { createFakeStripe } from '../scripts/fake-stripe-lib.mjs';
import { spendableAfterRules, spendableFor, MAX_SPEND_CENTS, SPEND_EARNINGS_CONSENT_VERSION } from './lib/seller-spend-earnings.js';
import { EARNINGS_SETTLE_AFTER_MS, EARNINGS_PENDING_LOGGED_AFTER_MS, settleEarningsOrder } from './lib/earnings-checkout.js';
import { sweepPendingBasketOrders, BASKET_HEAL_AFTER_MS } from './lib/basket-sweeps.js';
import { NEW_SELLER_PAYOUT_CAP_CENTS } from './lib/payout-dispute-guard.js';

const SWITCHES = ['SALES_TAX_ENABLED', 'BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SELLER_SPEND_EARNINGS_ENABLED', 'DISPUTE_COST_TO_SELLER_ENABLED', 'STRIPE_SECRET_KEY', 'RESEND_API_KEY'];
let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('earn-admin')).session;
});
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const name of SWITCHES) delete env[name];
});

// The provider, faked. `lose.debitAnswers`: that many debits are MADE and their answer lost (a 500 comes back in its place).
let providers = 0;
function provider() {
  const fake = createFakeStripe({ firstId: 1000 * (providers += 1) }); // every test shares one database: ids must not repeat
  const lose = { debitAnswers: 0, lists: 0 };
  const emails = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) { emails.push(JSON.parse(String(init.body || '{}'))); return new Response('{}', { status: 200 }); }
    if (url.includes('webgis.dor.wa.gov')) return new Response('LocationCode=1726 Rate=0.1055 ResultCode=2', { status: 200 }); // the state's rate service
    if (!url.startsWith('https://api.stripe.com/v1/')) return originalFetch(input, init);
    const path = url.slice('https://api.stripe.com/v1/'.length);
    const method = init.method || 'GET';
    const headers = init.headers || {};
    const [status, body] = fake.handle({ method, path, body: String(init.body || ''), idempotencyKey: headers['idempotency-key'] || null, stripeAccount: headers['stripe-account'] || null });
    if (method === 'POST' && path === 'charges' && lose.debitAnswers > 0) { lose.debitAnswers -= 1; return new Response('{}', { status: 500 }); }
    if (method === 'GET' && path.startsWith('charges?') && lose.lists > 0) { lose.lists -= 1; return new Response('{}', { status: 500 }); }
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  const sent = (pathStart, method = 'POST') => fake.state.calls.filter((c) => c.method === method && c.path.startsWith(pathStart));
  return { fake, lose, sent, emails };
}
const on = () => { for (const name of ['BASKET_CHECKOUT_ENABLED', 'PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'SELLER_SPEND_EARNINGS_ENABLED']) env[name] = 'true'; };

// A seller with one digital product whose bank price is `bankCents`, placed on a host's lándlet, and a buyer who is a seller too, with a
// finished payout account `acct_buyer_<tag>`, the product in their cart, and (unless told otherwise) consent on record.
let n = 0;
async function world({ bankCents = [2000], consent = true, buyerAccount = true, physical = false } = {}) {
  const tag = `e${n += 1}`;
  on(); // products are priced under the model
  const host = await signupBuilder(`earn-host-${tag}`);
  const seller = await signupSeller(`earn-seller-${tag}`);
  const buyer = await signupSeller(`earn-buyer-${tag}`);
  const landletId = `earn-lot-${tag}`;
  await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(`acct_seller_${tag}`, new Date().toISOString(), seller.sellerId).run();
  const instanceIds = [];
  for (const [i, cents] of bankCents.entries()) {
    const templateId = `earn-t${i}-${tag}`;
    const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: `Thing ${i} ${tag}`, ...(physical ? {} : { category: 'avatar' }), color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceTyped: 'bank', bankPriceCents: cents, sellerId: seller.sellerId,
    }) }));
    expect(made.response.status, JSON.stringify(made.body)).toBe(201);
    const instanceId = `earn-i${i}-${tag}`;
    expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: i, y: 0 }) }))).response.status).toBe(201);
    expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId }) }))).response.status).toBe(201);
    instanceIds.push(instanceId);
  }
  const account = `acct_buyer_${tag}`;
  if (buyerAccount) {
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(account, new Date().toISOString(), buyer.sellerId).run();
  }
  const buyerRow = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(buyer.sellerId).first();
  if (consent && buyerAccount) {
    await env.DB.prepare('INSERT INTO seller_spend_consents (user_id, seller_id, stripe_account_id, wording_version) VALUES (?, ?, ?, ?)')
      .bind(buyerRow.user_id, buyer.sellerId, account, SPEND_EARNINGS_CONSENT_VERSION).run();
  }
  return { tag, host, seller, buyer, buyerRow, account, sellerAccount: `acct_seller_${tag}`, instanceIds };
}
const pay = (who, body = {}) => api('/basket/checkout', who.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'earnings', ...body }) }));
const payWays = (who) => api('/basket/pay-ways', who.session({ method: 'POST', body: '{}' }));
const spend = (who, options = {}) => api('/sellers/me/spend-earnings', who.session(options));
const ordersOf = async (userId) => (await env.DB.prepare('SELECT * FROM basket_orders WHERE user_id = ? ORDER BY created_at').bind(userId).all()).results;
const purchasesOf = async (basketOrderId) => (await env.DB.prepare('SELECT * FROM purchases WHERE basket_order_id = ? ORDER BY basket_line_no').bind(basketOrderId).all()).results;
const cartOf = async (userId) => (await env.DB.prepare('SELECT instance_id FROM basket_lines WHERE user_id = ?').bind(userId).all()).results;

describe('what may be spent (the arithmetic)', () => {
  it('is what a payout could send, less what is owed, and at most the ceiling', () => {
    expect(spendableAfterRules({ guard: { sendableCents: 3000, newSeller: false } })).toBe(3000);
    expect(spendableAfterRules({ guard: { sendableCents: 3000, newSeller: false }, owedCents: 1500 })).toBe(1500);
    expect(spendableAfterRules({ guard: { sendableCents: 1000, newSeller: false }, owedCents: 1500 })).toBe(0);
    expect(spendableAfterRules({ guard: { sendableCents: MAX_SPEND_CENTS * 3, newSeller: false } })).toBe(MAX_SPEND_CENTS);
    expect(spendableAfterRules({ guard: { sendableCents: -5, newSeller: false } })).toBe(0);
  });

  it('counts what a new seller already spent today against the new-seller cap, so several carts take out no more than one payout could', () => {
    const guard = { sendableCents: NEW_SELLER_PAYOUT_CAP_CENTS, newSeller: true };
    expect(spendableAfterRules({ guard })).toBe(NEW_SELLER_PAYOUT_CAP_CENTS);
    expect(spendableAfterRules({ guard, spentTodayCents: 15000 })).toBe(NEW_SELLER_PAYOUT_CAP_CENTS - 15000);
    expect(spendableAfterRules({ guard, spentTodayCents: NEW_SELLER_PAYOUT_CAP_CENTS + 1 })).toBe(0);
    // A seller who is not new is not capped by what they spent.
    expect(spendableAfterRules({ guard: { sendableCents: 50000, newSeller: false }, spentTodayCents: 40000 })).toBe(50000);
  });
});

describe('with the switch off', () => {
  it('the route is closed, consent is refused, a cart cannot be paid from earnings, and the provider is asked nothing', async () => {
    const w = await world();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    delete env.SELLER_SPEND_EARNINGS_ENABLED;
    expect((await spend(w.buyer)).body).toEqual({ available: false, closed: true });
    expect((await spend(w.buyer, { method: 'POST', body: JSON.stringify({ agree: true, version: SPEND_EARNINGS_CONSENT_VERSION }) })).response.status).toBe(404);
    const refused = await pay(w.buyer);
    expect(refused.response.status).toBe(400);
    expect(refused.body.error).toBe('paymentMethod must be card or bank');
    expect((await payWays(w.buyer)).body.earnings).toBeUndefined();
    expect(await ordersOf(w.buyerRow.user_id)).toEqual([]);
    expect(fake.state.accountDebits).toEqual([]);
    expect(fake.state.calls.filter((c) => c.stripeAccount === w.account)).toEqual([]);
  });
});

describe('what a seller can spend, and consent', () => {
  it('says the balance and what can be spent, and keeps consent with its date', async () => {
    const w = await world({ consent: false });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const before = await spend(w.buyer);
    expect(before.body).toEqual({ available: true, balanceCents: 3000, spendableCents: 3000, maxCents: MAX_SPEND_CENTS, consentVersion: SPEND_EARNINGS_CONSENT_VERSION, consentedAt: null });
    // No consent: the cart is refused with its own code, and nothing is debited.
    const refused = await pay(w.buyer);
    expect(refused.response.status).toBe(409);
    expect(refused.body.code).toBe('earnings_consent_needed');
    expect(fake.state.accountDebits).toEqual([]);
    // An older wording is refused; the current one is kept, and agreeing again keeps the first date.
    expect((await spend(w.buyer, { method: 'POST', body: JSON.stringify({ agree: true, version: SPEND_EARNINGS_CONSENT_VERSION - 1 }) })).response.status).toBe(409);
    expect((await spend(w.buyer, { method: 'POST', body: JSON.stringify({ version: SPEND_EARNINGS_CONSENT_VERSION }) })).response.status).toBe(400);
    const agreed = await spend(w.buyer, { method: 'POST', body: JSON.stringify({ agree: true, version: SPEND_EARNINGS_CONSENT_VERSION }) });
    expect(agreed.response.status).toBe(200);
    expect(agreed.body.consentedAt).toMatch(/^20\d\d-/);
    const again = await spend(w.buyer, { method: 'POST', body: JSON.stringify({ agree: true, version: SPEND_EARNINGS_CONSENT_VERSION }) });
    expect(again.body.consentedAt).toBe(agreed.body.consentedAt);
    expect((await spend(w.buyer)).body.consentedAt).toBe(agreed.body.consentedAt);
    // It is the person's own record: their data export carries it.
    const exported = await api('/auth/export-data', w.buyer.session());
    expect(exported.body.commerce.spendEarningsConsent).toEqual({ wordingVersion: SPEND_EARNINGS_CONSENT_VERSION, consentedAt: agreed.body.consentedAt });
    const row = await env.DB.prepare('SELECT * FROM seller_spend_consents WHERE user_id = ?').bind(w.buyerRow.user_id).first();
    expect(row).toMatchObject({ seller_id: w.buyer.sellerId, stripe_account_id: w.account, wording_version: SPEND_EARNINGS_CONSENT_VERSION });
  });

  it('keeps back a dispute fee still owed, and is nothing for an account whose payout set-up is not finished or that is suspended', async () => {
    const w = await world();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    await env.DB.prepare("INSERT INTO seller_debts (dispute_id, seller_id, purchase_id, fee_cents, collected_cents) VALUES ('dp_earn_1', ?, 'p-x', 1500, 400)").bind(w.buyer.sellerId).run();
    expect((await spendableFor(env, env.DB, w.buyerRow)).spendableCents).toBe(3000 - 1100);
    await env.DB.prepare("UPDATE seller_debts SET state = 'collected', collected_cents = 1500 WHERE dispute_id = 'dp_earn_1'").run();
    expect((await spendableFor(env, env.DB, w.buyerRow)).spendableCents).toBe(3000);

    const unfinished = await world({ buyerAccount: false });
    expect((await spend(unfinished.buyer)).body).toMatchObject({ available: false, reason: 'Finish setting up payouts first. Your earnings can be spent once they are.' });
    expect((await pay(unfinished.buyer)).body.code).toBe('earnings_consent_needed'); // no account, so no consent could be given

    await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES ('sus-earn-1', ?, ?, 'test', '2999-01-01T00:00:00.000Z')").bind(w.buyerRow.user_id, w.buyerRow.user_id).run();
    expect((await spendableFor(env, env.DB, w.buyerRow))).toEqual({ available: false, reason: 'Paying from earnings is paused for this account.' });
  });

  it('holds back card sales inside the dispute window when that guard is on, exactly as a payout does', async () => {
    const w = await world();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    // A card sale of the buyer's own, two days old, whose share to them was $19.40.
    await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, payment_method, created_at) VALUES (?, 'i', 't', NULL, ?, 'x', 2000, 1, 2000, 60, 20, 20, 'card', ?)`)
      .bind(`earn-held-${w.tag}`, w.buyer.sellerId, new Date(Date.now() - 2 * 86400000).toISOString()).run();
    expect((await spendableFor(env, env.DB, w.buyerRow)).spendableCents).toBe(3000);
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true';
    expect((await spendableFor(env, env.DB, w.buyerRow)).spendableCents).toBe(3000 - 1940);
  });
});

describe('paying a cart from earnings', () => {
  it('the worked example: $30.00 earned, a $20.00 bank-price product', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, sent, emails } = provider();
    fake.state.accountBalances[w.account] = 3000;
    fake.state.accountBalances[w.sellerAccount] = 0;
    const platformBefore = fake.state.balance.available;

    const ways = await payWays(w.buyer);
    expect(ways.body.earnings).toEqual({ offered: true, totalCents: 2000, taxCents: 0, spendableCents: 3000, consentNeeded: false, consentVersion: SPEND_EARNINGS_CONSENT_VERSION });
    expect(ways.body.bank.totalCents).toBe(2000);

    const paid = await pay(w.buyer);
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body).toMatchObject({ requiresPayment: false, paidFromEarnings: true, totalCents: 2000 });
    expect(paid.body.purchases).toHaveLength(1);
    expect(paid.body.clientSecret).toBeUndefined();

    // One debit for the order's total, from the buyer's own account, carrying the order's id; no PaymentIntent was made.
    expect(fake.state.accountDebits).toEqual([{ id: expect.stringMatching(/^py_/), account: w.account, amount: 2000, fee: 30 }]);
    expect(sent('payment_intents')).toEqual([]);
    const debitCall = sent('charges')[0];
    expect(debitCall.form).toMatchObject({ amount: '2000', currency: 'usd', source: w.account, transfer_group: paid.body.basketOrderId, metadata: { basketOrderId: paid.body.basketOrderId, paidFrom: 'earnings' } });
    expect(debitCall.idempotencyKey).toBe(`earnings-debit:${paid.body.basketOrderId}`);

    // Who has what, in cents. The buyer's balance: $30.00 -> $10.00. The product's seller: $19.40. The platform: +$20.00, -$0.30 the
    // provider's charge for the debit, and $19.40 sent on = $0.30 left, of which the builder's $0.20 is owed in higgles and $0.10 is its own.
    expect(fake.state.accountBalances[w.account]).toBe(1000);
    expect(fake.state.accountBalances[w.sellerAccount]).toBe(1940);
    expect(fake.state.balance.available - platformBefore).toBe(2000 - 30); // the fake does not take a Transfer off the platform's balance; it is asserted below
    const transfers = Object.values(fake.state.transfers);
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toMatchObject({ amount: 1940, destination: w.sellerAccount, transfer_group: paid.body.basketOrderId, source_transaction: null });

    // The order: priced as a bank payment, marked as paid from that account, paid; its line an ordinary order.
    const [order] = await ordersOf(w.buyerRow.user_id);
    expect(order).toMatchObject({ status: 'paid', payment_method: 'bank', total_cents: 2000, card_charge_cents: 0, earnings_account_id: w.account, payment_intent_id: fake.state.accountDebits[0].id });
    const [purchase] = await purchasesOf(order.basket_order_id);
    expect(purchase).toMatchObject({ total_cents: 2000, commission_cents: 60, payment_method: 'bank', card_charge_cents: 0, payment_intent_id: order.payment_intent_id, stripe_transfer_id: transfers[0].id, seller_id: w.seller.sellerId });
    const builder = await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?').bind(w.host.builderId).first();
    expect(builder.higgles_balance_cents).toBe(20);
    expect(await cartOf(w.buyerRow.user_id)).toEqual([]);

    // The receipt says where the money came from, and nothing of a card or a bank.
    const receipt = emails.find((mail) => mail.subject === 'Your higglehaven order');
    expect(receipt.text).toContain('You paid from your earnings on higglehaven.');
    expect(receipt.text).toContain('Total paid: $20.00.');
    expect(receipt.text).not.toMatch(/card statement|by bank|bank account/i);

    // What is left to spend is read from the provider again: $10.00.
    expect((await spend(w.buyer)).body.spendableCents).toBe(1000);
  });

  it('Washington sales tax is part of the debit and of nobody\'s share: the seller is still sent 97% of the bank price', async () => {
    const w = await world({ bankCents: [2000], physical: true });
    env.SALES_TAX_ENABLED = 'true';
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const shippingAddress = { name: 'Test Buyer', line1: '1 Pike Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };
    const ways = await api('/basket/pay-ways', w.buyer.session({ method: 'POST', body: JSON.stringify({ shippingAddress }) }));
    expect(ways.body.earnings).toMatchObject({ offered: true, totalCents: 2211, taxCents: 211 });
    const paid = await pay(w.buyer, { shippingAddress });
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.totalCents).toBe(2211); // $20.00 and 10.55% of it
    expect(fake.state.accountDebits).toEqual([expect.objectContaining({ amount: 2211 })]);
    expect(fake.state.accountBalances[w.account]).toBe(3000 - 2211);
    expect(Object.values(fake.state.transfers).map((transfer) => transfer.amount)).toEqual([1940]);
    const [purchase] = await purchasesOf(paid.body.basketOrderId);
    expect(purchase).toMatchObject({ total_cents: 2000, tax_cents: 211, commission_cents: 60 });
    expect(JSON.parse(purchase.shipping_address_json)).toMatchObject({ postalCode: '98101' });
  });

  it('refuses a cart that costs more than can be spent, in dollars, before anything is written or asked for', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 1500;
    expect((await payWays(w.buyer)).body.earnings).toMatchObject({ offered: false, totalCents: 2000, spendableCents: 1500 });
    const refused = await pay(w.buyer);
    expect(refused.response.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'earnings_short', totalCents: 2000, spendableCents: 1500, error: 'This cart costs $20.00, and $15.00 of your earnings can be spent right now. You were not charged.' });
    expect(await ordersOf(w.buyerRow.user_id)).toEqual([]);
    expect(fake.state.accountDebits).toEqual([]);
    expect(await cartOf(w.buyerRow.user_id)).toHaveLength(1);
  });

  it('a new seller\'s second cart of the day is held to what is left of the new-seller cap', async () => {
    const w = await world({ bankCents: [15000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 50000;
    env.DISPUTE_COST_TO_SELLER_ENABLED = 'true'; // the guard that knows a new seller
    expect((await spend(w.buyer)).body.spendableCents).toBe(NEW_SELLER_PAYOUT_CAP_CENTS);
    expect((await pay(w.buyer)).response.status).toBe(200);
    expect((await spend(w.buyer)).body.spendableCents).toBe(NEW_SELLER_PAYOUT_CAP_CENTS - 15000);
  });

  // #6016. The provider takes a debit the balance does not cover (test mode, 2026-12-29), so the faked one does too. `spentElsewhere`
  // empties the buyer's balance to `leftCents` in the moment between the app's read of it and the debit.
  const spentElsewhere = (fake, account, leftCents, also = () => {}) => {
    const realFetch = globalThis.fetch;
    let done = false;
    globalThis.fetch = async (input, init = {}) => {
      if (!done && String(typeof input === 'string' ? input : input.url).endsWith('/v1/charges') && init.method === 'POST') { done = true; fake.state.accountBalances[account] = leftCents; also(); }
      return realFetch(input, init);
    };
  };
  const logged = async (actionType, basketOrderId) => (await env.DB.prepare('SELECT detail_json FROM admin_action_log WHERE action_type = ? AND target_id = ?').bind(actionType, basketOrderId).all()).results.map((row) => JSON.parse(row.detail_json));

  it('a balance spent elsewhere between the read and the debit: the debit goes through, is given back whole, and the order is closed', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    fake.state.accountBalances[w.sellerAccount] = 0;
    const platformBefore = fake.state.balance.available;
    spentElsewhere(fake, w.account, 500); // a $25.00 payout left in between
    const refused = await pay(w.buyer);
    expect(refused.response.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'earnings_short', error: 'Your earnings did not cover this cart after all. What was taken has been put back in your balance.' });
    expect(JSON.stringify(refused.body)).not.toMatch(/insufficient|Stripe|connected account|negative/i);
    // The provider took the debit: the balance stood at -$15.00. It was sent back whole, so the buyer holds what the payout left.
    expect(fake.state.accountDebits).toEqual([expect.objectContaining({ account: w.account, amount: 2000, fee: 30 })]);
    const transfers = Object.values(fake.state.transfers);
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toMatchObject({ amount: 2000, destination: w.account, metadata: expect.objectContaining({ undoesDebit: fake.state.accountDebits[0].id, reason: 'earnings_overdrawn' }) });
    expect(fake.state.accountBalances[w.account]).toBe(500);
    expect(fake.state.accountBalances[w.sellerAccount]).toBe(0); // the product's seller is sent nothing
    expect(fake.state.balance.available - platformBefore).toBe(2000 - 30); // the fake does not take a Transfer off the platform's balance: higglehaven is out the 30 cents
    expect(sent('charges')).toHaveLength(1);
    const [order] = await ordersOf(w.buyerRow.user_id);
    expect(order).toMatchObject({ status: 'cancelled', payment_intent_id: fake.state.accountDebits[0].id });
    expect(await purchasesOf(order.basket_order_id)).toEqual([]);
    expect(await cartOf(w.buyerRow.user_id)).toHaveLength(1); // the cart is still theirs to pay another way
    expect(await logged('earnings_debit_given_back', order.basket_order_id)).toEqual([{ debitId: fake.state.accountDebits[0].id, amountCents: 2000, balanceAfterDebitCents: -1500 }]);
    // Nothing is left open: with the balance made good the same cart can be paid from earnings, once.
    fake.state.accountBalances[w.account] = 3000;
    const paid = await pay(w.buyer);
    expect(paid.response.status).toBe(200);
    expect(fake.state.accountDebits).toHaveLength(2);
    expect(fake.state.accountBalances[w.account]).toBe(1000);
  });

  it('a debit that leaves the balance at exactly nothing is not given back', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    spentElsewhere(fake, w.account, 2000);
    const paid = await pay(w.buyer);
    expect(paid.response.status).toBe(200);
    expect(fake.state.accountBalances[w.account]).toBe(0);
    expect(Object.values(fake.state.transfers).map((transfer) => transfer.destination)).toEqual([w.sellerAccount]);
  });

  it('when the balance cannot be read after the debit the order stays open, and the cron settles it by the same check', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const realFetch = globalThis.fetch;
    let down = false;
    globalThis.fetch = async (input, init = {}) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (down && url.endsWith('/v1/balance')) return new Response('{}', { status: 500 });
      const answer = await realFetch(input, init);
      if (url.endsWith('/v1/charges') && init.method === 'POST') { down = true; fake.state.accountBalances[w.account] = -1500; } // spent elsewhere, and the balance cannot be read
      return answer;
    };
    const unconfirmed = await pay(w.buyer);
    expect(unconfirmed.response.status).toBe(502);
    expect(unconfirmed.body.code).toBe('earnings_unconfirmed');
    const [open] = await ordersOf(w.buyerRow.user_id);
    expect(open).toMatchObject({ status: 'pending', payment_intent_id: fake.state.accountDebits[0].id });
    expect(Object.values(fake.state.transfers)).toEqual([]);
    // Still unreadable: the cron leaves it open (it throws inside the sweep, which counts nothing).
    await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS + 1000).catch(() => {});
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('pending');
    // Readable again, and below zero: given back, closed, once.
    down = false;
    const swept = await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS + 2000);
    expect(swept.healed).toBe(0);
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('cancelled');
    expect(Object.values(fake.state.transfers).map((transfer) => [transfer.amount, transfer.destination])).toEqual([[2000, w.account]]);
    expect(fake.state.accountBalances[w.account]).toBe(500);
    expect(await purchasesOf(open.basket_order_id)).toEqual([]);
    await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS + 3000);
    expect(Object.values(fake.state.transfers)).toHaveLength(1);
  });

  it('settling later never gives a debit back twice: one already given back is found at the provider and the order is only closed', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, lose } = provider();
    fake.state.accountBalances[w.account] = 3000;
    lose.debitAnswers = 2; // the debit is made, its answer lost twice: the order stays open
    expect((await pay(w.buyer)).response.status).toBe(502);
    const [open] = await ordersOf(w.buyerRow.user_id);
    const debitId = fake.state.accountDebits[0].id;
    // It was given back already (by a request whose own answer was lost), under a key that has since lapsed; the balance is below zero again for another reason.
    fake.handle({ method: 'POST', path: 'transfers', body: new URLSearchParams({ amount: '2000', currency: 'usd', destination: w.account, transfer_group: open.basket_order_id, 'metadata[undoesDebit]': debitId }).toString() });
    fake.state.accountBalances[w.account] = -700;
    const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(open.basket_order_id).first();
    expect(await settleEarningsOrder(env, order)).toBe('closed');
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('cancelled');
    expect(Object.values(fake.state.transfers)).toHaveLength(1); // not sent a second time
    expect(fake.state.accountBalances[w.account]).toBe(-700);
    expect(await purchasesOf(open.basket_order_id)).toEqual([]);
  });

  it('an order whose lines are already written is only ever finished, never given back, whatever the balance has become since', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    fake.state.accountBalances[w.sellerAccount] = 0;
    expect((await pay(w.buyer)).response.status).toBe(200);
    const [paid] = await ordersOf(w.buyerRow.user_id);
    expect(await purchasesOf(paid.basket_order_id)).toHaveLength(1);
    // Finishing stopped part-way: the line is written and its seller sent, the order not yet marked paid. Since then the buyer's balance has
    // gone below zero for another reason (a dispute on one of their own sales, say).
    await env.DB.prepare("UPDATE basket_orders SET status = 'pending' WHERE basket_order_id = ?").bind(paid.basket_order_id).run();
    fake.state.accountBalances[w.account] = -4000;
    const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(paid.basket_order_id).first();
    expect(await settleEarningsOrder(env, order)).toBe('paid');
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('paid');
    expect(Object.values(fake.state.transfers).map((transfer) => transfer.destination)).toEqual([w.sellerAccount]); // nothing was sent back to the buyer
    expect(fake.state.accountBalances[w.account]).toBe(-4000);
    expect(fake.state.accountBalances[w.sellerAccount]).toBe(1940);
    expect(await logged('earnings_debit_given_back', paid.basket_order_id)).toEqual([]);
  });

  it('when the provider will not send an overdrawn debit back, the order is finished as paid and the admin log says the account is overdrawn', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    fake.state.accountBalances[w.sellerAccount] = 0;
    // The platform's own balance cannot cover the $20.00 back (it holds only the $19.70 the debit brought).
    spentElsewhere(fake, w.account, 500, () => { fake.state.balance.available = 0; fake.state.balance.pending = 0; });
    const paid = await pay(w.buyer);
    expect(paid.response.status).toBe(200);
    expect(paid.body).toMatchObject({ paidFromEarnings: true, totalCents: 2000 });
    const [order] = await ordersOf(w.buyerRow.user_id);
    expect(order.status).toBe('paid');
    expect(fake.state.accountBalances[w.account]).toBe(-1500);
    expect(await logged('earnings_overdrawn_kept', order.basket_order_id)).toEqual([{ debitId: fake.state.accountDebits[0].id, amountCents: 2000, balanceAfterDebitCents: -1500, why: 'balance_insufficient' }]);
    expect(await logged('earnings_debit_given_back', order.basket_order_id)).toEqual([]);
  });

  it('when the provider refuses the debit, closes the order, takes nothing, and says so in our words', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      if (String(typeof input === 'string' ? input : input.url).endsWith('/v1/charges') && init.method === 'POST') {
        return new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'account_invalid', message: 'This connected account cannot be debited.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    };
    const refused = await pay(w.buyer);
    expect(refused.response.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'payment_not_started', error: 'The payment from your earnings could not be made. You were not charged.' });
    expect(JSON.stringify(refused.body)).not.toMatch(/insufficient|Stripe|connected account/i);
    expect(sent('charges')).toEqual([]); // the refusal came from the provider's edge here; the fake was never reached
    const [order] = await ordersOf(w.buyerRow.user_id);
    expect(order.status).toBe('cancelled');
    expect(await purchasesOf(order.basket_order_id)).toEqual([]);
    expect(fake.state.accountBalances[w.account]).toBe(3000);
    expect(fake.state.accountDebits).toEqual([]);
    expect(await cartOf(w.buyerRow.user_id)).toHaveLength(1);
  });

  it('a lost answer is asked for once more under the same key and takes the money once', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, lose, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    lose.debitAnswers = 1;
    const paid = await pay(w.buyer);
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    expect(sent('charges')).toHaveLength(2);
    expect(new Set(sent('charges').map((c) => c.idempotencyKey)).size).toBe(1);
    expect(fake.state.accountDebits).toHaveLength(1);
    expect(fake.state.accountBalances[w.account]).toBe(1000);
    expect(await purchasesOf(paid.body.basketOrderId)).toHaveLength(1);
  });

  it('an answer lost twice leaves the order open; no cart can be paid meanwhile; the sweep finds the debit and finishes the order', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, lose, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    lose.debitAnswers = 2;
    const unconfirmed = await pay(w.buyer);
    expect(unconfirmed.response.status).toBe(502);
    expect(unconfirmed.body.code).toBe('earnings_unconfirmed');
    expect(unconfirmed.body.error).toMatch(/will not be charged twice/);
    const [open] = await ordersOf(w.buyerRow.user_id);
    expect(open).toMatchObject({ status: 'pending', payment_intent_id: null, earnings_account_id: w.account });
    expect(fake.state.accountDebits).toHaveLength(1); // the money did move
    expect(await purchasesOf(open.basket_order_id)).toEqual([]);

    // The provider cannot be asked just now: every way of paying this account's cart is refused, and nothing is charged.
    lose.lists = 2;
    const busy = await pay(w.buyer);
    expect(busy.response.status).toBe(409);
    expect(busy.body.code).toBe('earnings_busy');
    const byCard = await api('/basket/checkout', w.buyer.session({ method: 'POST', body: '{}' }));
    expect(byCard.response.status).toBe(409);
    expect(byCard.body.code).toBe('earnings_busy');
    expect(sent('payment_intents')).toEqual([]);
    expect(sent('charges')).toHaveLength(2); // never asked for again

    // The cron: the debit is found by the order's id and the order is finished, once.
    const swept = await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS + 1000);
    expect(swept.healed).toBe(1);
    const [done] = await ordersOf(w.buyerRow.user_id);
    expect(done).toMatchObject({ status: 'paid', payment_intent_id: fake.state.accountDebits[0].id });
    expect(await purchasesOf(done.basket_order_id)).toHaveLength(1);
    expect(Object.values(fake.state.transfers)).toHaveLength(1);
    expect(await cartOf(w.buyerRow.user_id)).toEqual([]);
    expect((await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS + 2000)).healed).toBe(0);
    expect(fake.state.accountDebits).toHaveLength(1);
    expect(Object.values(fake.state.transfers)).toHaveLength(1);
  });

  it('a second try while an earlier payment is open finds it paid, finishes it, and charges nothing more', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake, lose } = provider();
    fake.state.accountBalances[w.account] = 3000;
    lose.debitAnswers = 2;
    expect((await pay(w.buyer)).response.status).toBe(502);
    const second = await pay(w.buyer);
    expect(second.response.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'earnings_already_paid', error: 'Your earlier payment from earnings went through, and your order is in My purchases. You were not charged again.' });
    expect(fake.state.accountDebits).toHaveLength(1);
    const [order] = await ordersOf(w.buyerRow.user_id);
    expect(order.status).toBe('paid');
    expect(await purchasesOf(order.basket_order_id)).toHaveLength(1);
  });

  it('an open order whose debit was never made is closed by the sweep once it is old, and never debited late', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    // An order left open by a request that died before the provider was asked.
    await env.DB.prepare(`INSERT INTO basket_orders (basket_order_id, user_id, buyer_builder_id, total_cents, payment_method, earnings_account_id) VALUES (?, ?, NULL, 2000, 'bank', ?)`)
      .bind(`bko_dead_${w.tag}`, w.buyerRow.user_id, w.account).run();
    // One open order per account: a second cannot begin beside it.
    const beside = await pay(w.buyer);
    expect(beside.response.status).toBe(409);
    expect(beside.body.code).toBe('earnings_busy');
    expect((await sweepPendingBasketOrders(env, Date.now() + BASKET_HEAL_AFTER_MS - 60000)).cancelled).toBe(0);
    expect((await sweepPendingBasketOrders(env, Date.now() + EARNINGS_SETTLE_AFTER_MS + 60000)).cancelled).toBe(1);
    expect(fake.state.accountDebits).toEqual([]);
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('cancelled');
    // And the account can pay again.
    expect((await pay(w.buyer)).response.status).toBe(200);
  });

  it('a debit that comes back still on its way is never closed under: the order waits, is logged after a day, and is finished when it goes through', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    // The provider answers the debit as pending (a guess about a thing it may do; the money has left the buyer's balance).
    const answering = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const response = await answering(input, init);
      const url = String(typeof input === 'string' ? input : input.url);
      if (!url.includes('/v1/charges') || !response.ok) return response;
      const body = await response.json();
      const pend = (charge) => (charge?.object === 'charge' && fake.state.charges[charge.id]?.status === 'pending' ? { ...charge, status: 'pending', paid: false } : charge);
      if (init.method === 'POST') { fake.state.charges[body.id].status = 'pending'; fake.state.charges[body.id].paid = false; }
      return new Response(JSON.stringify(body.data ? { ...body, data: body.data.map(pend) } : pend(body)), { status: 200 });
    };
    const unconfirmed = await pay(w.buyer);
    expect(unconfirmed.response.status).toBe(502);
    expect(unconfirmed.body.code).toBe('earnings_unconfirmed');
    const debitId = fake.state.accountDebits[0].id;
    let [order] = await ordersOf(w.buyerRow.user_id);
    expect(order).toMatchObject({ status: 'pending', payment_intent_id: debitId });

    // Old enough to be closed if there were no debit: it is not closed, and nothing is written for it.
    expect(await sweepPendingBasketOrders(env, Date.now() + EARNINGS_SETTLE_AFTER_MS + 60000)).toMatchObject({ healed: 0, cancelled: 0 });
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('pending');
    const logged = () => env.DB.prepare("SELECT COUNT(*) AS n FROM admin_action_log WHERE action_type = 'earnings_debit_still_pending' AND target_id = ?").bind(order.basket_order_id).first();
    expect((await logged()).n).toBe(0);
    // Past a day it is in the admin log, once.
    await sweepPendingBasketOrders(env, Date.now() + EARNINGS_PENDING_LOGGED_AFTER_MS + 60000);
    await sweepPendingBasketOrders(env, Date.now() + EARNINGS_PENDING_LOGGED_AFTER_MS + 120000);
    expect((await logged()).n).toBe(1);
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('pending');

    // It goes through: the next sweep finishes the order, however old.
    fake.state.charges[debitId].status = 'succeeded';
    fake.state.charges[debitId].paid = true;
    expect((await sweepPendingBasketOrders(env, Date.now() + EARNINGS_PENDING_LOGGED_AFTER_MS + 180000)).healed).toBe(1);
    [order] = await ordersOf(w.buyerRow.user_id);
    expect(order.status).toBe('paid');
    expect(await purchasesOf(order.basket_order_id)).toHaveLength(1);
    expect(fake.state.accountDebits).toHaveLength(1);
  });

  it('a debit that comes back failed closes the order once it is old, as no debit does', async () => {
    const w = await world({ bankCents: [2000] });
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    await env.DB.prepare(`INSERT INTO basket_orders (basket_order_id, user_id, buyer_builder_id, total_cents, payment_method, earnings_account_id, payment_intent_id) VALUES (?, ?, NULL, 2000, 'bank', ?, ?)`)
      .bind(`bko_failed_${w.tag}`, w.buyerRow.user_id, w.account, `py_failed_${w.tag}`).run();
    fake.state.charges[`py_failed_${w.tag}`] = { id: `py_failed_${w.tag}`, object: 'charge', amount: 2000, status: 'failed', paid: false, metadata: { basketOrderId: `bko_failed_${w.tag}` } };
    expect((await sweepPendingBasketOrders(env, Date.now() + EARNINGS_SETTLE_AFTER_MS + 60000)).cancelled).toBe(1);
    expect((await ordersOf(w.buyerRow.user_id))[0].status).toBe('cancelled');
  });

  it('one debit and one Transfer for the sellers; a refund of such an order goes back into the buyer\'s seller balance as a Transfer, once, never to a card or bank (leaf 3)', async () => {
    const w = await world({ bankCents: [2000, 500] });
    const { fake, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const paid = await pay(w.buyer);
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    expect(fake.state.accountDebits).toEqual([expect.objectContaining({ amount: 2500, fee: 38 })]);
    expect(fake.state.accountBalances[w.account]).toBe(500);
    const rows = await purchasesOf(paid.body.basketOrderId);
    expect(rows.map((r) => r.total_cents)).toEqual([2000, 500]);
    // Both lines are one seller's here: one Transfer for both, 97% of each.
    expect(Object.values(fake.state.transfers).map((t) => t.amount)).toEqual([1940 + 485]);

    const refund = await api(`/purchases/${rows[0].purchase_id}/refund`, w.seller.session({ method: 'POST' }));
    expect(refund.response.status, JSON.stringify(refund.body)).toBe(200);
    // Nothing goes to a card or bank: no provider refund at all. The buyer is sent the 99% of the price (#651) as a Transfer to their own
    // connected account, tagged with the line it is for, so their balance is what it was, less the 1% higglehaven keeps.
    expect(sent('refunds')).toEqual([]);
    const toBuyer = Object.values(fake.state.transfers).filter((t) => t.destination === w.account);
    expect(toBuyer).toEqual([expect.objectContaining({ amount: 1980, metadata: expect.objectContaining({ earningsRefundFor: rows[0].purchase_id }) })]);
    expect(fake.state.accountBalances[w.account]).toBe(500 + 1980);
    // The product's seller gives back their part of that line (its price less the 3%), as for any cart line.
    expect(sent('transfers/').filter((c) => c.path.endsWith('/reversals'))).toHaveLength(1);
    const after = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(rows[0].purchase_id).first();
    expect(after.refunded_at).not.toBeNull();
    // The buyer is told where it went, in words of ours.
    const notice = (await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND kind = 'purchases' ORDER BY rowid DESC LIMIT 1").bind(w.buyerRow.builder_id ?? (await env.DB.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(w.buyerRow.user_id).first()).builder_id).first()).message;
    expect(notice).toBe(`Your payment for "Thing 0 ${w.tag}" was refunded: $19.80 was sent back to your earnings on higglehaven.`);

    // Pressed again: nothing more goes anywhere.
    const again = await api(`/purchases/${rows[0].purchase_id}/refund`, w.seller.session({ method: 'POST' }));
    expect(again.response.status).toBe(409);
    expect(Object.values(fake.state.transfers).filter((t) => t.destination === w.account)).toHaveLength(1);
  });

  it('a line whose seller was closed before its Transfer is refunded whole into the buyer\'s seller balance, tax and all, with no card or bank touched (leaf 3)', async () => {
    const w = await world();
    const { fake, sent } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const paid = await pay(w.buyer);
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    const [row] = await purchasesOf(paid.body.basketOrderId);
    // The seller is closed after the payment and the line has no Transfer yet (as a Transfer that had not been made when they were stopped).
    await env.DB.prepare('UPDATE purchases SET stripe_transfer_id = NULL WHERE purchase_id = ?').bind(row.purchase_id).run();
    await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(row.seller_id, (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(row.seller_id).first()).user_id).run();
    const { transferSellerShares } = await import('./lib/basket-checkout.js');
    const { paymentFromDebit } = await import('./lib/earnings-checkout.js');
    const order = await env.DB.prepare('SELECT * FROM basket_orders WHERE basket_order_id = ?').bind(paid.body.basketOrderId).first();
    await transferSellerShares(env, order, paymentFromDebit({ id: order.payment_intent_id, amount: order.total_cents, metadata: {} }));
    expect(sent('refunds')).toEqual([]);
    const toBuyer = Object.values(fake.state.transfers).filter((t) => t.destination === w.account);
    expect(toBuyer).toEqual([expect.objectContaining({ amount: 2000, metadata: expect.objectContaining({ earningsRefundFor: row.purchase_id }) })]);
    expect(fake.state.accountBalances[w.account]).toBe(1000 + 2000);
    expect((await env.DB.prepare('SELECT refunded_at, refunded_amount_cents FROM purchases WHERE purchase_id = ?').bind(row.purchase_id).first())).toMatchObject({ refunded_amount_cents: 2000 });
  });

  it('a refund released for another try after its Transfer landed finds that Transfer and does not send a second one (leaf 3)', async () => {
    const w = await world();
    const { fake } = provider();
    fake.state.accountBalances[w.account] = 3000;
    const paid = await pay(w.buyer);
    expect(paid.response.status, JSON.stringify(paid.body)).toBe(200);
    const [row] = await purchasesOf(paid.body.basketOrderId);
    const { sendEarningsRefundOnce } = await import('./lib/earnings-refund.js');
    await sendEarningsRefundOnce(env, row, 1980);
    await sendEarningsRefundOnce(env, row, 1980); // the second call: found by the line's mark, not sent
    expect(Object.values(fake.state.transfers).filter((t) => t.destination === w.account)).toHaveLength(1);
  });
});
