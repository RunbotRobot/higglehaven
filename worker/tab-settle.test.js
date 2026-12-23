// #5135: a tab's lines become a cart order; settling clears the lines and points early ownership grants at their real purchase.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { signupAdmin } from './test-helpers.js';
import { startTabSettlement, completeTabSettlement } from './lib/tab-settle.js';
import { addLineToTab } from './lib/tab-ledger.js';
import { markBasketOrderPaid } from './lib/basket-orders.js';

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

const count = (sql, ...binds) => env.DB.prepare(sql).bind(...binds).first().then((r) => r.n);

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
    await env.DB.prepare("UPDATE purchase_tabs SET basket_order_id = NULL WHERE tab_id = ?").bind(tabId).run(); // an order that was never recorded on the tab: busy
    expect(await startTabSettlement(env, { userId: 'u-2', tabId, extraLines: [extra(40)] })).toEqual({ refused: 'tab_busy' });
  });
  it('carries the sales tax each line was sold with onto its order line, on top of the price, and counts it toward the card minimum', async () => {
    const tabId = await tabWith('u-tax', [40]);
    await env.DB.prepare('UPDATE purchase_tab_lines SET tax_cents = 4, tax_rate_bps = 1035, tax_location_code = 1726 WHERE tab_id = ?').bind(tabId).run();
    await env.DB.prepare('UPDATE purchase_tabs SET amount_cents = 44 WHERE tab_id = ?').bind(tabId).run();
    // 40 + 4 of tax with a 5-cent product that carries 1 more: 50 in all, the card minimum. Without the tax it would be 45 and refused.
    const taxedExtra = { ...extra(5), taxCents: 1, taxRateBps: 1035, taxLocationCode: 1726 };
    const out = await startTabSettlement(env, { userId: 'u-tax', buyerBuilderId: 'bb-1', tabId, extraLines: [taxedExtra] });
    expect(out.totalCents).toBe(50);
    const { results } = await env.DB.prepare('SELECT total_cents, commission_cents, tax_cents, tax_rate_bps, tax_location_code FROM basket_order_lines WHERE basket_order_id = ? ORDER BY line_no').bind(out.basketOrderId).all();
    // The shares are still taken on the price alone: 2% of 40 cents is the same cent with or without tax.
    expect(results[0]).toEqual({ total_cents: 40, commission_cents: 1, tax_cents: 4, tax_rate_bps: 1035, tax_location_code: 1726 });
    expect(results[1]).toMatchObject({ total_cents: 5, tax_cents: 1, tax_rate_bps: 1035, tax_location_code: 1726 });
  });
  it('a line sold with no tax settles with none, whatever the tax switch says by then', async () => {
    const tabId = await tabWith('u-notax', [30]);
    env.SALES_TAX_ENABLED = 'true';
    try {
      const out = await startTabSettlement(env, { userId: 'u-notax', buyerBuilderId: 'bb-1', tabId, extraLines: [extra(30)] });
      expect(out.totalCents).toBe(60);
      const line = await env.DB.prepare('SELECT tax_cents, tax_rate_bps, tax_location_code FROM basket_order_lines WHERE basket_order_id = ? AND line_no = 1').bind(out.basketOrderId).first();
      expect(line).toEqual({ tax_cents: 0, tax_rate_bps: null, tax_location_code: null });
    } finally { env.SALES_TAX_ENABLED = undefined; }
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
    const started = await startTabSettlement(env, { userId: 'u-4', buyerBuilderId: who.builderId, tabId, extraLines: [extra(40)] });
    // not recorded yet: completing refuses and deletes nothing
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: false, reason: 'order_not_recorded' });
    expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(1);
    const insertPurchase = (id, lineNo) => env.DB.prepare(`INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, unit_price_cents, quantity,
      total_cents, commission_cents, builder_share_cents, platform_share_cents, basket_order_id, basket_line_no) VALUES (?, 'i', ?, ?, 'u-4', 20, 1, 20, 1, 0, 1, ?, ?)`).bind(id, tpl, who.builderId, started.basketOrderId, lineNo).run();
    await insertPurchase('real-purchase', 1);
    await env.DB.prepare('INSERT INTO owned_avatar_purchases (purchase_id, builder_id, template_id) VALUES (?, ?, ?)').bind('real-purchase', who.builderId, tpl).run();
    await markBasketOrderPaid(env, started.basketOrderId);
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: false, reason: 'order_not_recorded' }); // line 2 has no purchase yet
    await insertPurchase('real-purchase-2', 2);
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: true, lines: 1 });
    expect(await completeTabSettlement(env, { tabId, paymentIntentId: 'pi_x' })).toEqual({ settled: false });
    expect((await env.DB.prepare('SELECT purchase_id FROM owned_avatars WHERE builder_id = ? AND template_id = ?').bind(who.builderId, tpl).first()).purchase_id).toBe('real-purchase');
    expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(0);
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(tabId).first()).state).toBe('settled');
  });
  it('after the flip no line can be added, and the lines in the order are the lines of the tab', async () => {
    const userId = 'u-5';
    const tabId = await tabWith(userId, [20, 10]);
    const started = await startTabSettlement(env, { userId, buyerBuilderId: 'bb-1', tabId, extraLines: [extra(30)] });
    const late = await addLineToTab(env.DB, { userId, purchaseId: 'late-line', sellerId: 'seller-x', priceCents: 5, line: { instanceId: 'i-late', templateId: 't-late' } });
    expect(late.added).toBe(false);
    expect(await count('SELECT COUNT(*) n FROM purchase_tab_lines WHERE tab_id = ?', tabId)).toBe(2);
    expect(await count('SELECT COUNT(*) n FROM basket_order_lines WHERE basket_order_id = ?', started.basketOrderId)).toBe(3);
  });
  it('puts a failed tab back as failed, also when it has no lines', async () => {
    const failed = await tabWith('u-6', [20], { state: 'failed' });
    expect(await startTabSettlement(env, { userId: 'u-6', tabId: failed, extraLines: [extra(10)] })).toEqual({ refused: 'below_minimum' });
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE tab_id = ?').bind(failed).first()).state).toBe('failed');
    const empty = await tabWith('u-7', [], { state: 'failed' });
    expect(await startTabSettlement(env, { userId: 'u-7', tabId: empty, extraLines: [extra(60)] })).toEqual({ refused: 'no_lines' });
  });
  it('a retry after a lost answer is handed the same order', async () => {
    const tabId = await tabWith('u-8', [20]);
    const first = await startTabSettlement(env, { userId: 'u-8', tabId, extraLines: [extra(40)] });
    const again = await startTabSettlement(env, { userId: 'u-8', tabId, extraLines: [extra(40)], resume: true });
    expect(again).toEqual(first);
    expect(await startTabSettlement(env, { userId: 'u-8', tabId, extraLines: [extra(40)] })).toEqual({ refused: 'tab_busy' }); // not resuming: the attempt in hand owns it
    expect(await count('SELECT COUNT(*) n FROM basket_orders WHERE basket_order_id = ?', first.basketOrderId)).toBe(1);
  });
});
