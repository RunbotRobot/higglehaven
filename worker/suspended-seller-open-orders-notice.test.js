// #4823: a buyer with a paid, unshipped, physical order from a seller who is then suspended is told, once, in neutral
// words (the seller cannot ship it right now), and told again when the suspension is lifted. Digital goods, shipped orders
// and refunded orders say nothing; the notice never gives a reason or names a suspension.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('open-orders-admin')).session;
});

async function insertPurchase(id, { buyer, seller, name, shippedAt = null, refundedAt = null, digital = 0 }) {
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_builder_id, buyer_label, unit_price_cents,
      quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents, product_name, shipped_at, refunded_at, is_digital_good)
    VALUES (?, ?, ?, NULL, ?, ?, 'b', 1000, 1, 1000, 20, 100, 0, ?, ?, ?, ?)
  `).bind(id, `inst-${id}`, `tpl-${id}`, seller.sellerId, buyer.builderId, name, shippedAt, refundedAt, digital).run();
}

const noticesOf = async (buyer) => (await api('/notifications?limit=20', buyer.session())).body.notifications.map((n) => n.message);

describe('buyers of a suspended seller\'s open orders (#4823)', () => {
  it('tells a buyer once, neutrally, and again when the suspension is lifted', async () => {
    const seller = await signupSeller('oo-seller');
    const buyer = await signupBuilder('oo-buyer');
    await insertPurchase('oo-open', { buyer, seller, name: 'Oak Shelf' });

    const suspended = await api('/auth/suspend-account', adminSession({ method: 'POST', body: JSON.stringify({ email: seller.email, reason: 'secret reason' }) }));
    expect(suspended.response.status).toBe(200);
    const during = await noticesOf(buyer);
    expect(during).toEqual(['The seller of "Oak Shelf" cannot ship it right now. We will tell you what happens next.']);
    expect(during.join(' ')).not.toMatch(/suspend|secret reason/i);

    const lifted = await api('/auth/unsuspend-account', adminSession({ method: 'POST', body: JSON.stringify({ email: seller.email }) }));
    expect(lifted.response.status).toBe(200);
    expect(await noticesOf(buyer)).toContain('The seller of "Oak Shelf" can ship it again.');
  });

  it('groups several open orders into one notice, and skips shipped, refunded and digital ones', async () => {
    const seller = await signupSeller('oo-seller-many');
    const buyer = await signupBuilder('oo-buyer-many');
    const quiet = await signupBuilder('oo-buyer-quiet');
    await insertPurchase('oo-m1', { buyer, seller, name: 'A' });
    await insertPurchase('oo-m2', { buyer, seller, name: 'B' });
    await insertPurchase('oo-shipped', { buyer: quiet, seller, name: 'C', shippedAt: '2026-11-01T00:00:00.000Z' });
    await insertPurchase('oo-refunded', { buyer: quiet, seller, name: 'D', refundedAt: '2026-11-01T00:00:00.000Z' });
    await insertPurchase('oo-digital', { buyer: quiet, seller, name: 'E', digital: 1 });

    await api('/auth/suspend-account', adminSession({ method: 'POST', body: JSON.stringify({ email: seller.email, reason: 'r' }) }));
    expect(await noticesOf(buyer)).toEqual(['The seller cannot ship 2 of your orders right now. We will tell you what happens next.']);
    expect(await noticesOf(quiet)).toEqual([]);
  });

  it('marks the open order on My purchases while the suspension stands, and only that one (#4823)', async () => {
    const seller = await signupSeller('oo-seller-line');
    const buyer = await signupBuilder('oo-buyer-line');
    await insertPurchase('oo-l-open', { buyer, seller, name: 'Open' });
    await insertPurchase('oo-l-shipped', { buyer, seller, name: 'Shipped', shippedAt: '2026-11-01T00:00:00.000Z' });
    await insertPurchase('oo-l-digital', { buyer, seller, name: 'Digital', digital: 1 });
    await env.DB.prepare('UPDATE purchases SET buyer_user_id = (SELECT user_id FROM builders WHERE builder_id = ?) WHERE buyer_builder_id = ?')
      .bind(buyer.builderId, buyer.builderId).run();
    const flags = async () => Object.fromEntries((await api('/purchases/mine', buyer.session())).body.purchases.map((p) => [p.productName, p.sellerCannotShip]));
    expect(await flags()).toEqual({ Open: false, Shipped: false, Digital: false });
    await api('/auth/suspend-account', adminSession({ method: 'POST', body: JSON.stringify({ email: seller.email, reason: 'r' }) }));
    expect(await flags()).toEqual({ Open: true, Shipped: false, Digital: false });
    await api('/auth/unsuspend-account', adminSession({ method: 'POST', body: JSON.stringify({ email: seller.email }) }));
    expect(await flags()).toEqual({ Open: false, Shipped: false, Digital: false });
  });
});
