import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';
import { withLedgerNote } from './lib/higgles-ledger.js';

// #5912: the read route over the higgle balance ledger.
let owner;
let other;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  owner = await signupBuilder('hg-hist-owner');
  other = await signupBuilder('hg-hist-other');
});

const add = (builderId, cents, units = 0) => env.DB.prepare(
  'UPDATE builders SET higgles_balance_cents = higgles_balance_cents + ?, higgles_fraction_units = ? WHERE builder_id = ?',
).bind(cents, units, builderId);

describe('GET /api/builders/me/higgles-history (#5912)', () => {
  it('lists the builder\'s own lines newest first with the kind and exact change, and only theirs', async () => {
    await env.DB.batch(withLedgerNote(env.DB, owner.builderId, { kind: 'admin_grant' }, [add(owner.builderId, 100)]));
    await env.DB.batch([add(owner.builderId, 5, 250000)]);
    await env.DB.batch([add(other.builderId, 999)]);
    const { response, body } = await api('/builders/me/higgles-history', owner.session());
    expect(response.status).toBe(200);
    expect(body.changes.map((c) => [c.kind, c.deltaUnits, c.deltaCents])).toEqual([[null, 5250000, 5], ['admin_grant', 100000000, 100]]);
    expect(body.changes[0].balanceAfterCents).toBe(105);
    expect(body.changes[0].balanceAfterUnits).toBe(250000);
    expect(body.nextCursor).toBeNull();
    // The other builder's 999 cents is in no line. Asked of the numbers, not of the whole answer as text: a line's time ends in
    // ".999Z" one run in a thousand, and did on a run of #6061, which failed here with nothing wrong.
    expect(body.changes.flatMap((c) => [c.deltaCents, c.balanceAfterCents])).not.toContain(999);
  });

  it('pages by the limit and refuses a cursor it did not make', async () => {
    const first = await api('/builders/me/higgles-history?limit=1', owner.session());
    expect(first.body.changes).toHaveLength(1);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await api(`/builders/me/higgles-history?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`, owner.session());
    expect(second.body.changes.map((c) => c.kind)).toEqual(['admin_grant']);
    expect(second.body.nextCursor).toBeNull();
    const bad = await api(`/builders/me/higgles-history?cursor=${encodeURIComponent(btoa(JSON.stringify(['x', 'drop'])))}`, owner.session());
    expect(bad.response.status).toBe(400);
  });

  it('needs a signed-in account', async () => {
    const { response } = await api('/builders/me/higgles-history');
    expect(response.status).toBe(401);
  });
});
