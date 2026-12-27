// #5142 (part of #5126): what a buyer reads about what they paid, on the receipt email. With the payment switch on an order's
// `total_cents` is the price net of the card companies' charge, so the one-product receipt has to add a card payment's charge
// back (the price in the world, as a cart's receipt does), and a bank payment says it was one and what it did not cost. With
// the switch off every receipt is as it was. Stripe and the mail provider are faked at the fetch boundary. Own file (own D1).
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';
import { basketReceiptMessage } from './lib/email-layout.js';

let seller;
let host;
let landletId;
let placedAt = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  const adminSession = (await signupAdmin('rph-admin')).session;
  seller = await signupSeller('rph-seller');
  host = await signupAdmin('rph-host');
  landletId = 'rph-landlet';
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_rph', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
    .bind(new Date().toISOString(), seller.sellerId).run();
});
afterEach(() => { delete env.PAYMENT_CHOICE_ENABLED; env.BASKET_CHECKOUT_ENABLED = undefined; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

async function product(tag, priceCents = 1000) {
  const templateId = `rph-template-${tag}`;
  const made = await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents, sellerId: seller.sellerId,
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  const instanceId = `rph-instance-${tag}`;
  placedAt += 2;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: placedAt % 12, y: Math.floor(placedAt / 12) * 2 }) }))).response.status).toBe(201);
  return { instanceId, templateId, name: `Thing ${tag}` };
}

// Runs `fn` with Stripe and the mail provider faked; every email sent is kept in `emails`.
const emails = [];
async function withProviders(fn) {
  const originalFetch = globalThis.fetch;
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  env.RESEND_API_KEY = 'test-resend-key';
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('api.resend.com')) {
      emails.push(JSON.parse(String(init?.body || '{}')));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    const path = url.split('/v1/')[1];
    calls.push({ path, method: init?.method || 'GET', body: new URLSearchParams(String(init?.body || '')) });
    // The buyer's own finalize call looks the payment up: `calls.intents` holds what Stripe would answer.
    const looked = (init?.method || 'GET') === 'GET' && path.startsWith('payment_intents/') ? calls.intents?.[path.split('/')[1].split('?')[0]] : null;
    if (looked) return new Response(JSON.stringify(looked), { status: 200, headers: { 'content-type': 'application/json' } });
    if (calls.refuseRefunds && path === 'refunds') return new Response(JSON.stringify({ error: { message: 'refused' } }), { status: 402, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ id: `obj_rph_${calls.length}_${crypto.randomUUID().slice(0, 8)}`, client_secret: 'cs_rph' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; env.RESEND_API_KEY = undefined; }
}
const metadataOf = (sent) => Object.fromEntries([...sent.entries()].filter(([key]) => key.startsWith('metadata[')).map(([key, value]) => [key.slice(9, -1), value]));
const intentFrom = (id, calls) => {
  const sent = calls.filter((c) => c.path === 'payment_intents' && c.method === 'POST').at(-1).body;
  return { id, client_secret: 'cs_rph', amount: Number(sent.get('amount')), latest_charge: 'ch_rph', metadata: metadataOf(sent) };
};
let eventCount = 0;
async function arrive(paymentIntent) {
  eventCount += 1;
  const rawBody = JSON.stringify({ id: `evt_rph_${eventCount}`, type: 'payment_intent.succeeded', created: Math.floor(Date.now() / 1000), data: { object: { ...paymentIntent, status: 'succeeded' } } });
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const response = await SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` }, body: rawBody,
  });
  expect(response.status).toBe(200);
}
// Buys one product and lets the payment arrive; answers the receipt's plain text.
async function receiptForOne(tag, paymentMethod) {
  const item = await product(tag);
  const buyer = await signupBuilder(`rph-buyer-${tag}`);
  emails.length = 0;
  await withProviders(async (calls) => {
    const started = await api(`/instances/${item.instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(paymentMethod ? { paymentMethod } : {}) }));
    expect(started.response.status, JSON.stringify(started.body)).toBe(200);
    const intent = intentFrom(started.body.paymentIntentId, calls);
    await arrive(intent);
    await arrive(intent); // Stripe delivers the same event again: the order is already there, and no second receipt goes out
  });
  const receipts = emails.filter((mail) => mail.subject === 'Your higglehaven order');
  expect(receipts, JSON.stringify(emails.map((m) => m.subject))).toHaveLength(1);
  expect(receipts[0].to).toHaveLength(1);
  expect(receipts[0].to[0]).toContain(`rph-buyer-${tag}`); // the buyer, nobody else
  return { text: receipts[0].text, item };
}
const SAVED_59 = 'Paid by bank. You saved $0.59, which is what the card companies would have charged on this payment.';

describe('the receipt for one product (#5142)', () => {
  // #4987 meant every one-product card purchase to send a receipt, but only the fallback writer for an orphaned sale did; this
  // is the ordinary purchase, which sent none until #5142.
  it('is sent once for an ordinary purchase, and with the payment switch off it reads the price and the code on a card statement', async () => {
    const { text, item } = await receiptForOne('off');
    expect(text).toContain(`${item.name} × 1 ($10.00)`);
    expect(text).toContain('Total paid: $10.00.');
    expect(text).toMatch(/Order [A-Z0-9]+\. The same code follows higglehaven on your card statement\./);
    expect(text).not.toContain('Paid by bank');
  });

  it('paid by card with the switch on says what the card was charged, not the price net of the card companies\' charge', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { text, item } = await receiptForOne('card', 'card');
    expect(text).toContain(`${item.name} × 1 ($10.00)`);
    expect(text).toContain('Total paid: $10.00.');
    expect(text).not.toContain('$9.41');
    expect(text).not.toContain('Paid by bank');
    expect(text).toContain('on your card statement');
  });

  it('paid by bank says so, says what it did not cost, and does not speak of a card statement', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const { text, item } = await receiptForOne('bank', 'bank');
    expect(text).toContain(`${item.name} × 1 ($9.41)`);
    expect(text).toContain('Total paid: $9.41.');
    expect(text).toContain(SAVED_59);
    expect(text).toMatch(/Order [A-Z0-9]+\.(\s|$)/);
    expect(text).not.toContain('card statement');
  });
});

describe('the receipt for a cart (#5142)', () => {
  it('paid by bank says so once, with the saving on the whole payment', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    env.BASKET_CHECKOUT_ENABLED = 'true';
    const items = [await product('cart-a'), await product('cart-b', 2500)];
    const buyer = await signupBuilder('rph-buyer-cart');
    for (const item of items) expect((await api('/basket', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId: item.instanceId }) }))).response.status).toBe(201);
    emails.length = 0;
    await withProviders(async (calls) => {
      const started = await api('/basket/checkout', buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'bank' }) }));
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      env.BASKET_CHECKOUT_ENABLED = 'true';
      await arrive(intentFrom(started.body.paymentIntentId, calls));
    });
    const receipts = emails.filter((mail) => mail.subject === 'Your higglehaven order');
    expect(receipts).toHaveLength(1);
    // $10.00 and $25.00: the card companies' charge on $35.00 is 102 + 30 = 132, so by bank it is $33.68.
    expect(receipts[0].text).toContain('Total paid: $33.68.');
    expect(receipts[0].text).toContain('Paid by bank. You saved $1.32, which is what the card companies would have charged on this payment.');
    expect(receipts[0].text).not.toContain('card statement');
  });
});

describe('the receipt\'s own words (#5142)', () => {
  const sections = [{ sellerName: 'Fern', lines: [{ name: 'Blue Chair', quantity: 1, totalCents: 941 }] }];
  it('a bank payment with nothing saved says only that it was paid by bank', () => {
    const { text } = basketReceiptMessage(sections, 941, 'AB12', 0, { method: 'bank', bankDiscountCents: 0 });
    expect(text).toContain('Paid by bank.');
    expect(text).not.toContain('You saved');
  });
  // #5813: an order priced by the bank-price model saved only the part of the card companies' charge that a card would have
  // added (the processing share in its price already went toward the rest), so its receipt says that; every other order's
  // receipt keeps the words it had.
  it('a bank payment of an order priced by the model names the saving as the part of the charge a card would have added', () => {
    const model = basketReceiptMessage(sections, 2000, null, 0, { method: 'bank', bankDiscountCents: 70, priceModel: true });
    expect(model.text).toContain("Paid by bank. You saved $0.70, the part of the card companies' charge that a card would have added to this payment.");
    expect(model.html).toContain('the part of the card companies');
    const before = basketReceiptMessage(sections, 941, null, 0, { method: 'bank', bankDiscountCents: 59 });
    expect(before.text).toContain(SAVED_59);
    expect(basketReceiptMessage(sections, 941, null, 0, { method: 'bank', bankDiscountCents: 59, priceModel: false }).text).toBe(before.text);
    // Nothing saved: the model has no more to say than "Paid by bank."
    expect(basketReceiptMessage(sections, 941, null, 0, { method: 'bank', bankDiscountCents: 0, priceModel: true }).text).not.toContain('You saved');
  });
  it('a card payment, and a receipt given no way of paying, read exactly alike', () => {
    expect(basketReceiptMessage(sections, 941, 'AB12', 0, { method: 'card', bankDiscountCents: 0 }).text).toBe(basketReceiptMessage(sections, 941, 'AB12').text);
  });
  // Second read of #5463: the buyer's own finalize call and Stripe's event can arrive together for one payment. One of them
  // writes the order; the other loses the write whole or finds the row. Either way one receipt.
  it('is sent once when the buyer\'s finalize call and Stripe\'s event arrive together', async () => {
    const item = await product('together');
    const buyer = await signupBuilder('rph-buyer-together');
    emails.length = 0;
    await withProviders(async (calls) => {
      const started = await api(`/instances/${item.instanceId}/purchase`, buyer.session({ method: 'POST', body: '{}' }));
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      const intent = intentFrom(started.body.paymentIntentId, calls);
      calls.intents = { [intent.id]: { ...intent, status: 'succeeded' } };
      const [, answered] = await Promise.all([
        arrive(intent),
        api('/purchases/finalize', buyer.session({ method: 'POST', body: JSON.stringify({ paymentIntentId: intent.id }) })),
      ]);
      expect([200, 201], JSON.stringify(answered.body)).toContain(answered.response.status);
      await arrive(intent);
    });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases WHERE template_id = ?').bind(item.templateId).first()).n).toBe(1);
    expect(emails.filter((mail) => mail.subject === 'Your higglehaven order')).toHaveLength(1);
  });

  // Second read of #5463: a bank payment that arrives for a seller stopped while it was on its way is refunded at once
  // (#5141). Its buyer is told of the refund; "Total paid" a moment before would be untrue by the time it is read.
  describe('a bank payment refunded the moment it arrives', () => {
    const stopSeller = async () => {
      const userId = (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first()).user_id;
      await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES (?, ?, ?, 'x', '2099-01-01T00:00:00Z')")
        .bind(`sus-rph-${crypto.randomUUID()}`, userId, userId).run();
      return () => env.DB.prepare('DELETE FROM account_suspensions WHERE user_id = ?').bind(userId).run();
    };
    async function bankArrivesForStoppedSeller(tag, { refuseRefunds = false } = {}) {
      env.PAYMENT_CHOICE_ENABLED = 'true';
      const item = await product(tag);
      const buyer = await signupBuilder(`rph-buyer-${tag}`);
      emails.length = 0;
      let lift;
      try {
        await withProviders(async (calls) => {
          const started = await api(`/instances/${item.instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({ paymentMethod: 'bank' }) }));
          expect(started.response.status, JSON.stringify(started.body)).toBe(200);
          const intent = intentFrom(started.body.paymentIntentId, calls);
          lift = await stopSeller();
          calls.refuseRefunds = refuseRefunds;
          await arrive(intent);
          await arrive(intent);
        });
      } finally { await lift?.(); }
      const order = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE template_id = ?').bind(item.templateId).first();
      return { receipts: emails.filter((mail) => mail.subject === 'Your higglehaven order'), order };
    }

    it('sends no receipt', async () => {
      const { receipts, order } = await bankArrivesForStoppedSeller('stopped');
      expect(order.refunded_at).toBeTruthy();
      expect(receipts).toHaveLength(0);
    });

    it('sends the receipt, once, when the refund could not be made and the order stands', async () => {
      const { receipts, order } = await bankArrivesForStoppedSeller('stands', { refuseRefunds: true });
      expect(order.refunded_at).toBeNull();
      expect(receipts).toHaveLength(1);
      expect(receipts[0].text).toContain('Paid by bank.');
    });
  });

  it('no receipt for a purchase that moved no money', async () => {
    const item = await product('free', 0);
    const buyer = await signupBuilder('rph-buyer-free');
    emails.length = 0;
    await withProviders(async () => {
      const taken = await api(`/instances/${item.instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) }));
      expect([200, 201]).toContain(taken.response.status);
    });
    expect(emails.filter((mail) => mail.subject === 'Your higglehaven order')).toEqual([]);
  });
  it('itemises sales tax before the total for a bank payment too', () => {
    const { text } = basketReceiptMessage(sections, 1040, null, 99, { method: 'bank', bankDiscountCents: 59 });
    expect(text.indexOf('Washington sales tax: $0.99.')).toBeLessThan(text.indexOf('Total paid: $10.40.'));
    expect(text).toContain(SAVED_59);
  });
});
