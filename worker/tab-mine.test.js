// #5135: My purchases carries the tab still owed. A product bought on a tab is not an order until the tab is collected, so this is
// the one place its buyer can see what they owe. Tabs are written straight into the tables here; how they come to be is
// worker/tab-buy.test.js and worker/tab-ledger.test.js. Own file (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller } from './test-helpers.js';
import { owedTabFromRows } from './lib/tab-mine.js';

let seller;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('tmn-seller');
});

const userIdOf = async (account) => (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(account.email).first()).user_id;
async function tabFor(account, state, lines) {
  const tabId = `tab-${crypto.randomUUID()}`;
  const owed = lines.reduce((sum, l) => sum + l.price + (l.tax ?? 0), 0);
  await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(tabId, await userIdOf(account), state, owed).run();
  let n = 0;
  for (const l of lines) {
    n += 1;
    await env.DB.prepare('INSERT INTO purchase_tab_lines (purchase_id, tab_id, seller_id, amount_cents, tax_cents, product_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(`purchase-${crypto.randomUUID()}`, tabId, l.noSeller ? null : seller.sellerId, l.price, l.tax ?? 0, l.name ?? null, `2026-12-0${n}T10:00:00.000Z`).run();
  }
  return tabId;
}
const mine = (account, query = '') => api(`/purchases/mine${query}`, account.session());

describe('GET /api/purchases/mine with a tab still owed (#5135)', () => {
  it('says nothing about a tab to someone who has none', async () => {
    const person = await signupBuilder('tmn-none');
    const { response, body } = await mine(person);
    expect(response.status).toBe(200);
    expect(body).not.toHaveProperty('tab');
  });

  it('carries an open tab: what is owed, the minimum, and each product with its price and its tax, oldest first', async () => {
    const person = await signupBuilder('tmn-open');
    await tabFor(person, 'open', [{ price: 30, tax: 3, name: 'Pocket Sprite' }, { price: 10, name: 'Tiny Wisp' }]);
    const { body } = await mine(person);
    expect(body.purchases).toEqual([]);
    expect(body.tab).toEqual({
      state: 'open', owedCents: 43, minimumCents: 50,
      lines: [
        { productName: 'Pocket Sprite', sellerName: seller.label ?? expect.any(String), priceCents: 30, taxCents: 3, createdAt: '2026-12-01T10:00:00.000Z' },
        { productName: 'Tiny Wisp', sellerName: seller.label ?? expect.any(String), priceCents: 10, taxCents: 0, createdAt: '2026-12-02T10:00:00.000Z' },
      ],
    });
  });

  it('carries a tab being charged and one whose card failed, each named as it is', async () => {
    const charging = await signupBuilder('tmn-charging');
    await tabFor(charging, 'charging', [{ price: 45, name: 'A' }]);
    expect((await mine(charging)).body.tab).toMatchObject({ state: 'charging', owedCents: 45 });
    const failed = await signupBuilder('tmn-failed');
    await tabFor(failed, 'failed', [{ price: 49, name: 'B' }]);
    expect((await mine(failed)).body.tab).toMatchObject({ state: 'failed', owedCents: 49 });
  });

  it('a settled tab (its lines are orders by then) and a written-off one (nothing is owed) are not here', async () => {
    const settled = await signupBuilder('tmn-settled');
    await tabFor(settled, 'settled', [{ price: 40, name: 'C' }]);
    expect((await mine(settled)).body).not.toHaveProperty('tab');
    const writtenOff = await signupBuilder('tmn-written-off');
    await tabFor(writtenOff, 'written_off', [{ price: 40, name: 'D' }]);
    expect((await mine(writtenOff)).body).not.toHaveProperty('tab');
  });

  it('is one person\'s own tab, on the first page only, and reads with the switch off', async () => {
    expect(env.TAB_PURCHASES_ENABLED).not.toBe('true');
    const one = await signupBuilder('tmn-one');
    const other = await signupBuilder('tmn-other');
    await tabFor(one, 'open', [{ price: 20, name: 'E' }]);
    expect((await mine(one)).body.tab.owedCents).toBe(20);
    expect((await mine(other)).body).not.toHaveProperty('tab');
    const cursor = btoa(JSON.stringify({ createdAt: '2030-01-01T00:00:00.000Z', id: 'zzz' }));
    const later = await mine(one, `?cursor=${encodeURIComponent(cursor)}`);
    if (later.response.status === 200) expect(later.body).not.toHaveProperty('tab');
  });

  it('a line whose product name or seller was not recorded still reads', () => {
    expect(owedTabFromRows([{ state: 'open', owed_cents: 15, product_name: null, seller_name: null, price_cents: 15, tax_cents: null, created_at: 'x' }]))
      .toEqual({ state: 'open', owedCents: 15, minimumCents: 50, lines: [{ productName: 'A product', sellerName: null, priceCents: 15, taxCents: 0, createdAt: 'x' }] });
    expect(owedTabFromRows([])).toBeNull();
  });
});
