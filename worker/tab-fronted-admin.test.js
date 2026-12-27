// #5815 (leaf 9 of #5795, the last slice): the owner's list of tab sales whose seller has been paid and whose shopper has not, and the float
// the safe-payout figure keeps back while tabs are on under the price model. Rows are written directly: what writes them for real is tested
// in worker/tab-front.test.js and worker/tab-under-model.test.js. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder } from './test-helpers.js';
import { ADMIN_FRONTED_TABS_SHOWN, TAB_NOT_EXPECTED_DAYS, frontedTabsOverview } from './lib/tab-fronted-admin.js';
import { computeSafePayout, safePayoutCents, tabFloatCents } from './lib/payout-safe-amount.js';
import { TAB_FLOAT_CENTS } from './lib/tab-model.js';

let admin;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('tfa-admin');
});
const SWITCHES = ['PAYMENT_CHOICE_ENABLED', 'BANK_PRICE_MODEL_ENABLED', 'TAB_PURCHASES_ENABLED'];
afterEach(() => { for (const name of SWITCHES) delete env[name]; });
const bothOn = () => { for (const name of SWITCHES) env[name] = 'true'; };

const NOW = new Date('2027-03-01T12:00:00.000Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

// One order row as a tab sale leaves it: its bank price, the commission its seller's carry decided, the builder's exact 1%.
async function order(id, { bank, commission, tax = 0, at, buyer = 'tfa-u1', transfer = 'tr_x', paymentIntent = null, refundedAt = null, tabId = 'tfa-tab', attempts = 0 }) {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO basket_orders (basket_order_id, user_id, status, total_cents, tab_id, tab_transfer_attempts) VALUES (?, ?, 'paid', ?, ?, ?)")
      .bind(`o-${id}`, buyer, bank + tax, tabId, attempts),
    env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents, commission_cents,
        builder_share_cents, platform_share_cents, builder_share_units, tax_cents, created_at, buyer_user_id, product_name, seller_name,
        stripe_transfer_id, payment_intent_id, refunded_at, tab_id, basket_order_id, basket_line_no)
      VALUES (?, 'i', 't', NULL, ?, 1, ?, ?, 0, 0, ?, ?, ?, ?, ?, 'Penny Nails', ?, ?, ?, ?, ?, 1)`)
      .bind(`basket:o-${id}:1`, bank, bank, commission, bank * 10_000, tax, at, buyer, `Nail ${id}`, transfer, paymentIntent, refundedAt, tabId, `o-${id}`),
  ]);
}

describe('the float in the safe-payout figure (#5815)', () => {
  it('is kept back only while tabs are on under the price model, and is $20.00', () => {
    expect(TAB_FLOAT_CENTS).toBe(2000);
    expect(tabFloatCents(env)).toBe(0);
    expect(tabFloatCents(null)).toBe(0);
    env.TAB_PURCHASES_ENABLED = 'true';
    expect(tabFloatCents(env)).toBe(0); // tabs as first built pay the seller when the tab is collected: nothing is out
    env.BANK_PRICE_MODEL_ENABLED = 'true';
    expect(tabFloatCents(env)).toBe(0); // the model is on only with the choice of how to pay
    env.PAYMENT_CHOICE_ENABLED = 'true';
    expect(tabFloatCents(env)).toBe(2000);
    delete env.TAB_PURCHASES_ENABLED;
    expect(tabFloatCents(env)).toBe(0);
  });
  it('comes off the figure with what is owed, held and cushioned, and never takes it below zero', () => {
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000, heldCents: 12000, floatCents: 2000 }))
      .toMatchObject({ known: true, safeCents: 51000, floatCents: 2000 });
    expect(safePayoutCents({ availableCents: 100000, owedCents: 30000, cushionCents: 5000 })).toMatchObject({ safeCents: 65000, floatCents: 0 });
    expect(safePayoutCents({ availableCents: 1500, owedCents: 0, cushionCents: 0, floatCents: 2000 }).safeCents).toBe(0);
    expect(safePayoutCents({ availableCents: null, owedCents: 0, cushionCents: 0, floatCents: 2000 })).toEqual({ known: false, safeCents: 0 });
  });
  it('the figure from the database and GET /api/payouts carry it when the switches are on, and nothing when they are off', async () => {
    const off = await computeSafePayout(env.DB, 500000, NOW, env);
    expect(off).toMatchObject({ known: true, floatCents: 0 });
    expect((await computeSafePayout(env.DB, 500000, NOW)).safeCents).toBe(off.safeCents); // a caller that passes no env keeps nothing back
    bothOn();
    const on = await computeSafePayout(env.DB, 500000, NOW, env);
    expect(on).toMatchObject({ known: true, floatCents: 2000, safeCents: off.safeCents - 2000 });
    // The route: Stripe is not configured here, so the balance is not known and nothing is kept or offered.
    const { response, body } = await api('/payouts', admin.session());
    expect(response.status).toBe(200);
    expect(body.payout).toMatchObject({ known: false, safeCents: 0, tabFloatCents: null });
  });
});

describe('GET /api/auth/admin-fronted-tabs (#5815)', () => {
  it('is for a full admin only, and reads as nothing out before any tab sale', async () => {
    expect((await api('/auth/admin-fronted-tabs')).response.status).toBe(401);
    const stranger = await signupBuilder('tfa-stranger');
    expect((await api('/auth/admin-fronted-tabs', stranger.session())).response.status).toBe(403);
    const { response, body } = await api('/auth/admin-fronted-tabs', admin.session());
    expect(response.status).toBe(200);
    expect(body.frontedTabs).toMatchObject({
      enabled: false, floatCents: 2000, sellerCapCents: 500, notExpectedAfterDays: 30, shown: 0, orders: [], sellers: [],
      totals: { orders: 0, shoppers: 0, owedByShoppersCents: 0, sentToSellersCents: 0, waitingForTransferCents: 0, creditedToBuildersUnits: 0, notExpected: { orders: 0, sentToSellersCents: 0 } },
    });
    bothOn();
    expect((await api('/auth/admin-fronted-tabs', admin.session())).body.frontedTabs.enabled).toBe(true);
  });

  it('counts what is out, sets apart what is older than 30 days, and leaves out a collected, a refunded and an ordinary order', async () => {
    expect(TAB_NOT_EXPECTED_DAYS).toBe(30);
    await order('new', { bank: 10, commission: 1, tax: 1, at: daysAgo(2) }); // 9 cents sent
    await order('old', { bank: 18, commission: 1, at: daysAgo(31), buyer: 'tfa-u2' }); // 17 cents sent, past the 30 days
    await order('edge', { bank: 5, commission: 0, at: daysAgo(29.9), buyer: 'tfa-u2' }); // 5 sent, not yet past them
    await order('waiting', { bank: 12, commission: 1, at: daysAgo(40), transfer: null, attempts: 2 }); // Stripe refused it twice: nothing is out for it
    await order('tiny', { bank: 1, commission: 1, at: daysAgo(1), transfer: null }); // under a cent, in the seller's carry: nothing to send
    await order('collected', { bank: 15, commission: 1, at: daysAgo(50), paymentIntent: 'pi_collected' });
    await order('refunded', { bank: 16, commission: 1, at: daysAgo(3), refundedAt: daysAgo(1) });
    await order('ordinary', { bank: 2000, commission: 60, at: daysAgo(3), paymentIntent: 'pi_ordinary', tabId: null });
    await env.DB.prepare('INSERT INTO builders (builder_id, label) VALUES (?, ?)').bind('tfa-sb', 'Penny Nails').run();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO sellers (seller_id, label, tab_fronted_units) VALUES (?, ?, ?)').bind('tfa-s1', 'Penny Nails', 43_650_000),
      env.DB.prepare('INSERT INTO sellers (seller_id, label, tab_fronted_units) VALUES (?, ?, ?)').bind('tfa-s2', 'Nothing Out', 0),
    ]);

    const fronted = await frontedTabsOverview(env, env.DB, NOW);
    expect(fronted.totals).toEqual({
      orders: 5, shoppers: 2,
      owedByShoppersCents: 47, bankPriceCents: 46, taxCents: 1,
      sentToSellersCents: 9 + 17 + 5,
      waitingForTransferCents: 11, // the 12-cent order's 11; the 1-cent order owes its seller no whole cent
      creditedToBuildersUnits: 460_000, // 1% of 46 cents, exact
      notExpected: { orders: 2, owedByShoppersCents: 30, sentToSellersCents: 17, creditedToBuildersUnits: 300_000 },
    });
    expect(fronted.sellers).toEqual([{ sellerId: 'tfa-s1', sellerName: 'Penny Nails', frontedUnits: 43_650_000 }]);
    expect(fronted.orders.map((o) => o.purchaseId)).toEqual(['basket:o-tiny:1', 'basket:o-new:1', 'basket:o-edge:1', 'basket:o-old:1', 'basket:o-waiting:1']);
    expect(fronted.orders[1]).toEqual({
      purchaseId: 'basket:o-new:1', createdAt: daysAgo(2), productName: 'Nail new', sellerName: 'Penny Nails',
      bankPriceCents: 10, taxCents: 1, sellerCents: 9, transferred: true, transferAttempts: 0, notExpected: false,
    });
    expect(fronted.orders[4]).toMatchObject({ sellerCents: 11, transferred: false, transferAttempts: 2, notExpected: true });
    expect(fronted.orders[2]).toMatchObject({ notExpected: false });
    expect(fronted.orders[3]).toMatchObject({ notExpected: true });

    // The route answers the same reading (its clock is now, so only what does not depend on the day is compared).
    const { body } = await api('/auth/admin-fronted-tabs', admin.session());
    expect(body.frontedTabs.totals).toMatchObject({ orders: 5, shoppers: 2, owedByShoppersCents: 47, sentToSellersCents: 31, waitingForTransferCents: 11 });
  });

  it('a date SQLite wrote in its own shape is aged the same way, and the list stops at what it shows while the totals count everything', async () => {
    const sqliteShape = daysAgo(45).slice(0, 19).replace('T', ' ');
    await order('sqlite-old', { bank: 3, commission: 0, at: sqliteShape, buyer: 'tfa-u3' });
    const before = await frontedTabsOverview(env, env.DB, NOW);
    expect(before.totals.notExpected.orders).toBe(3);
    const extra = ADMIN_FRONTED_TABS_SHOWN; // more than the list shows
    for (let i = 0; i < extra; i += 1) await order(`many-${i}`, { bank: 2, commission: 0, at: daysAgo(0.5), buyer: 'tfa-u4' });
    const after = await frontedTabsOverview(env, env.DB, NOW);
    expect(after.totals.orders).toBe(before.totals.orders + extra);
    expect(after.totals.sentToSellersCents).toBe(before.totals.sentToSellersCents + 2 * extra);
    expect(after.shown).toBe(ADMIN_FRONTED_TABS_SHOWN);
    expect(after.orders).toHaveLength(ADMIN_FRONTED_TABS_SHOWN);
  });
});
