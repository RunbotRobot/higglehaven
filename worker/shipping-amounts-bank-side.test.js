// #5817 (leaf 11 of #5795): migration 0313 converts the shipping amounts stored before the price model from card-side to bank-side,
// once, so that what a shopper sees does not move when the model is switched on. This runs the migration file's own statements over
// products of many prices and amounts and holds each result to the JavaScript of shared/bank-price.js: nothing here is a second copy
// of the SQL.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import migration from '../migrations/0313_shipping_amounts_bank_side.sql?raw';
import { bankPriceCents, cardTotalCents } from '../shared/bank-price.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

// The file's statements, in its order, without its comment lines.
const statements = migration.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
const runMigration = () => env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));

const scaled = (cents) => Math.floor((cents * 971 + 495) / 990); // to the nearest cent, a half up
// What the migration is meant to store for a first-product amount, from the JavaScript.
function firstAmountBankSide(priceCents, amountCents) {
  if (amountCents <= 0) return amountCents;
  const exact = bankPriceCents(priceCents + amountCents) - bankPriceCents(priceCents);
  return exact > 0 ? exact : scaled(amountCents);
}

async function insert(id, priceCents, metadata, priceTyped = 'card') {
  await env.DB.prepare(`INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents, price_typed, metadata_json)
    VALUES (?, ?, 'furniture', '#123456', 1, 1, 1, ?, ?, ?)`).bind(id, id, priceCents, priceTyped, typeof metadata === 'string' ? metadata : JSON.stringify(metadata)).run();
}
const metadataOf = async (id) => JSON.parse((await env.DB.prepare('SELECT metadata_json AS m FROM catalog_templates WHERE template_id = ?').bind(id).first()).m);

describe('the migration that makes stored shipping amounts bank-side (#5817)', () => {
  it('is six statements: the table that keeps what was there, its fill, and one update for each of the four kinds of amount', () => {
    expect(statements).toHaveLength(6);
    expect(statements[0]).toMatch(/^CREATE TABLE IF NOT EXISTS shipping_amounts_before_price_model/);
    expect(statements[1]).toMatch(/^INSERT OR IGNORE INTO shipping_amounts_before_price_model/);
    expect(statements.slice(2).every((sql) => /^UPDATE catalog_templates/.test(sql) && /price_typed = 'card'/.test(sql))).toBe(true);
  });

  it('the two products that ship on the live site today keep their price in the world to the cent', async () => {
    await insert('ship-live-brick', 183, { shippingZones: ['us'], shippingZoneCosts: { us: 1217 }, description: 'A brick.' });
    await insert('ship-live-dvd', 6000, { shippingZones: ['us'], shippingZoneCosts: { us: 1300 } });
    await runMigration();
    const brick = await metadataOf('ship-live-brick');
    const dvd = await metadataOf('ship-live-dvd');
    expect(brick).toEqual({ shippingZones: ['us'], shippingZoneCosts: { us: 1193 }, description: 'A brick.' }); // nothing else in it moves
    expect(dvd.shippingZoneCosts).toEqual({ us: 1275 });
    // Under the model the price shown is the card total of the product's bank price and the amount: $14.00 and $73.00, as today.
    expect(cardTotalCents(bankPriceCents(183) + brick.shippingZoneCosts.us)).toBe(1400);
    expect(cardTotalCents(bankPriceCents(6000) + dvd.shippingZoneCosts.us)).toBe(7300);
    // Left as they were, each would have become dearer.
    expect([cardTotalCents(bankPriceCents(183) + 1217), cardTotalCents(bankPriceCents(6000) + 1300)]).toEqual([1424, 7325]);
    // What was there before is kept.
    const { results } = await env.DB.prepare("SELECT template_id, metadata_json, price_cents, bank_price_cents FROM shipping_amounts_before_price_model WHERE template_id LIKE 'ship-live-%' ORDER BY template_id").all();
    expect(results.map((row) => [row.template_id, JSON.parse(row.metadata_json).shippingZoneCosts.us, row.price_cents, row.bank_price_cents])).toEqual([
      ['ship-live-brick', 1217, 183, bankPriceCents(183)], ['ship-live-dvd', 1300, 6000, bankPriceCents(6000)],
    ]);
  });

  it('over many prices and amounts, a first-product amount is the JavaScript\'s figure and the shopper\'s total is the old one or a cent under', async () => {
    const prices = [0, 32, 49, 50, 183, 500, 999, 2000, 6000, 19999, 59999];
    const amounts = [0, 1, 2, 5, 31, 32, 50, 99, 300, 600, 1217, 1300, 5000, 25000, 99999];
    const rows = prices.flatMap((p) => amounts.map((s) => ({ id: `ship-sweep-${p}-${s}`, p, s })));
    await env.DB.batch(rows.map(({ id, p, s }) => env.DB.prepare(`INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents, metadata_json)
      VALUES (?, 'x', 'furniture', '#123456', 1, 1, 1, ?, ?)`).bind(id, p, JSON.stringify({ shippingZones: ['us', 'canada'], shippingZoneCosts: { us: s, canada: s + 700 }, shippingUsRegionCosts: { west: s + 250 } }))));
    await runMigration();
    const { results } = await env.DB.prepare("SELECT template_id AS id, metadata_json AS m FROM catalog_templates WHERE template_id LIKE 'ship-sweep-%'").all();
    expect(results).toHaveLength(rows.length);
    const wrong = [];
    for (const row of results) {
      const [, , p, s] = row.id.split('-').map(Number);
      const stored = JSON.parse(row.m);
      const want = { us: firstAmountBankSide(p, s), canada: firstAmountBankSide(p, s + 700) };
      if (stored.shippingZoneCosts.us !== want.us || stored.shippingZoneCosts.canada !== want.canada || stored.shippingUsRegionCosts.west !== firstAmountBankSide(p, s + 250)) wrong.push(`${row.id}: ${row.m}`);
      // Where the sum has a bank price, the total a card pays under the model is the total shown today, or one cent under it.
      for (const [amount, bankSide] of [[s, stored.shippingZoneCosts.us], [s + 700, stored.shippingZoneCosts.canada]]) {
        if (amount > 0 && bankPriceCents(p + amount) - bankPriceCents(p) > 0) {
          const shown = cardTotalCents(bankPriceCents(p) + bankSide);
          if (shown !== p + amount && shown !== p + amount - 1) wrong.push(`${row.id}: a shopper would see ${shown} for ${p + amount}`);
        }
      }
      if (s === 0 && stored.shippingZoneCosts.us !== 0) wrong.push(`${row.id}: a free amount did not stay free`);
    }
    expect(wrong).toEqual([]);
  });

  it('an amount for each additional product is scaled, and never above the converted first amount it sits under', async () => {
    await insert('ship-more-zone', 2000, { shippingZoneCosts: { us: 600, canada: 1500 }, shippingZoneAdditionalCosts: { us: 600, canada: 400 } });
    await insert('ship-more-region', 2000, { shippingZoneCosts: { us: 600 }, shippingUsRegionCosts: { west: 900 }, shippingUsRegionAdditionalCosts: { west: 900, east: 600, south: 100 } });
    await runMigration();
    const zone = await metadataOf('ship-more-zone');
    const first = { us: firstAmountBankSide(2000, 600), canada: firstAmountBankSide(2000, 1500) };
    expect(zone.shippingZoneCosts).toEqual(first);
    // "The same as the first" stays the same as the first; a lower one is scaled.
    expect(zone.shippingZoneAdditionalCosts).toEqual({ us: Math.min(scaled(600), first.us), canada: scaled(400) });
    expect(zone.shippingZoneAdditionalCosts.us).toBeLessThanOrEqual(zone.shippingZoneCosts.us);
    const region = await metadataOf('ship-more-region');
    const west = firstAmountBankSide(2000, 900);
    expect(region.shippingUsRegionCosts).toEqual({ west });
    // West sits under its own regional amount; East and South have none, so they sit under the United States zone's.
    expect(region.shippingUsRegionAdditionalCosts).toEqual({ west: Math.min(scaled(900), west), east: Math.min(scaled(600), first.us), south: scaled(100) });
    // Where the scaled figure would come out a cent above the converted first amount, the first amount is the limit: at $1.83 with
    // $12.17 the first amount becomes $11.93 and the plain scaling of $12.17 is $11.94.
    await insert('ship-more-cap', 183, {
      shippingZoneCosts: { us: 1217 }, shippingZoneAdditionalCosts: { us: 1217 },
      shippingUsRegionCosts: { west: 1217 }, shippingUsRegionAdditionalCosts: { west: 1217, east: 1217 },
    });
    await runMigration();
    const cap = await metadataOf('ship-more-cap');
    expect([scaled(1217), firstAmountBankSide(183, 1217)]).toEqual([1194, 1193]);
    expect(cap).toEqual({
      shippingZoneCosts: { us: 1193 }, shippingZoneAdditionalCosts: { us: 1193 },
      shippingUsRegionCosts: { west: 1193 }, shippingUsRegionAdditionalCosts: { west: 1193, east: 1193 },
    });
  });

  it('leaves alone a product typed by bank, a product with no shipping amounts, an amount that is not whole cents, and metadata that is not JSON', async () => {
    await insert('ship-leave-bank', 2070, { shippingZoneCosts: { us: 600 } }, 'bank');
    await insert('ship-leave-none', 2000, { description: 'No shipping amounts.', shippingZones: ['us'] });
    await insert('ship-leave-odd', 2000, { shippingZoneCosts: { us: 12.5, canada: 'ten', europe: null, mexico: 800 } });
    const before = (await env.DB.prepare("SELECT metadata_json AS m FROM catalog_templates WHERE template_id = 'ship-leave-none'").first()).m;
    let badJson = true;
    try { await insert('ship-leave-notjson', 2000, 'not json at all'); } catch { badJson = false; } // refused where the table checks it; converted round where it does not
    await runMigration();
    expect((await metadataOf('ship-leave-bank')).shippingZoneCosts).toEqual({ us: 600 });
    expect((await env.DB.prepare("SELECT metadata_json AS m FROM catalog_templates WHERE template_id = 'ship-leave-none'").first()).m).toBe(before);
    expect((await metadataOf('ship-leave-odd')).shippingZoneCosts).toEqual({ us: 12.5, canada: 'ten', europe: null, mexico: firstAmountBankSide(2000, 800) });
    if (badJson) expect((await env.DB.prepare("SELECT metadata_json AS m FROM catalog_templates WHERE template_id = 'ship-leave-notjson'").first()).m).toBe('not json at all');
    const kept = (await env.DB.prepare("SELECT template_id FROM shipping_amounts_before_price_model WHERE template_id LIKE 'ship-leave-%' ORDER BY template_id").all()).results.map((row) => row.template_id);
    expect(kept).toEqual(['ship-leave-odd']); // only what the migration could change is kept
  });
});
