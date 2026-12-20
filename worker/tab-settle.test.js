// #5135: a tab's lines become a cart order; settling clears the lines and points early ownership grants at their real purchase.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { signupAdmin } from './test-helpers.js';
import { startTabSettlement, completeTabSettlement } from './lib/tab-settle.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

async function tabWith(userId, cents, { state = 'open' } = {}) {
  const tabId = `tab-${crypto.randomUUID()}`;
  await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(tabId, userId, state, Math.min(cents.reduce((a, b) => a + b, 0), 49)).run();
  for (const [i, c] of cents.entries()) {
    await env.DB.prepare(`INSERT INTO purchase_tab_lines (purchase_id, tab_id, seller_id, amount_cents, instance_id, template_id, buyer_builder_id, landlet_owner_builder_id, product_name, is_avatar_category)
      VALUES (?, ?, 'seller-x', ?, ?, ?, 'bb-1', 'host-1', ?, 1)`).bind(`tabline:t${i}:${tabId}`, tabId, c, `inst-${i}`, `tpl-${tabId}-${i}`, `Thing ${i}`).run();
  }
  return tabId;
}
const extra = (cents) => ({ instanceId: 'inst-new', templateId: 'tpl-new', sellerId: 'seller-x', landletOwnerBuilderId: 'host-1', productName: 'New', buyerLabel: null, quantity: 1,
  unitPriceCents: cents, totalCents: cents, commissionCents: 1, builderShareCents: 0, platformShareCents: 1, isDigitalGood: true, isAvatarCategory: true, isAnimationCategory: false, shippingCents: 0 });

describe('tab settlement (#5135)', () => {
  it('turns the lines plus the new product into one order and holds the tab as charging', async () => {
    const tabId = await tabWith('u-1', [20, 15]);
    const out = await startTabSettlement(env, { userId: 'u-1', buyerBuilderId: 'bb-1', tabId, extraLines: [extra(30)] });
    expect(out.totalCents).toBe(65);
    const { results } = await env.DB.prepare('SELECT instance_id, total_cents FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(out.basketOrderId).all();
    expect(results.map((r) => r.total_cents)).toEqual([20, 15, 30]);
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('charging');
  });
  it('never makes an order under the card minimum, and a second start is refused', async () => {
    const tabId = await tabWith('u-2', [20]);
    expect(await startTabSettlement(env, { userId: 'u-2', tabId, extraLines: [extra(10)] })).toEqual({ refused: 'below_minimum' });
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('open');
    expect((await startTabSettlement(env, { userId: 'u-2', tabId, extraLines: [extra(40)] })).basketOrderId).toBeTruthy();
    expect(await startTabSettlement(env, { userId: 'u-2', tabId, extraLines: [extra(40)] })).toEqual({ refused: 'tab_busy' });
  });
  it("refuses someone else's tab", async () => {
    const tabId = await tabWith('u-3', [20]);
    expect(await startTabSettlement(env, { userId: 'u-other', tabId, extraLines: [extra(40)] })).toEqual({ refused: 'no_tab' });
  });
  it('completing settles once, clears the lines and points the early grant at its purchase', async () => {
    const tabId = await tabWith('u-4', [20]);
    const tpl = `tpl-${tabId}-0`;
    const who = await signupAdmin('ts-owner');
    await env.DB.prepare('UPDATE purchase_tab_lines SET buyer_builder_id = ? WHERE tab_id = ?').bind(who.builderId, tabId).run();
    await env.DB.prepare('INSERT INTO owned_avatars (builder_id, template_id, purchase_id) VALUES (?, ?, NULL)').bind(who.builderId, tpl).run();
    await startTabSettlement(env, { userId: 'u-4', buyerBuilderId: who.builderId, tabId, extraLines: [extra(40)] });
    await env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, unit_price_cents, quantity,
      total_cents, commission_cents, builder_share_cents, platform_share_cents) VALUES ('real-purchase', 'i', ?, ?, 'u-4', 20, 1, 20, 1, 0, 1)`).bind(tpl, who.builderId).run();
    await env.DB.prepare('INSERT INTO owned_avatar_purchases (purchase_id, builder_id, template_id) VALUES (?, ?, ?)').bind('real-purchase', who.builderId, tpl).run();
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: true, lines: 1 });
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: false });
    expect((await env.DB.prepare('SELECT purchase_id FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(who.builderId, tpl).first()).purchase_id).toBe('real-purchase');
    expect((await env.DB.prepare('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId).first()).n).toBe(0);
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
  });
});
