// #5912 slice 1: every change to a builder's higgle balance leaves one exact line, whichever statement made it, and the lines add up.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { SHARE_UNITS_PER_CENT as U } from '../shared/money.js';
import { creditFractionStatement, debitFractionStatement } from './lib/builder-share.js';
import { withLedgerNote, ledgerNote, LEDGER_KINDS } from './lib/higgles-ledger.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

async function makeBuilder(cents = 0, units = 0) {
  const id = `ledger-test-${crypto.randomUUID()}`;
  await env.DB.prepare('INSERT INTO builders (builder_id, label, higgles_balance_cents, higgles_fraction_units) VALUES (?, ?, ?, ?)')
    .bind(id, id.slice(-12), cents, units).run();
  return id;
}
const lines = async (id) => (await env.DB.prepare('SELECT * FROM higgles_balance_changes WHERE builder_id = ? ORDER BY change_id').bind(id).all()).results;
const exact = async (id) => {
  const row = await env.DB.prepare('SELECT higgles_balance_cents AS c, higgles_fraction_units AS u FROM builders WHERE builder_id = ?').bind(id).first();
  return row.c * U + row.u;
};

describe('higgles_balance_changes (#5912)', () => {
  it('records one exact line for a plain balance update, with the balance after it', async () => {
    const id = await makeBuilder(100, 0);
    expect(await lines(id)).toEqual([]); // creating the builder is not a change
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + 25 WHERE builder_id = ?').bind(id).run();
    const [line] = await lines(id);
    expect(line).toMatchObject({ builder_id: id, delta_units: 25 * U, balance_after_cents: 125, fraction_after_units: 0, kind: null });
  });

  it('records nothing when an update leaves the exact balance as it was', async () => {
    const id = await makeBuilder(10, 5);
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents WHERE builder_id = ?').bind(id).run();
    await env.DB.prepare('UPDATE builders SET label = label || ? WHERE builder_id = ?').bind('x', id).run();
    expect(await lines(id)).toEqual([]);
  });

  it('adds up to the exact balance through credits, debits that borrow a cent, and a negative balance', async () => {
    const id = await makeBuilder(0, 0);
    const steps = [['credit', U / 3], ['credit', U / 3], ['credit', U / 3 + 5], ['debit', U / 2], ['debit', 3 * U], ['credit', 7 * U + 11]];
    for (const [way, units] of steps) {
      await (way === 'credit' ? creditFractionStatement(env.DB, id, Math.floor(units)) : debitFractionStatement(env.DB, id, Math.floor(units))).run();
    }
    const rows = await lines(id);
    expect(rows.length).toBe(steps.length);
    expect(rows.reduce((sum, r) => sum + r.delta_units, 0)).toBe(await exact(id));
    const last = rows[rows.length - 1];
    expect(last.balance_after_cents * U + last.fraction_after_units).toBe(await exact(id));
  });

  it('names a change through the helper inside a batch, and the note never outlives the batch', async () => {
    const id = await makeBuilder(0, 0);
    const credit = () => env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + 50 WHERE builder_id = ?').bind(id);
    await env.DB.batch(withLedgerNote(env.DB, id, { kind: 'sale', purchaseId: 'p-1', landletId: 'l-1' }, [credit()]));
    const [line] = await lines(id);
    expect(line).toMatchObject({ kind: 'sale', purchase_id: 'p-1', landlet_id: 'l-1', delta_units: 50 * U });
    expect((await env.DB.prepare('SELECT count(*) AS n FROM higgles_change_notes WHERE builder_id = ?').bind(id).first()).n).toBe(0);
    await credit().run(); // a later change with no note is not given the earlier one's name
    expect((await lines(id))[1].kind).toBe(null);
  });

  it('a guarded statement that changes nothing writes no line and leaves no note behind', async () => {
    const id = await makeBuilder(5, 0);
    const guarded = env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + 9 WHERE builder_id = ? AND higgles_balance_cents = 999').bind(id);
    await env.DB.batch(withLedgerNote(env.DB, id, { kind: 'refund', purchaseId: 'p-2' }, [guarded]));
    expect(await lines(id)).toEqual([]);
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + 1 WHERE builder_id = ?').bind(id).run();
    expect((await lines(id))[0].kind).toBe(null);
  });

  it('refuses a kind it does not know, and passes the statements through when there is no builder', () => {
    expect(() => withLedgerNote(env.DB, 'b', { kind: 'nonsense' }, [])).toThrow(TypeError);
    const stmts = [{}];
    expect(withLedgerNote(env.DB, null, { kind: LEDGER_KINDS[0] }, stmts)).toBe(stmts);
  });

  it('does nothing, rather than failing the batch, for a builder who has just gone (second read of #5930)', async () => {
    const { open, close } = ledgerNote(env.DB, 'builder-that-is-gone', { kind: 'sale', purchaseId: 'p-gone' });
    const other = env.DB.prepare('SELECT 1 AS ok');
    const results = await env.DB.batch([open, other, close]);
    expect(results[1].results[0].ok).toBe(1);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM higgles_change_notes WHERE builder_id = ?').bind('builder-that-is-gone').first()).n).toBe(0);
  });

  it('goes with the builder when the builder is deleted', async () => {
    const id = await makeBuilder(0, 0);
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = 3 WHERE builder_id = ?').bind(id).run();
    expect((await lines(id)).length).toBe(1);
    await env.DB.prepare('DELETE FROM builders WHERE builder_id = ?').bind(id).run();
    expect(await lines(id)).toEqual([]);
  });
});

// #5912 slice 3: a redemption the builder cannot cover claims nothing, writes no line and leaves no note behind.
describe('redemption (#5912)', () => {
  it('a claim the balance does not cover leaves no line and no note', async () => {
    const { claimOrResumeBuilderRedemption } = await import('./lib/seller-payouts-tax.js');
    const id = await makeBuilder(100, 0);
    const out = await claimOrResumeBuilderRedemption(env.DB, id, 300);
    expect(out).toEqual({ redemption: null, resumed: false });
    expect(await lines(id)).toEqual([]);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM higgles_change_notes WHERE builder_id = ?').bind(id).first()).n).toBe(0);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM higgles_redemptions WHERE builder_id = ?').bind(id).first()).n).toBe(0);
  });
});
