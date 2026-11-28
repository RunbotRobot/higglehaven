// #4709: GET /api/builders/me/higgles-earnings: the signed-in builder's own earnings, newest first, read-only.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function event(id, builderId, cents, createdAt, purchaseId = null) {
  await env.DB.prepare('INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents, created_at, purchase_id) VALUES (?, ?, ?, ?, ?)')
    .bind(id, builderId, cents, createdAt, purchaseId).run();
}

describe('my higgles earnings (#4709)', () => {
  it('refuses without a session', async () => {
    expect((await api('/builders/me/higgles-earnings')).response.status).toBe(401);
  });

  it('lists only my own events, newest first, with the kind of each', async () => {
    const mine = await signupBuilder('he-mine');
    const other = await signupBuilder('he-other');
    await event('earnings-auction-a1', mine.builderId, 500, '2026-11-01T10:00:00.000Z');
    await event('admin-grant-x', mine.builderId, 200, '2026-11-02T10:00:00.000Z');
    await event('theirs', other.builderId, 900, '2026-11-03T10:00:00.000Z');
    const { response, body } = await api('/builders/me/higgles-earnings', mine.session());
    expect(response.status).toBe(200);
    expect(body.events.map((e) => [e.eventId, e.kind, e.amountCents])).toEqual([
      ['admin-grant-x', 'grant', 200],
      ['earnings-auction-a1', 'auction', 500],
    ]);
    expect(body.nextCursor).toBeNull();
  });

  it('pages by limit and cursor without repeating or skipping a row', async () => {
    const person = await signupBuilder('he-pages');
    for (let i = 1; i <= 5; i += 1) await event(`admin-grant-p${i}`, person.builderId, i, `2026-11-0${i}T10:00:00.000Z`);
    const first = await api('/builders/me/higgles-earnings?limit=2', person.session());
    expect(first.body.events.map((e) => e.amountCents)).toEqual([5, 4]);
    const second = await api(`/builders/me/higgles-earnings?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`, person.session());
    expect(second.body.events.map((e) => e.amountCents)).toEqual([3, 2]);
    const third = await api(`/builders/me/higgles-earnings?limit=2&cursor=${encodeURIComponent(second.body.nextCursor)}`, person.session());
    expect(third.body.events.map((e) => e.amountCents)).toEqual([1]);
    expect(third.body.nextCursor).toBeNull();
  });

  it('is read-only: other methods are refused', async () => {
    const person = await signupBuilder('he-ro');
    const { response } = await api('/builders/me/higgles-earnings', person.session({ method: 'POST', body: '{}' }));
    expect(response.status).toBe(405);
  });
});
