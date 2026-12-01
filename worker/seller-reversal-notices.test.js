import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupSeller } from './test-helpers.js';

// #3072: every path that reverses a sale reduced the seller's earnings but
// only the hosting builder was told. Own file (own D1/worker isolate), same
// reasoning as stripe-webhook.test.js.
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret';
  adminSession = (await signupAdmin('seller-notice-admin')).session;
});

afterAll(() => {
  env.STRIPE_WEBHOOK_SECRET = undefined;
});

async function postStripeWebhook(eventObject) {
  const rawBody = JSON.stringify(eventObject);
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`)));
  const hex = [...sig].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${hex}` },
    body: rawBody,
  });
}

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// A real-money-shaped purchase of a seller-owned product hosted on a
// separate builder's landlet. The seller also gets a builder row (the
// notice goes to the seller's builder, resolved via user_id).
async function createSellerPurchase(label, paymentIntentId) {
  const seller = await signupSeller(`${label}-seller`);
  const sellerBuilder = await api('/builders/me', seller.session());
  const host = await signupAdmin(`${label}-host`);
  const landletId = `${label}-landlet`;
  await api('/landlets', adminSession({
    method: 'POST', body: JSON.stringify({ landletId, name: label, areaM2: 1000, status: 'greenbelt' }),
  }));
  await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }));
  const created = await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({
      templateId: `${label}-template`, sellerId: seller.sellerId, name: `Product ${label}`, color: '#123456',
      dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 10000,
    }),
  }));
  expect(created.response.status).toBe(201);
  await api('/instances', host.session({
    method: 'POST',
    body: JSON.stringify({ instanceId: `${label}-instance`, landletId, templateId: `${label}-template`, x: 0, y: 0 }),
  }));
  const purchased = await api(`/instances/${label}-instance/purchase`, host.session({ method: 'POST' }));
  const { purchaseId } = purchased.body.purchase;
  await env.DB.prepare('UPDATE purchases SET payment_intent_id = ? WHERE purchase_id = ?')
    .bind(paymentIntentId, purchaseId).run();
  const row = await env.DB.prepare('SELECT total_cents, commission_cents, buyer_builder_id FROM purchases WHERE purchase_id = ?')
    .bind(purchaseId).first();
  return {
    seller, sellerBuilderId: sellerBuilder.body.builder.builderId, buyerBuilderId: row.buyer_builder_id, purchaseId,
    shareCents: row.total_cents - row.commission_cents, totalCents: row.total_cents,
  };
}

// In these fixtures the buyer is also the hosting builder, so their inbox
// holds the commission notices too; buyer-side tests filter to the refund copy.
async function buyerRefundNotices(builderId) {
  return (await sellerNotices(builderId)).filter((m) => /^(Your|Part of your) payment for/.test(m));
}

async function sellerNotices(builderId) {
  const { results } = await env.DB.prepare(
    "SELECT message FROM notifications WHERE builder_id = ? AND message NOT LIKE '%ready to ship%' ORDER BY created_at, notification_id",
  ).bind(builderId).all();
  return results.map((row) => row.message);
}

const chargeRefunded = (paymentIntentId, charge) => ({
  id: `evt_refund_${paymentIntentId}_${charge.amount_refunded}`,
  type: 'charge.refunded',
  data: { object: { payment_intent: paymentIntentId, ...charge } },
});
const dispute = (type, paymentIntentId, created) => ({
  id: `evt_${type}_${created}`, type, created, data: { object: { id: 'dp_x', payment_intent: paymentIntentId } },
});

describe('The seller is told when a sale they earned is reversed (#3072)', () => {
  it('a full refund webhook notifies the seller once, not again on redelivery', async () => {
    const ctx = await createSellerPurchase('full', 'pi_notice_full');
    const event = chargeRefunded('pi_notice_full', { refunded: true, amount_refunded: ctx.totalCents });
    expect((await postStripeWebhook(event)).status).toBe(200);
    expect((await postStripeWebhook(event)).status).toBe(200);
    // #4498: the seller reads this from Orders, so a tap on the notice opens it.
    const { results: kinds } = await env.DB.prepare("SELECT kind FROM notifications WHERE builder_id = ? AND message NOT LIKE '%ready to ship%'").bind(ctx.sellerBuilderId).all();
    expect(kinds.map((row) => row.kind)).toEqual(['orders']);
    const notices = await sellerNotices(ctx.sellerBuilderId);
    expect(notices).toEqual([
      `A sale of "Product full" was refunded or disputed, so ${dollars(ctx.shareCents)} will no longer be part of your earnings from it.`,
    ]);
  });

  it('a partial refund notifies the seller of the reduction once per new refunded total', async () => {
    const ctx = await createSellerPurchase('partial', 'pi_notice_partial');
    const reduction = ctx.shareCents - Math.round((ctx.shareCents * (ctx.totalCents - 2000)) / ctx.totalCents);
    const event = chargeRefunded('pi_notice_partial', { refunded: false, amount_refunded: 2000 });
    expect((await postStripeWebhook(event)).status).toBe(200);
    expect((await postStripeWebhook(event)).status).toBe(200);
    expect(await sellerNotices(ctx.sellerBuilderId)).toEqual([
      `A sale of "Product partial" was partially refunded, so your earnings from it are reduced by ${dollars(reduction)}.`,
    ]);
  });

  it('a dispute withdrawal and its reinstatement each notify once', async () => {
    const ctx = await createSellerPurchase('dispute', 'pi_notice_dispute');
    await postStripeWebhook(dispute('charge.dispute.funds_withdrawn', 'pi_notice_dispute', 1000));
    await postStripeWebhook(dispute('charge.dispute.funds_withdrawn', 'pi_notice_dispute', 1000));
    await postStripeWebhook(dispute('charge.dispute.funds_reinstated', 'pi_notice_dispute', 2000));
    await postStripeWebhook(dispute('charge.dispute.funds_reinstated', 'pi_notice_dispute', 2000));
    expect(await sellerNotices(ctx.sellerBuilderId)).toEqual([
      `A dispute was opened over a sale of "Product dispute", so ${dollars(ctx.shareCents)} is held back from your earnings while it is decided. Open Orders to see it.`, // #4651
      `A dispute over a sale of "Product dispute" was resolved in your favor, so ${dollars(ctx.shareCents)} counts toward your earnings from it again.`,
    ]);
  });

  it('#4651: a dispute notice says when evidence is due, and the seller\'s order list carries the dispute', async () => {
    const ctx = await createSellerPurchase('disputedue', 'pi_notice_disputedue');
    const dueBy = Date.UTC(2026, 11, 3, 12) / 1000;
    const object = { id: 'dp_due', payment_intent: 'pi_notice_disputedue', reason: 'product_not_received', amount: ctx.totalCents, status: 'needs_response', evidence_details: { due_by: dueBy } };
    await postStripeWebhook({ id: 'evt_due', type: 'charge.dispute.funds_withdrawn', created: 1000, data: { object } });
    expect(await sellerNotices(ctx.sellerBuilderId)).toEqual([
      `A dispute was opened over a sale of "Product disputedue", so ${dollars(ctx.shareCents)} is held back from your earnings while it is decided. Evidence is due Dec 3, 2026. Open Orders to see it.`,
    ]);
    const orders = await api('/purchases?mine=seller', ctx.seller.session());
    const order = orders.body.purchases.find((p) => p.purchaseId === ctx.purchaseId);
    expect(order.dispute).toEqual({
      disputeId: 'dp_due', reason: 'product_not_received', amountCents: ctx.totalCents,
      evidenceDueBy: new Date(dueBy * 1000).toISOString(), outcome: 'open', evidenceSent: false, openedAt: expect.any(String),
    });
    // Won: the same dispute, reinstated.
    await postStripeWebhook({ id: 'evt_won', type: 'charge.dispute.funds_reinstated', created: 2000, data: { object: { ...object, status: 'won' } } });
    const after = await api('/purchases?mine=seller', ctx.seller.session());
    expect(after.body.purchases.find((p) => p.purchaseId === ctx.purchaseId).dispute.outcome).toBe('won');
    // The product's Sales list carries it too, and a purchase with no dispute reads null.
    const sales = await api(`/purchases?templateId=${encodeURIComponent('disputedue-template')}`, ctx.seller.session());
    expect(sales.body.purchases[0].dispute.disputeId).toBe('dp_due');
    expect(JSON.stringify(sales.body)).not.toMatch(/evidence_error|evidenceError/);
  });

  it('#4651: an order that was never disputed has dispute null', async () => {
    const ctx = await createSellerPurchase('nodispute', 'pi_notice_nodispute');
    const orders = await api('/purchases?mine=seller', ctx.seller.session());
    expect(orders.body.purchases.find((p) => p.purchaseId === ctx.purchaseId).dispute).toBeNull();
  });

  it('an in-app refund notifies the seller once', async () => {
    const ctx = await createSellerPurchase('inapp', 'pi_notice_inapp');
    await env.DB.prepare('UPDATE purchases SET payment_intent_id = NULL WHERE purchase_id = ?').bind(ctx.purchaseId).run();
    const refunded = await api(`/purchases/${ctx.purchaseId}/refund`, ctx.seller.session({ method: 'POST' }));
    expect(refunded.response.status).toBe(200);
    const again = await api(`/purchases/${ctx.purchaseId}/refund`, ctx.seller.session({ method: 'POST' }));
    expect(again.response.status).toBe(409);
    const notices = await sellerNotices(ctx.sellerBuilderId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('"Product inapp" was refunded or disputed');
  });

  it('notifies nobody and still completes the reversal when the seller row is gone', async () => {
    const ctx = await createSellerPurchase('gone', 'pi_notice_gone');
    await env.DB.prepare('DELETE FROM sellers WHERE seller_id = ?').bind(ctx.seller.sellerId).run();
    const event = chargeRefunded('pi_notice_gone', { refunded: true, amount_refunded: ctx.totalCents });
    expect((await postStripeWebhook(event)).status).toBe(200);
    const row = await env.DB.prepare('SELECT refunded_at FROM purchases WHERE purchase_id = ?').bind(ctx.purchaseId).first();
    expect(row.refunded_at).not.toBeNull();
    expect(await sellerNotices(ctx.sellerBuilderId)).toEqual([]);
  });
});

// #1304: No silent loss -- the buyer whose money comes back is told too.
describe('The buyer is told when their payment is refunded (#1304)', () => {
  it('a full refund webhook notifies the buyer once, with the amount', async () => {
    const ctx = await createSellerPurchase('buyfull', 'pi_buyer_full');
    expect(ctx.buyerBuilderId).toBeTruthy();
    const event = chargeRefunded('pi_buyer_full', { refunded: true, amount_refunded: ctx.totalCents });
    await postStripeWebhook(event);
    await postStripeWebhook(event);
    expect(await buyerRefundNotices(ctx.buyerBuilderId)).toEqual([
      `Your payment for "Product buyfull" was refunded: ${dollars(ctx.totalCents)} is on its way back to your original payment method.`,
    ]);
  });

  it('a partial refund notifies the buyer of the newly refunded amount', async () => {
    const ctx = await createSellerPurchase('buypart', 'pi_buyer_part');
    await postStripeWebhook(chargeRefunded('pi_buyer_part', { refunded: false, amount_refunded: 2000 }));
    await postStripeWebhook(chargeRefunded('pi_buyer_part', { refunded: false, amount_refunded: 3000 }));
    expect(await buyerRefundNotices(ctx.buyerBuilderId)).toEqual([
      `Part of your payment for "Product buypart" was refunded: ${dollars(2000)} is on its way back to your original payment method.`,
      `Part of your payment for "Product buypart" was refunded: ${dollars(1000)} is on its way back to your original payment method.`,
    ]);
  });

  it('an in-app refund notifies the buyer once', async () => {
    const ctx = await createSellerPurchase('buyinapp', 'pi_buyer_inapp');
    await env.DB.prepare('UPDATE purchases SET payment_intent_id = NULL WHERE purchase_id = ?').bind(ctx.purchaseId).run();
    await api(`/purchases/${ctx.purchaseId}/refund`, ctx.seller.session({ method: 'POST' }));
    await api(`/purchases/${ctx.purchaseId}/refund`, ctx.seller.session({ method: 'POST' }));
    const notices = await buyerRefundNotices(ctx.buyerBuilderId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Your payment for "Product buyinapp" was refunded');
  });
});

// #4500: the hosting builder's own notices about the commission read in what happened to their higgles, not our
// bookkeeping words ("clawed back", "reinstated") and not a spaced ASCII double hyphen.
describe('The hosting builder reads commission notices in plain words (#4500)', () => {
  const commissionNotices = async (builderId) => (await sellerNotices(builderId))
    .filter((m) => /higgles\.$/.test(m) && !/^(Your|Part of your) payment for/.test(m));

  it('a partial refund, a won dispute and a full in-app refund each say what happened to the higgles', async () => {
    const partial = await createSellerPurchase('plain-partial', 'pi_plain_partial');
    await postStripeWebhook(chargeRefunded('pi_plain_partial', { refunded: false, amount_refunded: 2000 }));
    const partialNotice = (await commissionNotices(partial.buyerBuilderId)).at(-1);
    expect(partialNotice).toMatch(/^A sale of "Product plain-partial" was refunded in part, so \$[\d.]+ comes off your higgles\.$/);

    const disputed = await createSellerPurchase('plain-dispute', 'pi_plain_dispute');
    await postStripeWebhook(dispute('charge.dispute.funds_withdrawn', 'pi_plain_dispute', 1000));
    await postStripeWebhook(dispute('charge.dispute.funds_reinstated', 'pi_plain_dispute', 2000));
    const wonNotice = (await commissionNotices(disputed.buyerBuilderId)).at(-1);
    expect(wonNotice).toMatch(/^The dispute on "Product plain-dispute" went your way, so \$[\d.]+ is back in your higgles\.$/);

    const inApp = await createSellerPurchase('plain-inapp', 'pi_plain_inapp');
    await env.DB.prepare('UPDATE purchases SET payment_intent_id = NULL WHERE purchase_id = ?').bind(inApp.purchaseId).run();
    expect((await api(`/purchases/${inApp.purchaseId}/refund`, inApp.seller.session({ method: 'POST' }))).response.status).toBe(200);
    const fullNotice = (await commissionNotices(inApp.buyerBuilderId)).at(-1);
    expect(fullNotice).toMatch(/^A sale of "Product plain-inapp" was refunded, so \$[\d.]+ comes off your higgles\.$/);
    for (const notice of [partialNotice, wonNotice, fullNotice]) {
      expect(notice).not.toContain(' -- ');
      expect(notice).not.toMatch(/clawed|reinstated/);
    }
    // #4498: these are about the hosting builder's sales, read from Orders, so a tap on each opens it.
    for (const ctx of [partial, disputed, inApp]) {
      const { results } = await env.DB.prepare("SELECT kind FROM notifications WHERE builder_id = ? AND message LIKE '%higgles.'").bind(ctx.buyerBuilderId).all();
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((row) => row.kind === 'orders')).toBe(true);
    }
  });
});
