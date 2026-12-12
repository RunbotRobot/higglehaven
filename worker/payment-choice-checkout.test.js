// #5139 (part of #5126), slice 3: where the way of paying is stored, and the card side of a one-product checkout. With
// PAYMENT_CHOICE_ENABLED off the PaymentIntent and the stored order are exactly what they were; with it on a card pays the
// price in the world, the platform keeps the commission plus the card companies' charge it pays on to Stripe, the seller's
// transfer is the price net of that charge less the commission, and the order records how it was paid. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';
import { finalizeSucceededPaymentIntent, paymentChoiceFromMetadata } from './lib/purchase-creation.js';

let seller;
let host;
let landletId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('pcc-admin')).session;
  seller = await signupSeller('pcc-seller');
  host = await signupAdmin('pcc-host');
  landletId = 'pcc-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_pcc', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});

async function product(tag, priceCents) {
  const templateId = `pcc-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `pcc-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}

// Starts a card payment for the product with Stripe faked at the fetch boundary, and hands back what was sent to Stripe
// (form fields) and what the payment sheet was told. `switchOn` sets PAYMENT_CHOICE_ENABLED for this one call.
async function startPayment(instanceId, buyer, paymentIntentId, switchOn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  if (switchOn) env.PAYMENT_CHOICE_ENABLED = 'true';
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
    const started = await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    return { sent, sheet: started.body };
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    delete env.PAYMENT_CHOICE_ENABLED;
  }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
const storedRow = (paymentIntentId) => env.DB.prepare(
  'SELECT total_cents, commission_cents, builder_share_cents, platform_share_cents, payment_method, card_charge_cents, bank_discount_cents FROM purchases WHERE payment_intent_id = ?',
).bind(paymentIntentId).first();

describe('a one-product card payment with the payment switch off (what is live)', () => {
  it('asks Stripe for exactly what it always did, and stores a card with nothing on top', async () => {
    const instanceId = await product('off', 1000);
    const buyer = await signupAdmin('pcc-buyer-off');
    const { sent, sheet } = await startPayment(instanceId, buyer, 'pi_pcc_off', false);
    expect(sent.get('amount')).toBe('1000');
    expect(sent.get('application_fee_amount')).toBe('20'); // the live 2%
    expect(sent.get('transfer_data[destination]')).toBe('acct_pcc');
    const metadata = metadataOf(sent);
    expect(metadata.totalCents).toBe('1000');
    expect(metadata.commissionCents).toBe('20');
    for (const key of ['paymentMethod', 'cardChargeCents', 'bankDiscountCents']) expect(key in metadata, key).toBe(false);
    expect(sheet.chargeCents).toBe(1000);

    const finalized = await finalizeSucceededPaymentIntent(env, { id: 'pi_pcc_off', status: 'succeeded', amount: 1000, metadata });
    const { purchase } = await finalized.json();
    expect(purchase).toMatchObject({ totalCents: 1000, commissionCents: 20, paymentMethod: 'card', cardChargeCents: 0, bankDiscountCents: 0, chargedCents: 1000 });
    expect(await storedRow('pi_pcc_off')).toEqual({
      total_cents: 1000, commission_cents: 20, builder_share_cents: 10, platform_share_cents: 10, payment_method: 'card', card_charge_cents: 0, bank_discount_cents: 0,
    });
    const mine = await api('/purchases/mine', buyer.session());
    expect(mine.body.purchases[0]).toMatchObject({ totalCents: 1000, chargedCents: 1000, cardChargeCents: 0, paymentMethod: 'card' });
  });
});

describe('a one-product card payment with the payment switch on (#5139)', () => {
  it('charges the price in the world, keeps the commission and the card charge, and sends the seller the rest', async () => {
    const instanceId = await product('on', 1000);
    const buyer = await signupAdmin('pcc-buyer-on');
    const { sent, sheet } = await startPayment(instanceId, buyer, 'pi_pcc_on', true);
    // $10.00 in the world: the card companies charge 59 cents, the shares are taken on $9.41, the commission is 28.
    expect(sent.get('amount')).toBe('1000');
    expect(sent.get('application_fee_amount')).toBe(String(28 + 59));
    expect(Number(sent.get('amount')) - Number(sent.get('application_fee_amount'))).toBe(913); // the seller's transfer
    const metadata = metadataOf(sent);
    expect(metadata).toMatchObject({
      totalCents: '941', commissionCents: '28', builderShareCents: '9', builderShareUnits: String(Math.floor((28 * 1_000_000) / 3)), platformShareCents: '19',
      paymentMethod: 'card', cardChargeCents: '59', bankDiscountCents: '0', unitPriceCents: '1000',
    });
    expect(sheet.chargeCents).toBe(1000); // the sheet shows the price, never a fee line

    const finalized = await finalizeSucceededPaymentIntent(env, { id: 'pi_pcc_on', status: 'succeeded', amount: 1000, metadata });
    const { purchase } = await finalized.json();
    expect(purchase).toMatchObject({
      unitPriceCents: 1000, totalCents: 941, commissionCents: 28, paymentMethod: 'card', cardChargeCents: 59, bankDiscountCents: 0, chargedCents: 1000,
    });
    expect(await storedRow('pi_pcc_on')).toEqual({
      total_cents: 941, commission_cents: 28, builder_share_cents: 9, platform_share_cents: 19, payment_method: 'card', card_charge_cents: 59, bank_discount_cents: 0,
    });
    // The buyer's order list shows what they paid, and the builder's sale notice names the same total.
    const mine = await api('/purchases/mine', buyer.session());
    expect(mine.response.status).toBe(200);
    expect(mine.body.purchases[0]).toMatchObject({ totalCents: 941, chargedCents: 1000, cardChargeCents: 59, paymentMethod: 'card', bankDiscountCents: 0 });
    const hostBuilder = (await api('/builders/me', host.session())).body.builder;
    const sold = await env.DB.prepare("SELECT message FROM notifications WHERE builder_id = ? AND message LIKE '%Thing on%sold%'").bind(hostBuilder.builderId).first();
    expect(sold.message).toContain('$10.00 total');
    // The seller's take, as every payout and earnings reader works it out, is what the transfer carried.
    const row = await storedRow('pi_pcc_on');
    expect(row.total_cents - row.commission_cents).toBe(913);
    expect(row.total_cents + row.card_charge_cents).toBe(1000);
  });

  it('finishes a payment that was started before the switch went on exactly as it was quoted', async () => {
    const instanceId = await product('inflight', 2000);
    const buyer = await signupAdmin('pcc-buyer-inflight');
    const { sent } = await startPayment(instanceId, buyer, 'pi_pcc_inflight', false);
    env.PAYMENT_CHOICE_ENABLED = 'true';
    try {
      await finalizeSucceededPaymentIntent(env, { id: 'pi_pcc_inflight', status: 'succeeded', amount: 2000, metadata: metadataOf(sent) });
    } finally { delete env.PAYMENT_CHOICE_ENABLED; }
    expect(await storedRow('pi_pcc_inflight')).toMatchObject({ total_cents: 2000, commission_cents: 40, payment_method: 'card', card_charge_cents: 0, bank_discount_cents: 0 });
  });
});

describe('reading how a payment was priced back from its metadata (#5139)', () => {
  it('reads a card with nothing on top from anything missing or malformed', () => {
    const card = { paymentMethod: 'card', cardChargeCents: 0, bankDiscountCents: 0 };
    expect(paymentChoiceFromMetadata({})).toEqual(card);
    expect(paymentChoiceFromMetadata(undefined)).toEqual(card);
    expect(paymentChoiceFromMetadata({ paymentMethod: 'cash', cardChargeCents: '-5', bankDiscountCents: '1.5' })).toEqual(card);
    expect(paymentChoiceFromMetadata({ paymentMethod: 'card', cardChargeCents: '59', bankDiscountCents: '0' })).toEqual({ ...card, cardChargeCents: 59 });
    expect(paymentChoiceFromMetadata({ paymentMethod: 'bank', cardChargeCents: '0', bankDiscountCents: '59' })).toEqual({ paymentMethod: 'bank', cardChargeCents: 0, bankDiscountCents: 59 });
  });
});
