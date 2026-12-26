// #5815 (leaf 9 of #5795, slice a): the admin list of what Stripe really took on each payment beside what the price model reckoned.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { modelledFeeCents } from './lib/stripe-fees-admin.js';

let admin;
let person;
let buyerId;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('stripe-fees-admin');
  person = await signupBuilder('stripe-fees-person');
  buyerId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(person.email).first()).user_id;
});

async function order(id, { method = 'card', totalCents, feeCents, status = 'paid', paidAt = '2026-12-26T10:00:00.000Z' }) {
  await env.DB.prepare(`INSERT INTO basket_orders (basket_order_id, user_id, status, payment_method, total_cents, payment_intent_id, paid_at, stripe_fee_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, buyerId, status, method, totalCents, `pi_${id}`, paidAt, feeCents ?? null).run();
}

describe('what Stripe took beside what the model reckoned (#5815)', () => {
  it('the modelled figure is the card companies\' charge for a card and the bank\'s for a bank payment', () => {
    expect(modelledFeeCents('card', 2070)).toBe(90); // $20.70: 2.9% is 60 cents, and 30 fixed
    expect(modelledFeeCents('bank', 2000)).toBe(16); // $20.00: 0.8%
  });

  it('is refused to an ordinary person and to nobody signed in', async () => {
    expect((await api('/auth/admin-stripe-fees', person.session())).response.status).toBe(403);
    expect((await api('/auth/admin-stripe-fees')).response.status).toBeGreaterThanOrEqual(401);
  });

  it('answers empty before any fee is stored, and says so', async () => {
    const { response, body } = await api('/auth/admin-stripe-fees', admin.session());
    expect(response.status).toBe(200);
    expect(body.stripeFees.totals).toMatchObject({ orders: 0, stripeFeeCents: 0, modelledFeeCents: 0, differenceCents: 0 });
    expect(body.stripeFees.orders).toEqual([]);
  });

  it('lists each paid order with its real fee, the modelled one and the difference, and counts an order with no fee as not known', async () => {
    await order('sf-us-card', { totalCents: 2070, feeCents: 90, paidAt: '2026-12-26T10:00:00.000Z' }); // the model's own figure
    await order('sf-foreign-card', { totalCents: 2070, feeCents: 121, paidAt: '2026-12-26T11:00:00.000Z' }); // a card from abroad: 31 cents more
    await order('sf-bank', { method: 'bank', totalCents: 2000, feeCents: 16, paidAt: '2026-12-26T09:00:00.000Z' });
    await order('sf-no-fee', { totalCents: 1000, feeCents: null }); // finished before its fee was known
    await order('sf-unpaid', { totalCents: 1000, feeCents: 30, status: 'pending' }); // never finished: not a payment
    const { body } = await api('/auth/admin-stripe-fees', admin.session());
    const fees = body.stripeFees;
    expect(fees.orders.map((o) => o.basketOrderId)).toEqual(['sf-foreign-card', 'sf-us-card', 'sf-bank']); // newest first
    expect(fees.orders[0]).toMatchObject({ method: 'card', paidCents: 2070, stripeFeeCents: 121, modelledFeeCents: 90, differenceCents: 31 });
    expect(fees.orders[2]).toMatchObject({ method: 'bank', stripeFeeCents: 16, modelledFeeCents: 16, differenceCents: 0 });
    expect(fees.totals).toMatchObject({ orders: 3, stripeFeeCents: 227, modelledFeeCents: 196, differenceCents: 31, paidOrdersWithoutFee: 1 });
    expect(JSON.stringify(fees)).not.toContain(person.email); // no buyer in it
  });
});
