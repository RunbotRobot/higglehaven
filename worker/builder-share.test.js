// #5248: a builder's share of a sale is exact. The split always adds up to the commission, the running total never drifts
// from the exact fraction of the commissions, and the two statements that move a builder's carry agree with the pure model
// to the last unit (credit, debit with a borrow, a balance that goes negative).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SHARE_UNITS_PER_CENT as U, builderShareOfSale, purchaseFractionUnits, fractionTakenTarget, moveCarry,
  creditFractionStatement, debitFractionStatement, settleFractionStatements,
} from './lib/builder-share.js';
import { formatCentsExact } from '../shared/money.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const HALF = { num: 1, den: 2 };
const THIRD = { num: 1, den: 3 };

// A small seeded generator, so a failure names a sale that can be run again.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

describe('builderShareOfSale', () => {
  it("is half a cent on the owner's 50 cent sale, and the platform gets the other half", () => {
    const share = builderShareOfSale({ totalCents: 50, commissionCents: 1, split: HALF });
    expect(share).toEqual({
      builderShareUnits: U / 2, builderShareCents: 0, builderFractionUnits: U / 2, platformShareUnits: U / 2, platformShareCents: 1,
    });
  });

  it('gives whole cents exactly as before when the commission splits evenly', () => {
    const share = builderShareOfSale({ totalCents: 2400, commissionCents: 48, split: HALF });
    expect(share.builderShareCents).toBe(24);
    expect(share.builderFractionUnits).toBe(0);
    expect(share.platformShareCents).toBe(24);
  });

  it('always adds up to the commission, never exceeds it, and never gives a negative share (both splits)', () => {
    const random = seeded(5248);
    for (let i = 0; i < 20000; i += 1) {
      const split = i % 2 ? HALF : THIRD;
      const rate = i % 2 ? 0.02 : 0.03;
      const totalCents = Math.floor(random() * (i % 5 === 0 ? 100_000_000 : 5000));
      const commissionCents = Math.round(totalCents * rate);
      const s = builderShareOfSale({ totalCents, commissionCents, split });
      const label = `total ${totalCents}, commission ${commissionCents}, split 1/${split.den}`;
      expect(s.builderShareUnits + s.platformShareUnits, label).toBe(commissionCents * U);
      expect(s.builderShareUnits, label).toBeGreaterThanOrEqual(0);
      expect(s.platformShareUnits, label).toBeGreaterThanOrEqual(0);
      expect(s.builderShareCents * U + s.builderFractionUnits, label).toBe(s.builderShareUnits);
      expect(s.builderFractionUnits, label).toBeLessThan(U);
      expect(s.builderShareCents + s.platformShareCents, label).toBe(commissionCents);
      expect(Number.isInteger(s.builderShareUnits), label).toBe(true);
    }
  });

  it('never credits more than the commission, even where the 0.5% floor would (a sale too small to carry a commission)', () => {
    expect(builderShareOfSale({ totalCents: 24, commissionCents: 0, split: HALF }).builderShareUnits).toBe(0);
    // A low commission rate: the floor lifts the builder to 0.5% of the total, capped at the whole commission.
    expect(builderShareOfSale({ totalCents: 1000, commissionCents: 6, split: HALF }).builderShareUnits).toBe(5 * U);
    expect(builderShareOfSale({ totalCents: 1000, commissionCents: 4, split: HALF }).builderShareUnits).toBe(4 * U);
  });

  it('over ten thousand small sales the builder is within one cent of the exact fraction of the commissions', () => {
    for (const [split, rate] of [[HALF, 0.02], [THIRD, 0.03]]) {
      const random = seeded(split.den);
      let balance = { cents: 0, units: 0 };
      let commissionTotal = 0;
      let oldWay = 0;
      for (let i = 0; i < 10000; i += 1) {
        const totalCents = 25 + Math.floor(random() * 300);
        const commissionCents = Math.round(totalCents * rate);
        const s = builderShareOfSale({ totalCents, commissionCents, split });
        balance = moveCarry({ cents: balance.cents + s.builderShareCents, units: balance.units }, s.builderFractionUnits);
        commissionTotal += commissionCents;
        oldWay += Math.round(commissionCents * (split.num / split.den));
      }
      const exactCents = (commissionTotal * split.num) / split.den;
      const builderCents = balance.cents + balance.units / U;
      expect(Math.abs(builderCents - exactCents), `split 1/${split.den}`).toBeLessThan(1);
      expect(builderCents, `split 1/${split.den}`).toBeLessThanOrEqual(exactCents);
      // What the old per-sale rounding paid on the live half split: every odd commission gave the builder the extra half cent.
      if (split === HALF) expect(oldWay - exactCents).toBeGreaterThan(1000);
    }
  });
});

describe('the under-a-cent part of a stored purchase', () => {
  it('is nothing for a row from before the exact share, and is clamped to under a cent', () => {
    expect(purchaseFractionUnits({ builder_share_cents: 1, builder_share_units: null })).toBe(0);
    expect(purchaseFractionUnits({ builder_share_cents: 1 })).toBe(0);
    expect(purchaseFractionUnits({ builder_share_cents: 0, builder_share_units: U / 2 })).toBe(U / 2);
    expect(purchaseFractionUnits({ builder_share_cents: 3, builder_share_units: 3 * U + 250000 })).toBe(250000);
    expect(purchaseFractionUnits({ builder_share_cents: 0, builder_share_units: 9 * U })).toBe(U - 1);
    expect(purchaseFractionUnits({ builder_share_cents: 5, builder_share_units: 0 })).toBe(0);
  });

  it('is taken back in proportion to what was refunded, all of it on a full refund', () => {
    expect(fractionTakenTarget(500000, 0, 50)).toBe(0);
    expect(fractionTakenTarget(500000, 25, 50)).toBe(250000);
    expect(fractionTakenTarget(500000, 50, 50)).toBe(500000);
    expect(fractionTakenTarget(500000, 80, 50)).toBe(500000);
    expect(fractionTakenTarget(333333, 1, 3)).toBe(111111);
    expect(fractionTakenTarget(0, 25, 50)).toBe(0);
    expect(fractionTakenTarget(500000, 10, 0)).toBe(500000);
  });
});

describe('moveCarry', () => {
  it('carries a cent up, borrows a cent down, and keeps the carry within a cent', () => {
    expect(moveCarry({ cents: 0, units: 500000 }, 500000)).toEqual({ cents: 1, units: 0 });
    expect(moveCarry({ cents: 3, units: 900000 }, 2 * U + 200000)).toEqual({ cents: 6, units: 100000 });
    expect(moveCarry({ cents: 1, units: 0 }, -500000)).toEqual({ cents: 0, units: 500000 });
    expect(moveCarry({ cents: 0, units: 0 }, -500000)).toEqual({ cents: -1, units: 500000 });
    expect(moveCarry({ cents: 0, units: 250000 }, -250000)).toEqual({ cents: 0, units: 0 });
  });
});

async function makeBuilder(cents = 0, units = 0) {
  const id = `builder-share-test-${crypto.randomUUID()}`;
  await env.DB.prepare('INSERT INTO builders (builder_id, label, higgles_balance_cents, higgles_fraction_units) VALUES (?, ?, ?, ?)')
    .bind(id, id.slice(-12), cents, units).run();
  return id;
}
async function readBuilder(id) {
  const row = await env.DB.prepare('SELECT higgles_balance_cents AS cents, higgles_fraction_units AS units FROM builders WHERE builder_id = ?').bind(id).first();
  return { cents: row.cents, units: row.units };
}

describe('the statements that move a builder\'s carry', () => {
  it('agree with the pure model over a few hundred random credits and debits, through a negative balance', async () => {
    const id = await makeBuilder(2, 0);
    const random = seeded(77);
    let model = { cents: 2, units: 0 };
    for (let i = 0; i < 300; i += 1) {
      const units = Math.floor(random() * (i % 7 === 0 ? 3 * U : U));
      const credit = random() < 0.45;
      await (credit ? creditFractionStatement(env.DB, id, units) : debitFractionStatement(env.DB, id, units)).run();
      model = moveCarry(model, credit ? units : -units);
      if (i % 25 === 0 || i === 299) expect(await readBuilder(id), `step ${i}`).toEqual(model);
    }
    const after = await readBuilder(id);
    expect(after).toEqual(model);
    expect(Number.isInteger(after.cents)).toBe(true);
    expect(after.units).toBeGreaterThanOrEqual(0);
    expect(after.units).toBeLessThan(U);
    // Stored as whole numbers, not as a float that happens to print like one.
    const kinds = await env.DB.prepare('SELECT typeof(higgles_balance_cents) AS c, typeof(higgles_fraction_units) AS u FROM builders WHERE builder_id = ?').bind(id).first();
    expect(kinds).toEqual({ c: 'integer', u: 'integer' });
  });

  it('two half-cent sales make one whole cent in the balance', async () => {
    const id = await makeBuilder();
    await creditFractionStatement(env.DB, id, U / 2).run();
    expect(await readBuilder(id)).toEqual({ cents: 0, units: U / 2 });
    await creditFractionStatement(env.DB, id, U / 2).run();
    expect(await readBuilder(id)).toEqual({ cents: 1, units: 0 });
  });
});

describe('settleFractionStatements', () => {
  async function makePurchase(builderId, takenUnits = 0) {
    const id = `purchase-share-test-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents,
        commission_cents, builder_share_cents, platform_share_cents, builder_share_units, builder_fraction_taken_units)
      VALUES (?, 'instance-x', 'template-x', ?, 50, 1, 50, 1, 0, 1, ?, ?)
    `).bind(id, builderId, U / 2, takenUnits).run();
    return id;
  }
  const taken = async (purchaseId) => (await env.DB.prepare('SELECT builder_fraction_taken_units AS t FROM purchases WHERE purchase_id = ?').bind(purchaseId).first()).t;

  it('a refund takes the fraction back and a second delivery of the same refund changes nothing', async () => {
    const builderId = await makeBuilder(0, U / 2);
    const purchaseId = await makePurchase(builderId);
    const refund = () => env.DB.batch(settleFractionStatements(env.DB, { purchaseId, builderId, fromTakenUnits: 0, toTakenUnits: U / 2 }));
    await refund();
    expect(await readBuilder(builderId)).toEqual({ cents: 0, units: 0 });
    expect(await taken(purchaseId)).toBe(U / 2);
    await refund();
    expect(await readBuilder(builderId)).toEqual({ cents: 0, units: 0 });
  });

  it('a partial refund takes its part, the full refund the rest, and a dispute won gives back what the dispute took', async () => {
    const builderId = await makeBuilder(4, U / 2);
    const purchaseId = await makePurchase(builderId);
    await env.DB.batch(settleFractionStatements(env.DB, { purchaseId, builderId, fromTakenUnits: 0, toTakenUnits: 200000 }));
    expect(await readBuilder(builderId)).toEqual({ cents: 4, units: 300000 });
    await env.DB.batch(settleFractionStatements(env.DB, { purchaseId, builderId, fromTakenUnits: 200000, toTakenUnits: U / 2 }));
    expect(await readBuilder(builderId)).toEqual({ cents: 4, units: 0 });
    await env.DB.batch(settleFractionStatements(env.DB, { purchaseId, builderId, fromTakenUnits: U / 2, toTakenUnits: 200000 }));
    expect(await readBuilder(builderId)).toEqual({ cents: 4, units: 300000 });
    expect(await taken(purchaseId)).toBe(200000);
  });

  it('borrows a cent when the carry is short (the builder has since been paid the cent it rolled into)', async () => {
    const builderId = await makeBuilder(1, 0);
    const purchaseId = await makePurchase(builderId);
    await env.DB.batch(settleFractionStatements(env.DB, { purchaseId, builderId, fromTakenUnits: 0, toTakenUnits: U / 2 }));
    expect(await readBuilder(builderId)).toEqual({ cents: 0, units: U / 2 });
  });

  it('is nothing to do when the figure is already there, or there is no builder', () => {
    expect(settleFractionStatements(env.DB, { purchaseId: 'p', builderId: 'b', fromTakenUnits: 5, toTakenUnits: 5 })).toEqual([]);
    expect(settleFractionStatements(env.DB, { purchaseId: 'p', builderId: null, fromTakenUnits: 0, toTakenUnits: 5 })).toEqual([]);
  });
});

describe('formatCentsExact', () => {
  it.each([
    [U / 2, '$0.005'],
    [0, '$0.00'],
    [U, '$0.01'],
    [U + U / 2, '$0.015'],
    [Math.floor(U / 3), '$0.0033'],
    [24 * U, '$0.24'],
    [123456 * U + 250000, '$1,234.5625'],
    [100, 'less than $0.0001'],
    [-U / 2, '-$0.005'],
    [U / 10, '$0.001'],
  ])('%s units reads %s', (units, text) => {
    expect(formatCentsExact(units, U)).toBe(text);
  });

  it('never reads as more than was earned', () => {
    expect(formatCentsExact(U - 1, U)).toBe('$0.0099');
    expect(formatCentsExact(2 * U - 1, U)).toBe('$0.0199');
  });
});
