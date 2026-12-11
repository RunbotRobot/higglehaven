import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

// #4709: the list of what a builder's higgles are made of.
let owner;
let other;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  owner = await signupBuilder('hg-earn-owner');
  other = await signupBuilder('hg-earn-other');
});

async function event(builderId, eventId, cents, createdAt, purchaseId = null) {
  await env.DB.prepare('INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents, created_at, purchase_id) VALUES (?, ?, ?, ?, ?)')
    .bind(eventId, builderId, cents, createdAt, purchaseId).run();
}
async function purchase(id, builderId, productName) {
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, product_name)
    VALUES (?, 'i', 't', ?, 500, 1, 500, 10, 5, 5, ?)
  `).bind(id, builderId, productName).run();
}

describe('GET /api/builders/me/higgles-earnings (#4709)', () => {
  it('#5248: a sale that gave less than a cent carries its part under a cent, so the line is not $0.00', async () => {
    const tiny = await signupBuilder('hg-earn-tiny');
    await purchase('hg-earn-tiny-p', tiny.builderId, 'Paper Clip');
    await env.DB.prepare('INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents, amount_units, created_at, purchase_id) VALUES (?, ?, 0, 500000, ?, ?)')
      .bind('earnings-tiny', tiny.builderId, '2026-12-11T10:00:00.000Z', 'hg-earn-tiny-p').run();
    await event(tiny.builderId, 'earnings-whole', 5, '2026-12-10T10:00:00.000Z', 'hg-earn-tiny-p');
    const { body } = await api('/builders/me/higgles-earnings', tiny.session());
    expect(body.earnings.map((e) => [e.amountCents, e.amountUnits])).toEqual([[0, 500000], [5, 0]]);
  });

  it('lists the builder\'s own earnings newest first, each with its source and the product sold, and only theirs', async () => {
    await purchase('hg-earn-p1', owner.builderId, 'Oak Bookshelf');
    await event(owner.builderId, 'earnings-aaa', 5, '2026-11-01T10:00:00.000Z', 'hg-earn-p1');
    await event(owner.builderId, 'admin-grant-1', 100, '2026-11-02T10:00:00.000Z');
    await event(owner.builderId, 'earnings-auction-x', 250, '2026-11-03T10:00:00.000Z');
    await event(other.builderId, 'earnings-zzz', 999, '2026-11-04T10:00:00.000Z');

    const { response, body } = await api('/builders/me/higgles-earnings', owner.session());
    expect(response.status).toBe(200);
    expect(body.earnings.map((e) => [e.source, e.amountCents, e.productName])).toEqual([
      ['auction', 250, null], ['grant', 100, null], ['sale', 5, 'Oak Bookshelf'],
    ]);
    expect(body.nextCursor).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/999|buyer|payment/i);
  });

  it('pages by the limit it is given and says what is still held, soonest first, on the first page only', async () => {
    await env.DB.prepare('INSERT INTO commission_holds (hold_id, purchase_id, builder_id, amount_cents, release_at) VALUES (?, ?, ?, ?, ?)')
      .bind('hg-hold-2', 'hg-earn-p1', owner.builderId, 40, '2026-12-20T00:00:00.000Z').run();
    await env.DB.prepare('INSERT INTO commission_holds (hold_id, purchase_id, builder_id, amount_cents, release_at) VALUES (?, ?, ?, ?, ?)')
      .bind('hg-hold-1', 'hg-earn-p1', owner.builderId, 30, '2026-12-10T00:00:00.000Z').run();
    await env.DB.prepare('INSERT INTO commission_holds (hold_id, purchase_id, builder_id, amount_cents, release_at, released_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('hg-hold-done', 'hg-earn-p1', owner.builderId, 70, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z').run();

    const first = await api('/builders/me/higgles-earnings?limit=2', owner.session());
    expect(first.body.earnings).toHaveLength(2);
    expect(first.body.nextCursor).toBeTruthy();
    expect(first.body.holds.map((h) => [h.amountCents, h.releaseAt])).toEqual([[30, '2026-12-10T00:00:00.000Z'], [40, '2026-12-20T00:00:00.000Z']]);
    const second = await api(`/builders/me/higgles-earnings?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`, owner.session());
    expect(second.body.earnings.map((e) => e.source)).toEqual(['sale']);
    expect(second.body.nextCursor).toBeNull();
    expect(second.body.holds).toEqual([]);
  });

  it('needs a signed-in account', async () => {
    expect((await api('/builders/me/higgles-earnings')).response.status).toBe(401);
  });
});
