// #5808 (leaf 2 of #5795): the SQL that gives every product its bank price (migration 0308 and its two triggers) is the same function as
// bankPriceCents in shared/bank-price.js, over every price from 0 to $600, and the triggers keep a product's bank price in step.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { bankPriceCents } from '../shared/bank-price.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

// The expression exactly as the migration writes it, with the price as a column of a table of prices.
const SQL_BANK = '(100 * (c - MIN(c, ((c * 58 + 1000) / 2000) + 30))) / 99';

describe('the bank price in SQL (#5808)', () => {
  it('is bankPriceCents for every price from 0 to $600 in the world', async () => {
    const { results } = await env.DB.prepare(`
      WITH RECURSIVE prices(c) AS (SELECT 0 UNION ALL SELECT c + 1 FROM prices WHERE c < 60000)
      SELECT c, ${SQL_BANK} AS bank FROM prices`).all();
    expect(results.length).toBe(60001);
    const wrong = results.filter((row) => row.bank !== bankPriceCents(row.c)).map((row) => `${row.c}: ${row.bank} vs ${bankPriceCents(row.c)}`);
    expect(wrong).toEqual([]);
  });

  async function insertTemplate(id, priceCents, priceTyped = 'card') {
    await env.DB.prepare(`INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents, price_typed)
      VALUES (?, ?, 'furniture', '#123456', 1, 1, 1, ?, ?)`).bind(id, id, priceCents, priceTyped).run();
  }
  const bankOf = async (id) => (await env.DB.prepare('SELECT bank_price_cents AS b, price_typed AS t FROM catalog_templates WHERE template_id = ?').bind(id).first());

  it('a new product gets its bank price from its price in the world, and a changed price follows', async () => {
    await insertTemplate('bank-sql-new', 2000);
    expect(await bankOf('bank-sql-new')).toEqual({ b: 1931, t: 'card' }); // $20.00 in the world is $19.31 by bank
    await env.DB.prepare('UPDATE catalog_templates SET price_cents = 4500 WHERE template_id = ?').bind('bank-sql-new').run();
    expect((await bankOf('bank-sql-new')).b).toBe(bankPriceCents(4500));
    await env.DB.prepare('UPDATE catalog_templates SET price_cents = 0 WHERE template_id = ?').bind('bank-sql-new').run();
    expect((await bankOf('bank-sql-new')).b).toBe(0);
  });

  it('a product with no price has no bank price, and a product typed bank is left alone by the triggers', async () => {
    await insertTemplate('bank-sql-none', null);
    expect((await bankOf('bank-sql-none')).b).toBeNull();
    await insertTemplate('bank-sql-typed', 2070, 'bank');
    expect((await bankOf('bank-sql-typed')).b).toBeNull();
    await env.DB.prepare("UPDATE catalog_templates SET bank_price_cents = 2000, price_cents = 2070 WHERE template_id = 'bank-sql-typed'").run();
    expect(await bankOf('bank-sql-typed')).toEqual({ b: 2000, t: 'bank' });
  });

  it('the triggers (written as the backfill is) give the same answer as bankPriceCents across the price range', async () => {
    const prices = [];
    for (let c = 0; c <= 60000; c += c < 400 ? 1 : 97) prices.push(c);
    await env.DB.batch(prices.map((c) => env.DB.prepare(`INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents)
      VALUES (?, 'x', 'furniture', '#123456', 1, 1, 1, ?)`).bind(`bank-sql-range-${c}`, c)));
    const { results } = await env.DB.prepare("SELECT price_cents AS c, bank_price_cents AS b FROM catalog_templates WHERE template_id LIKE 'bank-sql-range-%'").all();
    expect(results.length).toBe(prices.length);
    expect(results.filter((row) => row.b !== bankPriceCents(row.c))).toEqual([]);
  });
});
