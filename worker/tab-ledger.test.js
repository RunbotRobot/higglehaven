// #5135: putting a purchase on a tab: atomic, under the cap, and never twice.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { addLineToTab } from './lib/tab-ledger.js';
import { TAB_CAP_CENTS } from './lib/tab-state.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const snap = { instanceId: 'inst-1', templateId: 'tmpl-1', buyerBuilderId: 'bb-1', landletOwnerBuilderId: 'ob-1', productName: 'Thing', buyerLabel: 'Buyer', isAvatarCategory: true };
const uid = () => `user-ledger-${crypto.randomUUID()}`;
const pid = () => `purchase-ledger-${crypto.randomUUID()}`;
const tabOf = (userId) => env.DB.prepare('SELECT * FROM purchase_tabs WHERE user_id = ?').bind(userId).all().then((r) => r.results);
const linesOf = (tabId) => env.DB.prepare('SELECT * FROM purchase_tab_lines WHERE tab_id = ?').bind(tabId).all().then((r) => r.results);

describe('addLineToTab (#5135)', () => {
  it('opens a tab for the first small purchase, and adds the next to it', async () => {
    const userId = uid();
    const first = await addLineToTab(env.DB, { userId, purchaseId: pid(), sellerId: 's1', priceCents: 20, line: snap });
    expect(first).toMatchObject({ added: true, tabCents: 20 });
    const second = await addLineToTab(env.DB, { userId, purchaseId: pid(), sellerId: 's2', priceCents: 25, line: snap });
    expect(second).toMatchObject({ added: true, tabCents: 45, tabId: first.tabId });
    const tabs = await tabOf(userId);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ state: 'open', amount_cents: 45 });
    expect((await linesOf(first.tabId)).map((l) => l.amount_cents).sort()).toEqual([20, 25]);
  });

  it('never takes an open tab to the card minimum: a purchase that would is not added and nothing changes', async () => {
    const userId = uid();
    const a = await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 40, line: snap });
    const refused = await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 10, line: snap }); // 50: a card payment, not a tab
    expect(refused).toEqual({ added: false, reason: 'tab_full_or_busy' });
    expect((await tabOf(userId))[0].amount_cents).toBe(40);
    expect(await linesOf(a.tabId)).toHaveLength(1);
    expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: TAB_CAP_CENTS - 40 + 0, line: snap })).toMatchObject({ added: true, tabCents: TAB_CAP_CENTS });
  });

  it('stores what a real purchase will need when the tab settles, and refuses a line that does not say what it is for', async () => {
    const userId = uid();
    const purchaseId = pid();
    const out = await addLineToTab(env.DB, { userId, purchaseId, sellerId: 's9', priceCents: 30, line: snap });
    const row = await env.DB.prepare('SELECT * FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
    expect(row).toMatchObject({ tab_id: out.tabId, seller_id: 's9', amount_cents: 30, instance_id: 'inst-1', template_id: 'tmpl-1', buyer_builder_id: 'bb-1',
      landlet_owner_builder_id: 'ob-1', product_name: 'Thing', buyer_label: 'Buyer', is_avatar_category: 1, is_animation_category: 0 });
    await expect(addLineToTab(env.DB, { userId: uid(), purchaseId: pid(), priceCents: 30 })).rejects.toThrow(TypeError);
  });

  it('keeps the sales tax a product was sold with on its line, and the tab owes price plus tax', async () => {
    const userId = uid();
    const purchaseId = pid();
    const tax = { taxCents: 3, rateBps: 1035, locationCode: 1726 };
    const first = await addLineToTab(env.DB, { userId, purchaseId, sellerId: 's1', priceCents: 30, tax, line: snap });
    expect(first).toMatchObject({ added: true, tabCents: 33 });
    const row = await env.DB.prepare('SELECT amount_cents, tax_cents, tax_rate_bps, tax_location_code FROM purchase_tab_lines WHERE purchase_id = ?').bind(purchaseId).first();
    expect(row).toEqual({ amount_cents: 30, tax_cents: 3, tax_rate_bps: 1035, tax_location_code: 1726 }); // the price and the tax are kept apart
    // A line with no tax beside it: nothing is stored for it, and the tab owes the sum of both.
    const untaxed = pid();
    expect(await addLineToTab(env.DB, { userId, purchaseId: untaxed, priceCents: 10, line: snap })).toMatchObject({ added: true, tabCents: 43 });
    expect(await env.DB.prepare('SELECT tax_cents, tax_rate_bps, tax_location_code FROM purchase_tab_lines WHERE purchase_id = ?').bind(untaxed).first())
      .toEqual({ tax_cents: 0, tax_rate_bps: null, tax_location_code: null });
    // A sale in Washington too small to carry a cent of tax still keeps where it was sold.
    const tiny = pid();
    expect(await addLineToTab(env.DB, { userId, purchaseId: tiny, priceCents: 4, tax: { taxCents: 0, rateBps: 1035, locationCode: 1726 }, line: snap })).toMatchObject({ added: true, tabCents: 47 });
    expect(await env.DB.prepare('SELECT tax_cents, tax_rate_bps, tax_location_code FROM purchase_tab_lines WHERE purchase_id = ?').bind(tiny).first())
      .toEqual({ tax_cents: 0, tax_rate_bps: 1035, tax_location_code: 1726 });
  });

  it('holds the cap on the whole of what is owed: tax can never take an open tab to the card minimum', async () => {
    const userId = uid();
    const a = await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 40, tax: { taxCents: 4, rateBps: 1035, locationCode: 1726 }, line: snap });
    expect(a).toMatchObject({ added: true, tabCents: 44 });
    // 5 cents of price would fit (49); with its cent of tax it is 50, so it is not added and nothing changes.
    expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 5, tax: { taxCents: 1, rateBps: 1035, locationCode: 1726 }, line: snap })).toEqual({ added: false, reason: 'tab_full_or_busy' });
    expect((await tabOf(userId))[0].amount_cents).toBe(44);
    expect(await linesOf(a.tabId)).toHaveLength(1);
    expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 5, line: snap })).toMatchObject({ added: true, tabCents: TAB_CAP_CENTS });
    // A product that is over the cap by itself once its tax is counted opens no tab at all.
    const alone = uid();
    expect(await addLineToTab(env.DB, { userId: alone, purchaseId: pid(), priceCents: 46, tax: { taxCents: 5, rateBps: 1035, locationCode: 1726 }, line: snap })).toEqual({ added: false, reason: 'tab_full_or_busy' });
    expect(await tabOf(alone)).toHaveLength(0);
    await expect(addLineToTab(env.DB, { userId: alone, purchaseId: pid(), priceCents: 10, tax: { taxCents: 0.5 }, line: snap })).rejects.toThrow(TypeError);
  });

  it('answers a retry of the same purchase without adding it again', async () => {
    const userId = uid();
    const purchaseId = pid();
    const first = await addLineToTab(env.DB, { userId, purchaseId, priceCents: 30, line: snap });
    const again = await addLineToTab(env.DB, { userId, purchaseId, priceCents: 30, line: snap });
    expect(again).toEqual({ added: false, reason: 'already_on_tab', tabId: first.tabId });
    expect((await tabOf(userId))[0].amount_cents).toBe(30);
  });

  it('refuses prices that are not tabbable (zero, negative, fractional, the minimum or more)', async () => {
    const userId = uid();
    for (const priceCents of [0, -5, 1.5, 50, 500, null, undefined, '30']) {
      expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents, line: snap })).toEqual({ added: false, reason: 'not_tabbable' });
    }
    expect(await tabOf(userId)).toHaveLength(0);
  });

  it('does not add to a tab that is charging or failed', async () => {
    for (const state of ['charging', 'failed']) {
      const userId = uid();
      const tabId = `tab-${crypto.randomUUID()}`;
      await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, 30)').bind(tabId, userId, state).run();
      expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 10, line: snap })).toEqual({ added: false, reason: 'tab_full_or_busy' });
      expect(await linesOf(tabId)).toHaveLength(0);
      expect((await tabOf(userId))[0].amount_cents).toBe(30);
    }
  });

  it('opens a new tab once the earlier one has settled', async () => {
    const userId = uid();
    await env.DB.prepare("INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, 'settled', 40)").bind(`tab-${crypto.randomUUID()}`, userId).run();
    expect(await addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 15, line: snap })).toMatchObject({ added: true, tabCents: 15 });
    expect((await tabOf(userId)).filter((t) => t.state === 'open')).toHaveLength(1);
  });

  it('holds the cap and keeps line and amount equal when many purchases arrive at once', async () => {
    const userId = uid();
    const results = await Promise.all(Array.from({ length: 12 }, () => addLineToTab(env.DB, { userId, purchaseId: pid(), priceCents: 10, line: snap })
      .catch((error) => ({ added: false, reason: `threw:${error.message}` }))));
    const tabs = await tabOf(userId);
    expect(tabs.filter((t) => ['open', 'charging', 'failed'].includes(t.state))).toHaveLength(1);
    const tab = tabs[0];
    expect(tab.amount_cents).toBeLessThanOrEqual(TAB_CAP_CENTS);
    const lines = await linesOf(tab.tab_id);
    expect(lines.reduce((sum, l) => sum + l.amount_cents, 0)).toBe(tab.amount_cents);
    expect(lines.length).toBe(results.filter((r) => r.added).length);
  });

  it('answers only one of several simultaneous calls for the same purchase as the add, even when they race to open the tab', async () => {
    for (let round = 0; round < 5; round += 1) {
      const userId = uid();
      const purchaseId = pid();
      const outs = await Promise.all([1, 2, 3, 4].map(() => addLineToTab(env.DB, { userId, purchaseId, priceCents: 20, line: snap })
        .catch((error) => ({ added: false, reason: `threw:${error.message}` }))));
      expect(outs.filter((o) => o.added), JSON.stringify(outs)).toHaveLength(1);
      expect(outs.filter((o) => !o.added).every((o) => o.reason === 'already_on_tab'), JSON.stringify(outs)).toBe(true);
      const tabs = await tabOf(userId);
      expect(tabs).toHaveLength(1);
      expect(tabs[0].amount_cents).toBe(20);
      expect(await linesOf(tabs[0].tab_id)).toHaveLength(1);
    }
  });

  it('does not claim the add when it lost the race to open the tab (this call read both tables just before the winner wrote)', async () => {
    const userId = uid();
    const purchaseId = pid();
    const won = await addLineToTab(env.DB, { userId, purchaseId, priceCents: 20, line: snap });
    expect(won.added).toBe(true);
    // The loser's two reads (an earlier line for this purchase, an open tab) happened before the winner's batch landed, so both came back empty.
    const stale = ["SELECT tab_id FROM purchase_tab_lines WHERE purchase_id = ?", "SELECT tab_id FROM purchase_tabs WHERE user_id = ? AND state = 'open'"];
    const used = new Set();
    const racy = {
      prepare: (sql) => {
        const hit = stale.find((s) => sql.trim() === s);
        if (hit && !used.has(hit)) { used.add(hit); return { bind: () => ({ first: async () => null }) }; }
        return env.DB.prepare(sql);
      },
      batch: (statements) => env.DB.batch(statements),
    };
    const lost = await addLineToTab(racy, { userId, purchaseId, priceCents: 20, line: snap });
    expect(lost).toEqual({ added: false, reason: 'already_on_tab', tabId: won.tabId });
    expect((await tabOf(userId))[0].amount_cents).toBe(20);
    expect(await linesOf(won.tabId)).toHaveLength(1);
  });
});
