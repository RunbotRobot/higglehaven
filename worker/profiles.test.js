import {
  applyD1Migrations, env, SELF,
} from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import {
  api, extractSessionCookie, withSession, signup, signupBuilder, signupSeller, glbFile, signupAdmin,
  createGreenbeltLandletAs,
} from './test-helpers.js';

// Shared across every test that needs to act as an admin (world/land-
// candidate tooling — see requireAdmin in worker/index.js) — one admin
// account for the whole file rather than a fresh one per test, since
// admin status carries no per-test state of its own to isolate.
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('shared-admin');
  adminSession = admin.session;
});

function createGreenbeltLandlet(landletId) {
  return createGreenbeltLandletAs(adminSession, landletId);
}

// #629: placing a bid now requires the bidder to actually hold enough
// higgles_balance_cents to cover it (see worker/index.js's
// handleAuctionBids/resolveAuction) — a fresh signupBuilder() starts at 0,
// so every test below that places a real bid funds its bidder first. Same
// pattern as stripe-connect.test.js's own creditHiggles helper: this SETs
// an absolute balance, not additive.
function fundHiggles(builder, amountCents = 100_000_000) {
  return env.DB.prepare('UPDATE builders SET higgles_balance_cents = ? WHERE builder_id = ?')
    .bind(amountCents, builder.builderId).run();
}

describe('Builders', () => {
  it('creates, lists, renames, and validates builders', async () => {
    const created = await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'Ada' }) });
    expect(created.response.status).toBe(201);
    expect(created.body.builder.label).toBe('Ada');
    expect(created.body.builder.builderId).toMatch(/^builder-/);

    const withId = await api('/builders', {
      method: 'POST', body: JSON.stringify({ builderId: 'builder-explicit-1', label: 'Grace' }),
    });
    expect(withId.response.status).toBe(201);
    expect(withId.body.builder.builderId).toBe('builder-explicit-1');

    const duplicate = await api('/builders', {
      method: 'POST', body: JSON.stringify({ builderId: 'builder-explicit-1', label: 'Grace again' }),
    });
    expect(duplicate.response.status).toBe(409);

    const list = await api('/builders');
    expect(list.response.status).toBe(200);
    expect(list.body.builders.map((b) => b.builderId)).toEqual(
      expect.arrayContaining([created.body.builder.builderId, 'builder-explicit-1']),
    );

    // Renaming requires a real session now — 'created' above is an
    // unlinked builder (no user account backs it), so there's no session
    // that could ever own it. A freshly signed-up builder exercises the
    // actual rename path instead.
    const renamer = await signupBuilder('rename-builder');
    const renamed = await api(`/builders/${renamer.builderId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'AdaLovelace' }),
    }));
    expect(renamed.response.status).toBe(200);
    expect(renamed.body.builder.label).toBe('AdaLovelace');

    const unauthenticatedRename = await api(`/builders/${renamer.builderId}`, {
      method: 'PATCH', body: JSON.stringify({ label: 'Someone else' }),
    });
    expect(unauthenticatedRename.response.status).toBe(401);

    const renameMissing = await api('/builders/builder-does-not-exist', renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'x' }),
    }));
    expect(renameMissing.response.status).toBe(404);
  });

  // #1187: "all accounts should be unique even when ignoring case" — two
  // real rows ("Runbot"/"runbot") made Shop mode's "built by X" label look
  // like the same builder despite owning different land.
  describe('label uniqueness, case-insensitive (#1187)', () => {
    it('rejects POST /builders with a label that collides case-insensitively with an existing one', async () => {
      await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'Unique Label Tester' }) });
      const collided = await api('/builders', {
        method: 'POST', body: JSON.stringify({ label: 'UNIQUE label tester' }),
      });
      expect(collided.response.status).toBe(409);
    });

    it('rejects renaming to a label another builder already holds, case-insensitively', async () => {
      await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'ExistingHolder' }) });
      const renamer = await signupBuilder('label-collision-renamer');
      const collided = await api(`/builders/${renamer.builderId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: 'existingHOLDER' }),
      }));
      expect(collided.response.status).toBe(409);
      // The rejected attempt must not have partially applied.
      const me = await api('/builders/me', renamer.session());
      expect(me.body.builder.label).not.toBe('existingHOLDER');
    });

    // #3142 (*One alias per person*): the builder label is a copy of the
    // account's username, so renaming sets both, and a name another account
    // already holds is refused whichever of the two tables holds it.
    it('renaming a builder sets the account username and the label together (#3142)', async () => {
      const renamer = await signupBuilder('one-alias-renamer');
      const renamed = await api(`/builders/${renamer.builderId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: 'OneAliasRenamed' }),
      }));
      expect(renamed.response.status).toBe(200);
      expect(renamed.body.builder.label).toBe('OneAliasRenamed');
      const me = await api('/auth/me', renamer.session());
      expect(me.body.user.username).toBe('OneAliasRenamed');

      const other = await signupBuilder('one-alias-other');
      const taken = await api(`/builders/${other.builderId}`, other.session({
        method: 'PATCH', body: JSON.stringify({ label: 'oneAliasRENAMED' }),
      }));
      expect(taken.response.status).toBe(409);
      const otherMe = await api('/auth/me', other.session());
      expect(otherMe.body.user.username).not.toBe('oneAliasRENAMED');
      expect((await api('/builders/me', other.session())).body.builder.label).not.toBe('oneAliasRENAMED');

      // #3142: the label is now the username, so a rename obeys signup's
      // 40-character username cap, not just the general 100-character one.
      const tooLong = await api(`/builders/${other.builderId}`, other.session({
        method: 'PATCH', body: JSON.stringify({ label: 'x'.repeat(41) }),
      }));
      expect(tooLong.response.status).toBe(400);
    });

    it('allows a case-only rename of a builder\'s own existing label', async () => {
      const renamer = await signupBuilder('label-self-case-rename');
      const original = renamer.builder.label;
      const renamed = await api(`/builders/${renamer.builderId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: original.toUpperCase() }),
      }));
      expect(renamed.response.status).toBe(200);
      expect(renamed.body.builder.label).toBe(original.toUpperCase());
    });
  });

  // #717 (sub-issue of #711): GET /builders?ids=... narrows the roster to
  // exactly the requested (and existing) builders, the batch lookup Shop
  // mode's per-landlet owner-label map needs once the unfiltered list gets
  // its own LIMIT (#715).
  it('filters GET /builders by a comma-separated ids param', async () => {
    const first = await signupBuilder('ids-filter-first');
    const second = await signupBuilder('ids-filter-second');
    await signupBuilder('ids-filter-third');

    const filtered = await api(`/builders?ids=${first.builderId},${second.builderId},builder-does-not-exist`);
    expect(filtered.response.status).toBe(200);
    expect(filtered.body.builders.map((b) => b.builderId).sort()).toEqual(
      [first.builderId, second.builderId].sort(),
    );

    const empty = await api('/builders?ids=');
    expect(empty.response.status).toBe(200);
    expect(empty.body.builders).toEqual([]);

    const tooMany = await api(`/builders?ids=${Array.from({ length: 201 }, (_, i) => `builder-${i}`).join(',')}`);
    expect(tooMany.response.status).toBe(400);
    expect(tooMany.body).toEqual({ error: 'ids must contain at most 200 items' });
  });

  // #716: a real server-side label lookup for the "Add friend" flow, so it
  // no longer has to pull the entire roster to find one match.
  it('filters GET /builders by an exact, case-insensitive label match, still returning every match', async () => {
    const noMatch = await api(`/builders?${new URLSearchParams({ label: 'Nobody Named This' })}`);
    expect(noMatch.response.status).toBe(200);
    expect(noMatch.body.builders).toEqual([]);

    const onlyMatch = await api('/builders', {
      method: 'POST', body: JSON.stringify({ label: 'UniqueLabelForFilterTest' }),
    });
    const found = await api(`/builders?${new URLSearchParams({ label: 'uniquelabelforfiltertest' })}`);
    expect(found.response.status).toBe(200);
    expect(found.body.builders.map((b) => b.builderId)).toEqual([onlyMatch.body.builder.builderId]);

    // #1187 now rejects creating a second builder with a colliding label
    // through POST /builders itself (see its own describe block below) —
    // but doesn't retroactively guarantee uniqueness against whatever
    // duplicate rows already exist (the exact real "Runbot"/"runbot" case
    // #1187 was filed over), so this filter still has to handle more than
    // one match. Seeded directly via env.DB instead of POST /builders,
    // since that's realistically the only way such a duplicate pair can
    // still come to exist going forward.
    const second = await api('/builders', {
      method: 'POST', body: JSON.stringify({ label: 'Shared Filter Label' }),
    });
    const thirdId = `builder-${crypto.randomUUID()}`;
    await env.DB.prepare('INSERT INTO builders (builder_id, label) VALUES (?, ?)')
      .bind(thirdId, 'Shared Filter Label').run();
    const ambiguous = await api(`/builders?${new URLSearchParams({ label: 'Shared Filter Label' })}`);
    expect(ambiguous.body.builders.map((b) => b.builderId)).toEqual(
      expect.arrayContaining([second.body.builder.builderId, thirdId]),
    );
    expect(ambiguous.body.builders).toHaveLength(2);
  });

  // #715 (sub-issue of #711): GET /builders is now cursor-paginated
  // (ascending on created_at/builder_id, same shape GET /auctions
  // already uses) instead of always returning everyone. Paging through
  // with a small limit should reassemble the exact same set (and order)
  // a single unbounded-looking call (well under the default 100 cap)
  // returns, with nextCursor turning null exactly on the last page.
  it('paginates GET /builders with an ascending cursor', async () => {
    await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'Pagination Fixture A' }) });
    await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'Pagination Fixture B' }) });
    await api('/builders', { method: 'POST', body: JSON.stringify({ label: 'Pagination Fixture C' }) });

    const whole = await api('/builders');
    expect(whole.body.nextCursor).toBeNull();

    const paged = [];
    let cursor;
    for (;;) {
      const query = new URLSearchParams({ limit: '1' });
      if (cursor) query.set('cursor', cursor);
      const page = await api(`/builders?${query}`);
      expect(page.response.status).toBe(200);
      expect(page.body.builders.length).toBeLessThanOrEqual(1);
      paged.push(...page.body.builders);
      if (!page.body.nextCursor) break;
      cursor = page.body.nextCursor;
    }
    expect(paged.map((b) => b.builderId)).toEqual(whole.body.builders.map((b) => b.builderId));
  });

  // #336/#325: prerequisite infrastructure for #325's inactivity-triggered
  // auctions — getOrCreateBuilderForUser bumps last_active_at every time a
  // session resolves *your* builder profile, mutation or not (per the
  // owner's #325 decision: "any login... even if only logging in for
  // shopping or selling" counts as activity). A builder created directly
  // via the DB (never through a real session, the way a pre-existing
  // dev-mode row comes to exist) still reads as NULL — matching
  // migrations/0067's own comment on why that should never be backdated to
  // a guess.
  it('bumps last_active_at on any resolved session (including a mere GET /builders/me), not on a DB-only row', async () => {
    const direct = await env.DB.prepare(
      "INSERT INTO builders (builder_id, label) VALUES ('builder-activity-test-direct', 'Direct row') RETURNING last_active_at",
    ).first();
    expect(direct.last_active_at).toBeNull();

    const builder = await signupBuilder('activity-test-builder'); // itself resolves /builders/me
    const afterSignup = await env.DB.prepare(
      'SELECT last_active_at FROM builders WHERE builder_id = ?',
    ).bind(builder.builderId).first();
    expect(afterSignup.last_active_at).not.toBeNull();
    expect(new Date(afterSignup.last_active_at).getTime()).toBeGreaterThan(Date.now() - 10000);
  });

  it('deleting a builder releases their claimed landlet and clears its build, keeping the shape', async () => {
    const builder = await signupBuilder('release-test-builder');

    await createGreenbeltLandlet('release-test-landlet');
    const claimed = await api('/landlets/release-test-landlet/claim', builder.session({ method: 'POST' }));
    expect(claimed.response.status).toBe(200);
    const originalPolygon = claimed.body.landlet.polygon;

    await api('/instances', builder.session({
      method: 'POST',
      body: JSON.stringify({ landletId: 'release-test-landlet', templateId: 'placeholder-tree', x: 1, y: 1 }),
    }));
    await api('/landlets/release-test-landlet/versions', builder.session({
      method: 'POST', body: JSON.stringify({ name: 'A build worth keeping' }),
    }));

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.releasedLandletIds).toEqual(['release-test-landlet']);

    const released = await api('/landlets/release-test-landlet');
    expect(released.body.landlet.status).toBe('greenbelt');
    expect(released.body.landlet.ownerBuilderId).toBeNull();
    expect(released.body.landlet.activeVersionId).toBeNull();
    expect(released.body.landlet.polygon).toEqual(originalPolygon);

    const instances = await api('/instances?landletId=release-test-landlet');
    expect(instances.body.instances).toEqual([]);
    const versions = await api('/landlets/release-test-landlet/versions');
    expect(versions.body.versions).toEqual([]);

    const gone = await api(`/builders/${builder.builderId}`);
    expect(gone.response.status).toBe(404);

    const someoneElse = await signupBuilder('release-test-reclaimer');
    const reclaimed = await api('/landlets/release-test-landlet/claim', someoneElse.session({ method: 'POST' }));
    expect(reclaimed.response.status).toBe(200);
  });

  // #1003: deleting a builder with a connected Stripe account used to leave
  // that acct_... id completely untracked -- the builder row disappears,
  // nothing anywhere records which account it even was. Owner-approved fix
  // (issue-1003 comment): the Stripe account itself is left alone, but its
  // id is snapshotted into retained_stripe_accounts first.
  it('snapshots a connected Stripe account into retained_stripe_accounts on builder deletion', async () => {
    const builder = await signupBuilder('retain-stripe-delete-builder');
    await env.DB.prepare(`
      UPDATE builders SET stripe_account_id = 'acct_retain_test_builder', stripe_onboarding_status = 'complete' WHERE builder_id = ?
    `).bind(builder.builderId).run();

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    const retained = await env.DB.prepare(
      'SELECT * FROM retained_stripe_accounts WHERE source = ? AND source_id = ?',
    ).bind('builder', builder.builderId).first();
    expect(retained).toMatchObject({
      source: 'builder',
      source_id: builder.builderId,
      stripe_account_id: 'acct_retain_test_builder',
      stripe_onboarding_status: 'complete',
    });
    expect(retained.deleted_at).toBeTruthy();
  });

  // #2246: releasedLandletIds used to be read off batchResults' own last
  // position, which the #1003 retained_stripe_accounts INSERT above shifts
  // whenever stripe_account_id is set -- landing on that INSERT's own
  // (RETURNING-less, always-empty) result instead of the landlets UPDATE's.
  // Neither sibling test above combines both conditions, which is exactly
  // why this went unnoticed: this one deliberately does.
  it('reports the real releasedLandletIds even when the deleted builder has a connected Stripe account', async () => {
    const builder = await signupBuilder('release-stripe-combo-builder');
    await env.DB.prepare(`
      UPDATE builders SET stripe_account_id = 'acct_release_combo_builder', stripe_onboarding_status = 'complete' WHERE builder_id = ?
    `).bind(builder.builderId).run();

    await createGreenbeltLandlet('release-stripe-combo-landlet');
    const claimed = await api('/landlets/release-stripe-combo-landlet/claim', builder.session({ method: 'POST' }));
    expect(claimed.response.status).toBe(200);

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.releasedLandletIds).toEqual(['release-stripe-combo-landlet']);

    const released = await api('/landlets/release-stripe-combo-landlet');
    expect(released.body.landlet.status).toBe('greenbelt');
    expect(released.body.landlet.ownerBuilderId).toBeNull();
  });

  it('does not snapshot anything on builder deletion when no Stripe account was ever connected', async () => {
    const builder = await signupBuilder('no-stripe-delete-builder');
    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    const retained = await env.DB.prepare(
      'SELECT * FROM retained_stripe_accounts WHERE source = ? AND source_id = ?',
    ).bind('builder', builder.builderId).first();
    expect(retained).toBeNull();
  });

  // #879: DELETE /api/builders/:id used to read the builder's claimed
  // landlets once, before its own db.batch() ran, and release exactly that
  // precomputed list — a landlet claimed by this same builder (e.g. a
  // second tab) in the gap between that read and the batch was invisible
  // to the release statements, leaving it permanently status='claimed'
  // with owner_builder_id pointing at a now-deleted builder row.
  //
  // #962: this used to fire the DELETE and the competing claim concurrently
  // via a real Promise.all, relying on non-deterministic interleaving to
  // actually land in the race window — confirmed flaky (failed 2 of 3
  // isolated runs on an unmodified main). The DELETE handler's own gap is
  // between requireSessionBuilder resolving (its own getOrCreateBuilderForUser
  // call's last_active_at UPDATE is the last statement it awaits) and the
  // handler's db.batch actually running -- no further awaits happen in
  // between. Injecting the competing claim's own atomic UPDATE right there,
  // the same env.DB.prepare hook technique this session's own #928/#958/
  // #959/#960/#961 tests use, deterministically lands it in that exact
  // window every run instead of hoping a real race does.
  it('never leaves a landlet dangling on a deleted builder when a claim races the deletion', async () => {
    const builder = await signupBuilder('race-delete-claim-builder');
    await createGreenbeltLandlet('race-delete-claim-existing-landlet');
    await api('/landlets/race-delete-claim-existing-landlet/claim', builder.session({ method: 'POST' }));
    await createGreenbeltLandlet('race-delete-claim-new-landlet');

    const originalPrepare = env.DB.prepare.bind(env.DB);
    let armed = true;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('UPDATE builders SET last_active_at')) {
        armed = false;
        originalPrepare(`
          UPDATE landlets SET status = 'claimed', owner_builder_id = ?,
            claimable_at = COALESCE(claimable_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE landlet_id = ? AND status = 'greenbelt' AND owner_builder_id IS NULL
        `).bind(builder.builderId, 'race-delete-claim-new-landlet').run();
      }
      return originalPrepare(sql);
    };
    let deleted;
    try {
      deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    } finally {
      env.DB.prepare = originalPrepare;
    }
    expect(deleted.response.status).toBe(200);

    // Whichever request effectively "won" the race, the landlet must never
    // end up dangling — claimed with an owner_builder_id no live builder
    // row holds. (It's fine, and expected, for the claim to legitimately
    // win via getOrCreateBuilderForUser transparently minting a fresh
    // builder profile for the same logged-in account once the old one is
    // gone — that's a real, valid new owner, not a dangling reference.)
    const newLandletRow = await env.DB.prepare(
      'SELECT status, owner_builder_id FROM landlets WHERE landlet_id = ?',
    ).bind('race-delete-claim-new-landlet').first();
    if (newLandletRow.owner_builder_id === null) {
      expect(newLandletRow.status).toBe('greenbelt');
    } else {
      const ownerStillExists = await env.DB.prepare('SELECT 1 FROM builders WHERE builder_id = ?')
        .bind(newLandletRow.owner_builder_id).first();
      expect(ownerStillExists).not.toBeNull();
    }
  });

  // #879's fix replaced a precomputed landlet-id list with a live subquery
  // scoped by owner_builder_id/status, evaluated inside the delete's own
  // batch — not exercised by the existing single-landlet release test
  // above. Two owned landlets confirms it isn't accidentally hardcoded to
  // "at most one." A builder can only ever directly claim one landlet
  // (the claim endpoint's own atomic guard blocks a second); a second one
  // is acquired via winning an auction instead, same as
  // "resolves a winning auction" elsewhere in this codebase's test suite.
  it('releases every landlet the builder currently owns, not just one', async () => {
    const builder = await signupBuilder('multi-release-builder');
    const seller = await signupBuilder('multi-release-seller');
    await createGreenbeltLandlet('multi-release-landlet-a');
    await api('/landlets/multi-release-landlet-a/claim', builder.session({ method: 'POST' }));
    await createGreenbeltLandlet('multi-release-landlet-b');
    await api('/landlets/multi-release-landlet-b/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/multi-release-landlet-b/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await env.DB.prepare(`UPDATE builders SET higgles_balance_cents = 10000, land_cap_m2 = 3000 WHERE builder_id = ?`).bind(builder.builderId).run();
    const bid = await api(`/auctions/${auctionId}/bids`, builder.session({ method: 'POST', body: JSON.stringify({ amountCents: 1000 }) }));
    expect(bid.response.status).toBe(201);
    await env.DB.prepare(`UPDATE auctions SET ends_at = '2000-01-01T00:00:00.000Z' WHERE auction_id = ?`).bind(auctionId).run();
    const resolved = await api(`/auctions/${auctionId}/resolve`, { method: 'POST' });
    expect(resolved.body.auction.winningBidId).not.toBeNull();

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.releasedLandletIds.sort()).toEqual(['multi-release-landlet-a', 'multi-release-landlet-b']);

    const landletA = await api('/landlets/multi-release-landlet-a');
    expect(landletA.body.landlet.status).toBe('greenbelt');
    const landletB = await api('/landlets/multi-release-landlet-b');
    expect(landletB.body.landlet.status).toBe('greenbelt');
  });

  it('deleting a builder who owns nothing just removes them', async () => {
    const builder = await signupBuilder('owns-nothing-builder');
    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.releasedLandletIds).toEqual([]);
  });

  // #279: the owner's stated policy is that once an auction has bids, the
  // seller can no longer back out of it — including by deleting their own
  // account. This used to succeed (cascading the auction+bids away and
  // just notifying the bidder after the fact); it's blocked outright now.
  it('rejects deleting a builder while their own active auction has bids', async () => {
    const seller = await signupBuilder('auction-seller-deleted');
    const bidder = await signupBuilder('auction-seller-deleted-bidder');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('auction-seller-deleted-landlet');
    await api('/landlets/auction-seller-deleted-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/auction-seller-deleted-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    const bid = await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    expect(bid.response.status).toBe(201);

    const deleted = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({ error: 'Cannot delete this builder while their own auction has bids' });

    // Nothing was touched — the auction, its bid, and the seller's builder
    // row all still exist.
    const auction = await api(`/auctions/${auctionId}`);
    expect(auction.response.status).toBe(200);
    expect(auction.body.auction.status).toBe('active');
    const bids = await api(`/auctions/${auctionId}/bids`);
    expect(bids.body.bids).toHaveLength(1);
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(seller.builderId).first();
    expect(stillThere).not.toBeNull();
  });

  it('allows deleting a builder whose own active auction has no bids yet', async () => {
    const seller = await signupBuilder('zero-bid-auction-seller-deleted');
    await createGreenbeltLandlet('zero-bid-auction-seller-deleted-landlet');
    await api('/landlets/zero-bid-auction-seller-deleted-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/zero-bid-auction-seller-deleted-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;

    const deleted = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
    expect(deleted.body.releasedLandletIds).toEqual(['zero-bid-auction-seller-deleted-landlet']);

    // No bids existed to protect — the auction cascades away same as before.
    const auction = await api(`/auctions/${auctionId}`);
    expect(auction.response.status).toBe(404);

    const landlet = await api('/landlets/zero-bid-auction-seller-deleted-landlet');
    expect(landlet.body.landlet.status).toBe('greenbelt');
  });

  it('does not touch an unrelated active auction when a different builder is deleted', async () => {
    const seller = await signupBuilder('auction-unrelated-seller');
    const bidder = await signupBuilder('auction-unrelated-bidder');
    const bystander = await signupBuilder('auction-unrelated-bystander');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('auction-unrelated-landlet');
    await api('/landlets/auction-unrelated-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/auction-unrelated-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));

    const deleted = await api(`/builders/${bystander.builderId}`, bystander.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    const auction = await api(`/auctions/${auctionId}`);
    expect(auction.body.auction.status).toBe('active');
  });

  // #263: without this guard, deleting the builder would cascade through
  // auction_bids.bidder_builder_id and silently erase a bid that was
  // actively deterring every other bidder from bidding — at zero cost,
  // since a fresh builder profile is auto-provisioned on the next request.
  it('rejects deleting a builder while they hold the leading bid on an active auction', async () => {
    const seller = await signupBuilder('leading-bid-seller');
    const bidder = await signupBuilder('leading-bid-bidder');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('leading-bid-landlet');
    await api('/landlets/leading-bid-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/leading-bid-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));

    const deleted = await api(`/builders/${bidder.builderId}`, bidder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({
      error: 'Cannot delete this builder while holding the leading bid on an active auction',
    });

    // Nothing was touched — the bid and the builder row both still exist.
    const bids = await api(`/auctions/${auctionId}/bids`);
    expect(bids.body.bids).toHaveLength(1);
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(bidder.builderId).first();
    expect(stillThere).not.toBeNull();
  });

  it('allows deleting a builder whose bid on an active auction has since been outbid', async () => {
    const seller = await signupBuilder('outbid-deletion-seller');
    const firstBidder = await signupBuilder('outbid-deletion-first-bidder');
    const secondBidder = await signupBuilder('outbid-deletion-second-bidder');
    await fundHiggles(firstBidder);
    await fundHiggles(secondBidder);
    await createGreenbeltLandlet('outbid-deletion-landlet');
    await api('/landlets/outbid-deletion-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/outbid-deletion-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, firstBidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    await api(`/auctions/${auctionId}/bids`, secondBidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 1000 }),
    }));

    const deleted = await api(`/builders/${firstBidder.builderId}`, firstBidder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    // The auction itself, and the still-leading bidder, are unaffected —
    // and (#1691) the deleted builder's own non-leading bid survives their
    // self-delete too, rather than silently vanishing from the auction's
    // public bid history for the seller/other bidders still watching it.
    const bids = await api(`/auctions/${auctionId}/bids`);
    expect(bids.body.bids.map((b) => b.bidderBuilderId)).toEqual([secondBidder.builderId, firstBidder.builderId]);
  });

  it('allows deleting a builder whose leading bid was on an auction that already ended', async () => {
    const seller = await signupBuilder('ended-auction-deletion-seller');
    const bidder = await signupBuilder('ended-auction-deletion-bidder');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('ended-auction-deletion-landlet');
    await api('/landlets/ended-auction-deletion-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/ended-auction-deletion-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    await env.DB.prepare(`UPDATE auctions SET ends_at = '2000-01-01T00:00:00.000Z' WHERE auction_id = ?`).bind(auctionId).run();
    await api(`/auctions/${auctionId}/resolve`, { method: 'POST' });

    const deleted = await api(`/builders/${bidder.builderId}`, bidder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);
  });

  // #1691: bidder_builder_id used to cascade on self-delete even for a
  // losing bid on an already-resolved auction — silently shrinking the
  // auction's own public bid history/count for the seller and every other
  // bidder who can still see it, even though nothing about the auction's
  // outcome changed. The test above only checked that deletion itself
  // succeeds; this checks the bid row (and the auction's totalCount) are
  // unaffected by it.
  it("a losing bidder self-deleting doesn't shrink the auction's own bid history", async () => {
    const seller = await signupBuilder('losing-bidder-delete-seller');
    const winner = await signupBuilder('losing-bidder-delete-winner');
    const loser = await signupBuilder('losing-bidder-delete-loser');
    await fundHiggles(winner);
    await fundHiggles(loser);
    await createGreenbeltLandlet('losing-bidder-delete-landlet');
    await api('/landlets/losing-bidder-delete-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/losing-bidder-delete-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, loser.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    await api(`/auctions/${auctionId}/bids`, winner.session({
      method: 'POST', body: JSON.stringify({ amountCents: 1000 }),
    }));
    await env.DB.prepare(`UPDATE auctions SET ends_at = '2000-01-01T00:00:00.000Z' WHERE auction_id = ?`).bind(auctionId).run();
    await api(`/auctions/${auctionId}/resolve`, { method: 'POST' });

    const deleted = await api(`/builders/${loser.builderId}`, loser.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    const bids = await api(`/auctions/${auctionId}/bids`);
    expect(bids.body.totalCount).toBe(2);
    expect(bids.body.bids.map((b) => b.bidderBuilderId)).toContain(loser.builderId);
  });

  // Backlog audit: resolveAuction's own "active" -> "ended" status flip
  // commits as its own call, separately from the batch that actually
  // transfers the landlet/credits the seller a few lines later (see
  // resolveAuction's own comment in worker/index.js) — so there's a real
  // window where the row already reads status: 'ended' but the payout
  // hasn't landed yet. The two tests below manufacture that exact window
  // directly (flip the row the same way resolveAuction's own guard UPDATE
  // does, without running its payout batch) rather than relying on timing,
  // since it's otherwise a genuine race between two concurrent requests.
  it('rejects deleting the winning bidder while their win on an ended auction is still pending payout', async () => {
    const seller = await signupBuilder('pending-payout-bidder-seller');
    const bidder = await signupBuilder('pending-payout-bidder-bidder');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('pending-payout-bidder-landlet');
    await api('/landlets/pending-payout-bidder-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/pending-payout-bidder-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    const bidRow = await env.DB.prepare('SELECT bid_id FROM auction_bids WHERE auction_id = ?').bind(auctionId).first();
    // Same status flip resolveAuction's own guard UPDATE performs, without
    // its follow-up payout batch — the landlet is deliberately left owned
    // by the seller, exactly as it would be mid-race.
    await env.DB.prepare(`UPDATE auctions SET status = 'ended', winning_bid_id = ? WHERE auction_id = ?`)
      .bind(bidRow.bid_id, auctionId).run();

    const deleted = await api(`/builders/${bidder.builderId}`, bidder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({
      error: 'Cannot delete this builder while their auction win is still being paid out',
    });
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(bidder.builderId).first();
    expect(stillThere).not.toBeNull();

    // Once the transfer actually lands (landlet ownership reflects the
    // win), deletion is allowed again — same as the already-resolved case
    // above.
    await env.DB.prepare('UPDATE landlets SET owner_builder_id = ? WHERE landlet_id = ?')
      .bind(bidder.builderId, 'pending-payout-bidder-landlet').run();
    const deletedAfterPayout = await api(`/builders/${bidder.builderId}`, bidder.session({ method: 'DELETE' }));
    expect(deletedAfterPayout.response.status).toBe(200);
  });

  it('rejects deleting the seller while their sold-and-ended auction is still pending payout', async () => {
    const seller = await signupBuilder('pending-payout-seller-seller');
    const bidder = await signupBuilder('pending-payout-seller-bidder');
    await fundHiggles(bidder);
    await createGreenbeltLandlet('pending-payout-seller-landlet');
    await api('/landlets/pending-payout-seller-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/pending-payout-seller-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    const bidRow = await env.DB.prepare('SELECT bid_id FROM auction_bids WHERE auction_id = ?').bind(auctionId).first();
    await env.DB.prepare(`UPDATE auctions SET status = 'ended', winning_bid_id = ? WHERE auction_id = ?`)
      .bind(bidRow.bid_id, auctionId).run();

    const deleted = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({
      error: 'Cannot delete this builder while their auction sale is still being paid out',
    });
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(seller.builderId).first();
    expect(stillThere).not.toBeNull();

    // Once the transfer actually lands, the seller no longer owns the
    // landlet — deletion is allowed again.
    await env.DB.prepare('UPDATE landlets SET owner_builder_id = ? WHERE landlet_id = ?')
      .bind(bidder.builderId, 'pending-payout-seller-landlet').run();
    const deletedAfterPayout = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deletedAfterPayout.response.status).toBe(200);
  });

  // #1704: same root cause as #1691's own "losing bidder" test above, but
  // for the seller -- once an auction is fully resolved (not just the
  // status/winning_bid_id flip the two tests just above manufacture, but a
  // real POST .../resolve with its payout/land-transfer batch), the
  // remaining self-delete guards clear and the seller is free to delete
  // their own profile. auctions.seller_builder_id used to be a cascading
  // FK (migrations/0045), so that self-delete destroyed the entire
  // auctions row -- and with it, via auction_bids' own cascade off
  // auction_id, every bid on it, including the winner's own winning bid
  // and the loser's losing one. migrations/0124 drops that cascade.
  it("a seller self-deleting after their auction resolves doesn't destroy the auction or anyone's bids", async () => {
    const seller = await signupBuilder('seller-delete-after-resolve-seller');
    const winner = await signupBuilder('seller-delete-after-resolve-winner');
    const loser = await signupBuilder('seller-delete-after-resolve-loser');
    await fundHiggles(winner);
    await fundHiggles(loser);
    await createGreenbeltLandlet('seller-delete-after-resolve-landlet');
    await api('/landlets/seller-delete-after-resolve-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/seller-delete-after-resolve-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionId = started.body.auction.auctionId;
    await api(`/auctions/${auctionId}/bids`, loser.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    await api(`/auctions/${auctionId}/bids`, winner.session({
      method: 'POST', body: JSON.stringify({ amountCents: 1000 }),
    }));
    await env.DB.prepare(`UPDATE auctions SET ends_at = '2000-01-01T00:00:00.000Z' WHERE auction_id = ?`).bind(auctionId).run();
    await api(`/auctions/${auctionId}/resolve`, { method: 'POST' });

    const deleted = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(200);

    const auctionRow = await env.DB.prepare('SELECT seller_builder_id, status, winning_bid_id FROM auctions WHERE auction_id = ?')
      .bind(auctionId).first();
    expect(auctionRow).not.toBeNull();
    expect(auctionRow.seller_builder_id).toBe(seller.builderId);
    expect(auctionRow.status).toBe('ended');

    const bids = await api(`/auctions/${auctionId}/bids`);
    expect(bids.body.totalCount).toBe(2);
    expect(bids.body.bids.map((b) => b.bidderBuilderId).sort()).toEqual([loser.builderId, winner.builderId].sort());
  });

  // #852: handleBuilderRedeem inserts a higgles_redemptions claim row
  // before either Stripe call, with stripe_payout_id only ever set once
  // the payout call actually succeeds — same idiom as the auction-payout
  // tests just above, manufactured directly here rather than relying on a
  // genuine race against Stripe (never configured in this suite).
  it('rejects deleting a builder while their higgles redemption is still being paid out', async () => {
    const builder = await signupBuilder('redemption-pending-payout');
    await env.DB.prepare(`
      INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, stripe_transfer_id, stripe_payout_id)
      VALUES ('redemption-pending-test', ?, 500, NULL, NULL)
    `).bind(builder.builderId).run();

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({
      error: 'Cannot delete this builder while a higgles redemption is still being paid out',
    });
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(stillThere).not.toBeNull();

    // Once the payout actually lands (stripe_payout_id set), deletion is
    // allowed again.
    await env.DB.prepare('UPDATE higgles_redemptions SET stripe_transfer_id = ?, stripe_payout_id = ? WHERE redemption_id = ?')
      .bind('tr_test', 'po_test', 'redemption-pending-test').run();
    const deletedAfterPayout = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deletedAfterPayout.response.status).toBe(200);
  });

  // #1702: same "real, in-flight, billed external operation" shape as the
  // higgles-redemption guard just above, just for a video-to-3D generation
  // job (migrations/0119) instead of a payout — status = 'processing' means
  // Tripo is still working (and billing) on it right now.
  it('rejects deleting a builder while their video-to-3D generation job is still running', async () => {
    const builder = await signupBuilder('video-job-processing-builder');
    await env.DB.prepare(`
      INSERT INTO video_generation_jobs (job_id, builder_id, status)
      VALUES ('video-job-processing-test', ?, 'processing')
    `).bind(builder.builderId).run();

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({
      error: 'Cannot delete this builder while a video-to-3D generation job is still running',
    });
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(stillThere).not.toBeNull();

    // Once the job actually finishes (status flips to a terminal value,
    // same as the real webhook completion/failure paths), deletion is
    // allowed again.
    await env.DB.prepare('UPDATE video_generation_jobs SET status = ?, processed_at = ? WHERE job_id = ?')
      .bind('complete', new Date().toISOString(), 'video-job-processing-test').run();
    const deletedAfterComplete = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deletedAfterComplete.response.status).toBe(200);
  });

  // #1899: #1890/PR #1891 briefly narrowed the guard above to
  // status = 'processing' only, on the premise that a still-'pending' job
  // is never billed yet. False -- handleVideoGenerationJobCreate's own
  // billed Tripo calls happen *while* the row is still 'pending', only
  // flipping to 'processing' after Tripo has already been called. A
  // 'pending' row needs the same protection a 'processing' one gets.
  it('rejects deleting a builder whose video-to-3D job is still pending (may already be billed)', async () => {
    const builder = await signupBuilder('video-job-pending-builder');
    await env.DB.prepare(`
      INSERT INTO video_generation_jobs (job_id, builder_id, status)
      VALUES ('video-job-pending-test', ?, 'pending')
    `).bind(builder.builderId).run();

    const deleted = await api(`/builders/${builder.builderId}`, builder.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    const stillThere = await env.DB.prepare('SELECT builder_id FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(stillThere).not.toBeNull();
  });

  // #279's guard has to catch a bid on *any* of a seller's active auctions,
  // not just a single one — this sets up two, with the bid on only the
  // second, to prove the check isn't limited to "their one auction."
  it('rejects deleting a builder when only one of their several active auctions has a bid', async () => {
    const seller = await signupBuilder('multi-auction-seller-deleted');
    const donor = await signupBuilder('multi-auction-donor');
    const bidder = await signupBuilder('multi-auction-bidder');
    await fundHiggles(seller);
    await fundHiggles(bidder);

    // A builder can only ever *claim* one greenbelt landlet directly, but
    // docs/SPEC.md §0/§5's auctions let them acquire additional
    // already-claimed land on top of that (see "resolves a winning
    // auction even when the bidder already owns a claimed landlet" above)
    // — so the seller ends up owning two landlets this way, the only way
    // one builder can ever be running more than one active auction at once.
    await createGreenbeltLandlet('multi-auction-landlet-a');
    await api('/landlets/multi-auction-landlet-a/claim', seller.session({ method: 'POST' }));
    await createGreenbeltLandlet('multi-auction-landlet-b');
    await api('/landlets/multi-auction-landlet-b/claim', donor.session({ method: 'POST' }));
    const donorAuction = await api('/landlets/multi-auction-landlet-b/auction', donor.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0 }),
    }));
    const donorAuctionId = donorAuction.body.auction.auctionId;
    // The seller already owns landlet-a (their claimed starter), so
    // bidding on landlet-b too now needs land-cap headroom (#489) — this
    // test is about the multi-auction-ownership/delete-guard mechanics,
    // not the cap gate, so grant plenty of it via a real earnings event.
    await env.DB.prepare(`
      INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents) VALUES (?, ?, ?)
    `).bind(`headroom-${crypto.randomUUID()}`, seller.builderId, 100000000).run();
    await api('/builders');
    await api(`/auctions/${donorAuctionId}/bids`, seller.session({
      method: 'POST', body: JSON.stringify({ amountCents: 100 }),
    }));
    await env.DB.prepare(`UPDATE auctions SET ends_at = '2000-01-01T00:00:00.000Z' WHERE auction_id = ?`).bind(donorAuctionId).run();
    await api(`/auctions/${donorAuctionId}/resolve`, { method: 'POST' });
    const wonLandlet = await api('/landlets/multi-auction-landlet-b');
    expect(wonLandlet.body.landlet.ownerBuilderId).toBe(seller.builderId);

    const startedA = await api('/landlets/multi-auction-landlet-a/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const startedB = await api('/landlets/multi-auction-landlet-b/auction', seller.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    const auctionIdB = startedB.body.auction.auctionId;

    // Only auction B gets a bid — auction A stays at zero.
    await api(`/auctions/${auctionIdB}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 700 }),
    }));

    const deleted = await api(`/builders/${seller.builderId}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status).toBe(409);
    expect(deleted.body).toEqual({ error: 'Cannot delete this builder while their own auction has bids' });

    // Nothing was touched, including auction A which never had a bid.
    const auctionAAfter = await api(`/auctions/${startedA.body.auction.auctionId}`);
    expect(auctionAAfter.body.auction.status).toBe('active');
    const auctionBAfter = await api(`/auctions/${auctionIdB}`);
    expect(auctionBAfter.body.auction.status).toBe('active');
  });

  // Found via backlog audit (#362): unlike every other public, repeatable
  // mutation in this file, POST /api/builders (unauthenticated on purpose
  // — see that handler's own comment) had no rate limit and no length cap
  // on label at all.
  it('rejects a label over the length cap', async () => {
    const rejected = await api('/builders', {
      method: 'POST', body: JSON.stringify({ label: 'x'.repeat(101) }),
    });
    expect(rejected.response.status).toBe(400);
    expect(rejected.body.error).toMatch(/label must be 100 characters or fewer/);
  });

  // #479: the create path above already rejected an over-long label, but
  // the rename path used plain stringValue with no cap at all — a rename
  // call could set an arbitrarily long label regardless of what the
  // create-time cap allowed.
  it('rejects a rename to a label over the length cap', async () => {
    const renamer = await signupBuilder('rename-cap-builder');
    const rejected = await api(`/builders/${renamer.builderId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'x'.repeat(101) }),
    }));
    expect(rejected.response.status).toBe(400);
    expect(rejected.body.error).toMatch(/label must be 100 characters or fewer/);

    const stillFine = await api(`/builders/${renamer.builderId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'x'.repeat(40) }),
    }));
    expect(stillFine.response.status).toBe(200);
    expect(stillFine.body.builder.label).toBe('x'.repeat(40));
  });

  it('rate-limits repeated builder creation from the same client', async () => {
    const headers = { 'cf-connecting-ip': `test-${crypto.randomUUID()}` };
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/builders', {
        method: 'POST', headers, body: JSON.stringify({ label: `Rate Limit Builder ${i}` }),
      });
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api('/builders', {
      method: 'POST', headers, body: JSON.stringify({ label: 'One too many' }),
    });
    expect(limited.response.status).toBe(429);
  });

  // #864: unlike the create path just above, the rename path had no
  // checkRateLimit call at all -- the only two authenticated writes in
  // this file missing one.
  it('rate-limits repeated builder renames from the same builder', async () => {
    const renamer = await signupBuilder('builder-rename-rate-limit');
    for (let i = 0; i < 20; i++) {
      const attempt = await api(`/builders/${renamer.builderId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: `Rename Attempt ${i}` }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api(`/builders/${renamer.builderId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'One too many' }),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #2302: same gap as #864's own rename fix above, found on DELETE instead
  // -- missed by that same audit. Unlike rename, a builder can only be
  // deleted once, so 20 real sequential deletes isn't possible here; same
  // pre-seed-the-bucket-directly idiom as the GET /builders rate-limit test
  // below instead -- fill the bucket to the limit first, then confirm the
  // one real DELETE this test makes is the blocked one, and that the
  // builder row survives (the batch never ran).
  it('rate-limits repeated builder deletions from the same builder', async () => {
    const deleter = await signupBuilder('builder-delete-rate-limit');
    const bucketKey = `builder-delete:${deleter.builderId}`;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 20 }, () => env.DB.prepare(
      'INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)',
    ).bind(bucketKey, now)));

    const limited = await api(`/builders/${deleter.builderId}`, deleter.session({ method: 'DELETE' }));
    expect(limited.response.status).toBe(429);

    const stillThere = await env.DB.prepare('SELECT 1 FROM builders WHERE builder_id = ?').bind(deleter.builderId).first();
    expect(stillThere).toBeTruthy();
  });

  // #1844: unlike the create/rename writes just above, GET /builders (the
  // ids=/label=/plain-list branches) had no rate limit at all, despite each
  // one forcing recomputeLandCapsBatch's three full-table aggregate scans
  // plus a batch of UPDATEs -- unauthenticated and unscoped to the request,
  // so a repeated GET forces unbounded real work. Mirrors #1790/#1791's own
  // auction-list rate-limit test: pre-seed the bucket directly (cheap,
  // exact) rather than firing 200 real requests just to prove the limit.
  it('rate-limits repeated GET /builders calls from the same client', async () => {
    const ip = `test-${crypto.randomUUID()}`;
    const bucketKey = `builder-list:${ip}`;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 199 }, () => env.DB.prepare(
      'INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)',
    ).bind(bucketKey, now)));

    const atLimit = await api('/builders', { headers: { 'cf-connecting-ip': ip } });
    expect(atLimit.response.status).toBe(200);

    const limited = await api('/builders', { headers: { 'cf-connecting-ip': ip } });
    expect(limited.response.status).toBe(429);
  });

  // #946: getOrCreateBuilderForUser used to SELECT-then-conditionally-
  // INSERT, racing two concurrent requests against the partial UNIQUE INDEX
  // on builders.user_id (migrations/0054) -- the loser got a raw 409
  // instead of its own re-provisioned profile. Reachable only after a
  // builder self-deletes (DELETE /api/builders/:id, stood in for here via
  // a direct DB delete) while their account persists, since an ordinary
  // signup already creates a builder synchronously and this function's
  // own fallback path is otherwise never hit. Deterministically injects
  // the "concurrent" insert via
  // env.DB.prepare (vitest-pool-workers shares this exact env.DB instance
  // with the worker's own fetch handler) instead of relying on real
  // concurrency, which can't reliably land two requests inside the same
  // race window.
  it('does not 409 when a concurrent request re-provisions a self-deleted builder profile first', async () => {
    const racer = await signupBuilder('builder-race-user');
    await env.DB.prepare('DELETE FROM builders WHERE builder_id = ?').bind(racer.builderId).run();
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM users WHERE email = ?')
      .bind(racer.email).first();

    const originalPrepare = env.DB.prepare.bind(env.DB);
    let armed = true;
    const racerBuilderId = `builder-${crypto.randomUUID()}`;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('INTO builders')) {
        armed = false;
        const stmt = originalPrepare(sql);
        return {
          bind: (...args) => {
            const bound = stmt.bind(...args);
            return {
              run: async () => {
                await originalPrepare('INSERT INTO builders (builder_id, label, user_id) VALUES (?, ?, ?)')
                  .bind(racerBuilderId, 'Racer', userId).run();
                return bound.run();
              },
            };
          },
        };
      }
      return originalPrepare(sql);
    };

    let result;
    try {
      result = await api('/builders/me', racer.session());
    } finally {
      env.DB.prepare = originalPrepare;
    }

    expect(result.response.status).toBe(200);
    expect(result.body.builder.builderId).toBe(racerBuilderId);

    const { results } = await env.DB.prepare('SELECT builder_id FROM builders WHERE user_id = ?')
      .bind(userId).all();
    expect(results).toHaveLength(1);
  });
});

describe('Sellers', () => {
  it('creates a seller and rejects a label over the length cap', async () => {
    const created = await api('/sellers', { method: 'POST', body: JSON.stringify({ label: 'A Seller' }) });
    expect(created.response.status).toBe(201);
    expect(created.body.seller.label).toBe('A Seller');
    expect(created.body.seller.sellerId).toMatch(/^seller-/);

    const rejected = await api('/sellers', {
      method: 'POST', body: JSON.stringify({ label: 'x'.repeat(101) }),
    });
    expect(rejected.response.status).toBe(400);
    expect(rejected.body.error).toMatch(/label must be 100 characters or fewer/);
  });

  // #479: same gap as the builder-rename fix above — this seller-rename
  // path used plain stringValue with no upper bound, unlike this same
  // endpoint's own create path just above.
  it('renames a seller and rejects a rename over the length cap', async () => {
    const renamer = await signupSeller('rename-cap-seller');
    const renamed = await api(`/sellers/${renamer.sellerId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'Renamed Seller' }),
    }));
    expect(renamed.response.status).toBe(200);
    expect(renamed.body.seller.label).toBe('Renamed Seller');

    const rejected = await api(`/sellers/${renamer.sellerId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'x'.repeat(101) }),
    }));
    expect(rejected.response.status).toBe(400);
    expect(rejected.body.error).toMatch(/label must be 100 characters or fewer/);
  });

  it('rate-limits repeated seller creation from the same client', async () => {
    const headers = { 'cf-connecting-ip': `test-${crypto.randomUUID()}` };
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/sellers', {
        method: 'POST', headers, body: JSON.stringify({ label: `Rate Limit Seller ${i}` }),
      });
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api('/sellers', {
      method: 'POST', headers, body: JSON.stringify({ label: 'One too many' }),
    });
    expect(limited.response.status).toBe(429);
  });

  // #864: same gap as the builder-rename fix above.
  it('rate-limits repeated seller renames from the same seller', async () => {
    const renamer = await signupSeller('seller-rename-rate-limit');
    for (let i = 0; i < 20; i++) {
      const attempt = await api(`/sellers/${renamer.sellerId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: `Rename Attempt ${i}` }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api(`/sellers/${renamer.sellerId}`, renamer.session({
      method: 'PATCH', body: JSON.stringify({ label: 'One too many' }),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #2302: same gap as #864's own rename fix above, found on DELETE instead
  // -- same reasoning as the builder-delete rate-limit test above (a seller
  // can only be deleted once, so this pre-seeds the bucket to the limit
  // directly rather than looping 20 real deletes).
  it('rate-limits repeated seller deletions from the same seller', async () => {
    const deleter = await signupSeller('seller-delete-rate-limit');
    const bucketKey = `seller-delete:${deleter.sellerId}`;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 20 }, () => env.DB.prepare(
      'INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)',
    ).bind(bucketKey, now)));

    const limited = await api(`/sellers/${deleter.sellerId}`, deleter.session({ method: 'DELETE' }));
    expect(limited.response.status).toBe(429);

    const stillThere = await env.DB.prepare('SELECT 1 FROM sellers WHERE seller_id = ?').bind(deleter.sellerId).first();
    expect(stillThere).toBeTruthy();
  });

  // #2095: same gap as #1844's own GET /builders fix just above -- the
  // ids=/label=/plain-list branches here mirror that endpoint's shape
  // almost exactly, but never picked up the identical guard. Same
  // pre-seed-the-bucket-directly idiom as that test, reusing
  // BUILDER_LIST_RATE_LIMIT_MAX's own 200 since this is the same fix
  // applied to the same shape, not a new threshold.
  it('rate-limits repeated GET /sellers calls from the same client', async () => {
    const ip = `test-${crypto.randomUUID()}`;
    const bucketKey = `seller-list:${ip}`;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 199 }, () => env.DB.prepare(
      'INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)',
    ).bind(bucketKey, now)));

    const atLimit = await api('/sellers', { headers: { 'cf-connecting-ip': ip } });
    expect(atLimit.response.status).toBe(200);

    const limited = await api('/sellers', { headers: { 'cf-connecting-ip': ip } });
    expect(limited.response.status).toBe(429);
  });

  // #946: getOrCreateSellerForUser used to SELECT-then-conditionally-INSERT,
  // racing two concurrent requests for the same account's seller profile
  // against the partial UNIQUE INDEX on sellers.user_id (migrations/0054)
  // -- the loser got a raw 409 instead of its own seller profile. This side
  // is more exposed than the builder one (see that function's own comment):
  // selling has no synchronous creation-at-signup step, so this
  // get-or-create IS the primary way a seller profile is created at all.
  // Deterministically injects the "concurrent" insert via env.DB.prepare
  // (vitest-pool-workers shares this exact env.DB instance with the
  // worker's own fetch handler) instead of relying on real concurrency,
  // which can't reliably land two requests inside the same race window.
  it('does not 409 when a concurrent request creates the seller profile first', async () => {
    const email = `seller-race-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here', { username: `seller-race-${crypto.randomUUID().slice(0, 8)}` });
    const sessionToken = extractSessionCookie(signedUp.response);
    const { user_id: userId } = await env.DB.prepare('SELECT user_id FROM users WHERE email = ?')
      .bind(email).first();

    const originalPrepare = env.DB.prepare.bind(env.DB);
    let armed = true;
    const racerSellerId = `seller-${crypto.randomUUID()}`;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('INTO sellers')) {
        armed = false;
        const stmt = originalPrepare(sql);
        return {
          bind: (...args) => {
            const bound = stmt.bind(...args);
            return {
              run: async () => {
                await originalPrepare('INSERT INTO sellers (seller_id, label, user_id) VALUES (?, ?, ?)')
                  .bind(racerSellerId, 'Racer', userId).run();
                return bound.run();
              },
            };
          },
        };
      }
      return originalPrepare(sql);
    };

    let result;
    try {
      result = await api('/sellers/me', withSession(sessionToken));
    } finally {
      env.DB.prepare = originalPrepare;
    }

    expect(result.response.status).toBe(200);
    expect(result.body.seller.sellerId).toBe(racerSellerId);

    const { results } = await env.DB.prepare('SELECT seller_id FROM sellers WHERE user_id = ?')
      .bind(userId).all();
    expect(results).toHaveLength(1);
  });

  // #1213: GET /sellers?ids=... narrows the roster to exactly the
  // requested (and existing) sellers — same bounded-lookup shape as
  // GET /builders?ids=... above (#717).
  it('filters GET /sellers by a comma-separated ids param', async () => {
    const first = await signupSeller('sellers-ids-filter-first');
    const second = await signupSeller('sellers-ids-filter-second');
    await signupSeller('sellers-ids-filter-third');

    const filtered = await api(`/sellers?ids=${first.sellerId},${second.sellerId},seller-does-not-exist`);
    expect(filtered.response.status).toBe(200);
    expect(filtered.body.sellers.map((s) => s.sellerId).sort()).toEqual(
      [first.sellerId, second.sellerId].sort(),
    );

    const empty = await api('/sellers?ids=');
    expect(empty.response.status).toBe(200);
    expect(empty.body.sellers).toEqual([]);

    const tooMany = await api(`/sellers?ids=${Array.from({ length: 201 }, (_, i) => `seller-${i}`).join(',')}`);
    expect(tooMany.response.status).toBe(400);
    expect(tooMany.body).toEqual({ error: 'ids must contain at most 200 items' });
  });

  // #1213: a real server-side label lookup for a seller's shop, same shape
  // as GET /builders?label=... above (#716) — no uniqueness constraint on
  // sellers.label either (0037_sellers.sql), so every matching row comes
  // back, not just the first.
  it('filters GET /sellers by an exact, case-insensitive label match, still returning every match', async () => {
    const noMatch = await api(`/sellers?${new URLSearchParams({ label: 'Nobody Named This Shop' })}`);
    expect(noMatch.response.status).toBe(200);
    expect(noMatch.body.sellers).toEqual([]);

    const onlyMatch = await api('/sellers', {
      method: 'POST', body: JSON.stringify({ label: 'UniqueLabelForSellerFilterTest' }),
    });
    const found = await api(`/sellers?${new URLSearchParams({ label: 'uniquelabelforsellerfiltertest' })}`);
    expect(found.response.status).toBe(200);
    expect(found.body.sellers.map((s) => s.sellerId)).toEqual([onlyMatch.body.seller.sellerId]);

    // #1219 now rejects creating a second seller with a colliding label
    // through POST /sellers itself (see its own describe block below) —
    // but doesn't retroactively guarantee uniqueness against whatever
    // duplicate rows already exist, same caveat #1187 left for builders.
    // Seeded directly via env.DB instead of POST /sellers, since that's
    // realistically the only way such a duplicate pair can still come to
    // exist going forward.
    const second = await api('/sellers', {
      method: 'POST', body: JSON.stringify({ label: 'Shared Seller Filter Label' }),
    });
    const thirdId = `seller-${crypto.randomUUID()}`;
    await env.DB.prepare('INSERT INTO sellers (seller_id, label) VALUES (?, ?)')
      .bind(thirdId, 'Shared Seller Filter Label').run();
    const ambiguous = await api(`/sellers?${new URLSearchParams({ label: 'Shared Seller Filter Label' })}`);
    expect(ambiguous.body.sellers.map((s) => s.sellerId)).toEqual(
      expect.arrayContaining([second.body.seller.sellerId, thirdId]),
    );
    expect(ambiguous.body.sellers).toHaveLength(2);
  });

  // #1219: "all accounts should be unique even when ignoring case" — same
  // fix shape as #1187 gave builders.
  describe('label uniqueness, case-insensitive (#1219)', () => {
    it('rejects POST /sellers with a label that collides case-insensitively with an existing one', async () => {
      await api('/sellers', { method: 'POST', body: JSON.stringify({ label: 'Unique Seller Label Tester' }) });
      const collided = await api('/sellers', {
        method: 'POST', body: JSON.stringify({ label: 'UNIQUE seller label tester' }),
      });
      expect(collided.response.status).toBe(409);
    });

    it('rejects renaming to a label another seller already holds, case-insensitively', async () => {
      await api('/sellers', { method: 'POST', body: JSON.stringify({ label: 'Existing Seller Holder' }) });
      const renamer = await signupSeller('seller-label-collision-renamer');
      const collided = await api(`/sellers/${renamer.sellerId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: 'existing SELLER holder' }),
      }));
      expect(collided.response.status).toBe(409);
      // The rejected attempt must not have partially applied.
      const me = await api('/sellers/me', renamer.session());
      expect(me.body.seller.label).not.toBe('existing SELLER holder');
    });

    it('allows a case-only rename of a seller\'s own existing label', async () => {
      const renamer = await signupSeller('seller-label-self-case-rename');
      const original = renamer.seller.label;
      const renamed = await api(`/sellers/${renamer.sellerId}`, renamer.session({
        method: 'PATCH', body: JSON.stringify({ label: original.toUpperCase() }),
      }));
      expect(renamed.response.status).toBe(200);
      expect(renamed.body.seller.label).toBe(original.toUpperCase());
    });
  });
});

describe('Catalog creation limits', () => {
  it('rejects name, category, subcategory, and color over the length cap', async () => {
    const base = {
      templateId: 'catalog-label-cap-template',
      color: '#111111',
      dimensions: { width: 1, depth: 1, height: 1 },
    };
    const overLongName = await api('/catalog', {
      method: 'POST', body: JSON.stringify({ ...base, name: 'x'.repeat(101) }),
    });
    expect(overLongName.response.status).toBe(400);
    expect(overLongName.body.error).toMatch(/name must be 100 characters or fewer/);

    const overLongCategory = await api('/catalog', {
      method: 'POST', body: JSON.stringify({ ...base, name: 'Fine Name', category: 'x'.repeat(101) }),
    });
    expect(overLongCategory.response.status).toBe(400);
    expect(overLongCategory.body.error).toMatch(/category must be 100 characters or fewer/);

    const overLongSubcategory = await api('/catalog', {
      method: 'POST', body: JSON.stringify({ ...base, name: 'Fine Name', subcategory: 'x'.repeat(101) }),
    });
    expect(overLongSubcategory.response.status).toBe(400);
    expect(overLongSubcategory.body.error).toMatch(/subcategory must be 100 characters or fewer/);

    const overLongColor = await api('/catalog', {
      method: 'POST', body: JSON.stringify({ ...base, name: 'Fine Name', color: 'x'.repeat(101) }),
    });
    expect(overLongColor.response.status).toBe(400);
    expect(overLongColor.body.error).toMatch(/color must be 100 characters or fewer/);
  });
});

describe('Notifications', () => {
  async function claim(landletId, builder) {
    return api(`/landlets/${landletId}/claim`, builder.session({ method: 'POST' }));
  }

  // `suffix` keeps each call's builder usernames and landlet id unique —
  // signupBuilder's username comes straight from its label argument (no
  // randomization of its own, unlike its generated email), so two calls
  // with the same label from different tests would collide on the
  // uniqueness check the Authentication describe block covers elsewhere.
  async function seedNotifications(suffix) {
    const owner = await signupBuilder(`notif-owner-${suffix}`);
    const bidder = await signupBuilder(`notif-bidder-${suffix}`);
    await fundHiggles(bidder);
    const landletId = `notif-landlet-${suffix}`;
    await createGreenbeltLandlet(landletId);
    await claim(landletId, owner);
    const started = await api(`/landlets/${landletId}/auction`, owner.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    // Two bids: the owner is notified of each, giving this describe block
    // two of its own notifications to read/mark/filter without touching
    // any other test's data.
    await api(`/auctions/${started.body.auction.auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 500 }),
    }));
    await api(`/auctions/${started.body.auction.auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 1000 }),
    }));
    return { owner, bidder, auctionId: started.body.auction.auctionId };
  }

  it('lists only the session builder\'s own notifications, newest first', async () => {
    const { owner, bidder } = await seedNotifications('list');
    const ownerNotices = await api('/notifications', owner.session());
    expect(ownerNotices.body.notifications.length).toBeGreaterThanOrEqual(2);
    expect(ownerNotices.body.notifications.every((n) => n.builderId === owner.builderId)).toBe(true);
    const [first, second] = ownerNotices.body.notifications;
    expect(new Date(first.createdAt).getTime()).toBeGreaterThanOrEqual(new Date(second.createdAt).getTime());

    const bidderNotices = await api('/notifications', bidder.session());
    expect(bidderNotices.body.notifications).toHaveLength(0);
  });

  // Issue #320: the list was hardcoded to LIMIT 100 with no way to page
  // further — a builder with more notifications than that could never see
  // or individually mark read anything older than the newest 100.
  it('paginates the notifications list via cursor, newest first, with no gaps or duplicates', async () => {
    const owner = await signupBuilder('notif-page-owner');
    const bidder = await signupBuilder('notif-page-bidder');
    await fundHiggles(bidder);
    const landletId = 'notif-page-landlet';
    await createGreenbeltLandlet(landletId);
    await claim(landletId, owner);
    const started = await api(`/landlets/${landletId}/auction`, owner.session({
      method: 'POST', body: JSON.stringify({ startingBidCents: 0, durationHours: 1 }),
    }));
    // Three strictly increasing bids — three separate bid notifications
    // for the owner, enough to exercise a limit=1 page boundary twice.
    for (const amountCents of [500, 1000, 1500]) {
      await api(`/auctions/${started.body.auction.auctionId}/bids`, bidder.session({
        method: 'POST', body: JSON.stringify({ amountCents }),
      }));
    }
    const whole = await api('/notifications', owner.session());
    expect(whole.body.notifications.length).toBeGreaterThanOrEqual(3);
    expect(whole.body.nextCursor).toBeNull(); // under the default limit — nothing more to page to

    const seenIds = [];
    let cursor = null;
    for (let i = 0; i < whole.body.notifications.length; i++) {
      const page = await api(
        `/notifications?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        owner.session(),
      );
      expect(page.body.notifications).toHaveLength(1);
      seenIds.push(page.body.notifications[0].notificationId);
      cursor = page.body.nextCursor;
    }
    expect(cursor).toBeNull(); // exhausted after exactly as many pages as there are rows
    expect(seenIds).toEqual(whole.body.notifications.map((n) => n.notificationId)); // same order, one row at a time

    const invalidCursor = await api('/notifications?cursor=not-base64', owner.session());
    expect(invalidCursor.response.status).toBe(400);
    expect(invalidCursor.body).toEqual({ error: 'cursor is invalid' });

    // #1470: decodeCursor's own empty-string guard -- a well-formed-but-empty
    // cursor (never produced by encodeCursor itself) used to silently match
    // nothing on this descending-sort endpoint (`created_at < ''` is false
    // for every real row) instead of being rejected like any other malformed
    // cursor.
    const emptyCursor = await api(`/notifications?cursor=${encodeURIComponent(btoa(JSON.stringify(['', ''])))}`, owner.session());
    expect(emptyCursor.response.status).toBe(400);
    expect(emptyCursor.body).toEqual({ error: 'cursor is invalid' });
  });

  it('rejects listing another builder\'s notifications via a spoofed builderId', async () => {
    const { owner, bidder } = await seedNotifications('spoof');
    const spoofed = await api(`/notifications?builderId=${owner.builderId}`, bidder.session());
    expect(spoofed.response.status).toBe(403);
  });

  it('filters to unread-only when requested', async () => {
    const { owner } = await seedNotifications('unread-filter');
    const all = await api('/notifications', owner.session());
    expect(all.body.notifications.length).toBeGreaterThanOrEqual(2);
    await api(`/notifications/${all.body.notifications[0].notificationId}`, owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    const unread = await api('/notifications?unreadOnly=true', owner.session());
    expect(unread.body.notifications.some((n) => n.notificationId === all.body.notifications[0].notificationId)).toBe(false);
    expect(unread.body.notifications.length).toBe(all.body.notifications.length - 1);
  });

  it('marks a single notification read, and 404s a nonexistent one', async () => {
    const { owner } = await seedNotifications('mark-single');
    const before = await api('/notifications', owner.session());
    const target = before.body.notifications[0];
    expect(target.readAt).toBeNull();

    const patched = await api(`/notifications/${target.notificationId}`, owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    expect(patched.response.status).toBe(200);
    expect(patched.body.notification.readAt).not.toBeNull();

    const missing = await api('/notifications/notification-does-not-exist', owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    expect(missing.response.status).toBe(404);
  });

  // #2509: a second PATCH {read: true} on an already-read notification used
  // to re-stamp read_at to a later time -- unlike every sibling mark-read
  // write (mark-all-read just below, direct-message mark-read, the
  // sold-out-marker dismiss), this UPDATE had no `read_at IS NULL` guard.
  // Realistic trigger: a fast double-tap/Enter-plus-click sends two
  // concurrent PATCHes before the first one's response clears the
  // frontend's own click listener (src/main.js's markReadOnClick).
  it('leaves readAt unchanged on a second PATCH {read: true} for an already-read notification', async () => {
    const { owner } = await seedNotifications('mark-twice');
    const before = await api('/notifications', owner.session());
    const target = before.body.notifications[0];

    const first = await api(`/notifications/${target.notificationId}`, owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    expect(first.response.status).toBe(200);
    const firstReadAt = first.body.notification.readAt;
    expect(firstReadAt).not.toBeNull();

    const second = await api(`/notifications/${target.notificationId}`, owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    expect(second.response.status).toBe(200);
    expect(second.body.notification.readAt).toBe(firstReadAt);
  });

  // #2334: notifications.builder_id is ON DELETE CASCADE -- a self-delete
  // (DELETE /builders/:id) cascade-deletes every notification for that
  // builder. Firing it concurrently with a PATCH on one of those exact
  // notifications (same shape as the accept-vs-decline friendship race
  // above) can land the cascade between PATCH's own existence check and
  // its final re-SELECT, which used to crash with an uncaught
  // notificationFromRow(undefined) (a raw 500) instead of the clean 404
  // this should be. Uses a friendship-acceptance notification rather than
  // seedNotifications' auction-bid one -- an active auction with bids on
  // this builder's own side (as seller or leading bidder) would itself
  // block the self-delete below (worker/index.js's own DELETE guard),
  // which would prevent the race from ever landing.
  it('never crashes with a raw 500 when a PATCH loses a race to a concurrent self-delete', async () => {
    const a = await signupBuilder('notif-self-delete-race-a');
    const b = await signupBuilder('notif-self-delete-race-b');
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    await api(`/friendships/${sent.body.friendship.friendshipId}`, b.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
    const before = await api('/notifications', a.session());
    const targetId = before.body.notifications[0].notificationId;

    const [patchResult] = await Promise.all([
      api(`/notifications/${targetId}`, a.session({ method: 'PATCH', body: JSON.stringify({ read: true }) })),
      api(`/builders/${a.builderId}`, a.session({ method: 'DELETE' })),
    ]);

    // The real bug was an uncaught TypeError surfacing as a raw 500 from
    // inside this exact call when the self-delete's cascade won the race.
    expect([200, 404]).toContain(patchResult.response.status);
  });

  it('rejects marking another builder\'s notification read', async () => {
    const { owner, bidder } = await seedNotifications('mark-others');
    const ownerNotices = await api('/notifications', owner.session());
    const targetId = ownerNotices.body.notifications[0].notificationId;
    const asBidder = await api(`/notifications/${targetId}`, bidder.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    expect(asBidder.response.status).toBe(403);
  });

  it('marks only the session builder\'s own unread notifications read via mark-all-read', async () => {
    const { owner, bidder, auctionId } = await seedNotifications('mark-all');
    const marked = await api('/notifications/mark-all-read', owner.session({ method: 'POST' }));
    expect(marked.response.status).toBe(200);
    expect(marked.body).toEqual({ ok: true });

    const ownerAfter = await api('/notifications?unreadOnly=true', owner.session());
    expect(ownerAfter.body.notifications).toHaveLength(0);

    // A third bid, notifying the owner again, proves mark-all-read didn't
    // touch anything belonging to the bidder (who had zero notifications
    // to begin with) or otherwise break future notifications from firing.
    await api(`/auctions/${auctionId}/bids`, bidder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 1500 }),
    }));
    const ownerAfterNewBid = await api('/notifications?unreadOnly=true', owner.session());
    expect(ownerAfterNewBid.body.notifications).toHaveLength(1);
  });

  // #984: neither the mark-read (PATCH) nor mark-all-read (POST) branch had
  // a checkRateLimit call at all, unlike this file's other authenticated
  // mutation resources (bundle-mutate #892, friendship-mutate #899) — same
  // shape as the friendship-mutate rate-limit test above (PATCH calls up to
  // the limit, then a different mutation on the same shared bucket is what
  // finally 429s).
  it('rate-limits repeated notification mutations (PATCH/mark-all-read) from the same builder', async () => {
    const owner = await signupBuilder('notif-mutate-rate-limit-owner');
    const statements = Array.from({ length: 21 }, (_, i) =>
      env.DB.prepare('INSERT INTO notifications (notification_id, builder_id, message) VALUES (?, ?, ?)')
        .bind(`notif-mutate-rate-limit-${i}`, owner.builderId, `Test notification ${i}`));
    await env.DB.batch(statements);

    for (let i = 0; i < 20; i++) {
      const attempt = await api(`/notifications/notif-mutate-rate-limit-${i}`, owner.session({
        method: 'PATCH', body: JSON.stringify({ read: true }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api('/notifications/mark-all-read', owner.session({ method: 'POST' }));
    expect(limited.response.status).toBe(429);
  });

  // Found via backlog audit: GET /notifications has no pagination, just a
  // flat LIMIT 100 — fine for the history list, but the unread badge used
  // to read straight off that capped list's own length
  // (refreshNotificationsBadge in src/main.js), silently undercounting
  // once a builder passed 100 unread (e.g. a popular auction's worth of
  // bid notifications). unread-count is a dedicated COUNT query instead.
  it('reports the true unread count past the notifications list\'s own 100-row cap', async () => {
    const owner = await signupBuilder('notif-count-owner');
    const statements = Array.from({ length: 105 }, (_, i) =>
      env.DB.prepare('INSERT INTO notifications (notification_id, builder_id, message) VALUES (?, ?, ?)')
        .bind(`notif-count-${i}`, owner.builderId, `Test notification ${i}`));
    await env.DB.batch(statements);

    const listed = await api('/notifications?unreadOnly=true', owner.session());
    expect(listed.body.notifications).toHaveLength(100);

    const count = await api('/notifications/unread-count', owner.session());
    expect(count.response.status).toBe(200);
    expect(count.body).toEqual({ count: 105 });

    // Marking one read drops the true count but not below what the capped
    // list alone could ever have shown.
    await api(`/notifications/notif-count-0`, owner.session({
      method: 'PATCH', body: JSON.stringify({ read: true }),
    }));
    const countAfter = await api('/notifications/unread-count', owner.session());
    expect(countAfter.body).toEqual({ count: 104 });
  });

  it('requires a session for unread-count and never counts another builder\'s notifications', async () => {
    const { owner } = await seedNotifications('unread-count-auth');
    const unauthenticated = await api('/notifications/unread-count');
    expect(unauthenticated.response.status).toBe(401);

    const other = await signupBuilder('notif-count-other');
    const otherCount = await api('/notifications/unread-count', other.session());
    expect(otherCount.body).toEqual({ count: 0 });

    const ownerCount = await api('/notifications/unread-count', owner.session());
    expect(ownerCount.body.count).toBeGreaterThanOrEqual(2);
  });
});

describe('Friendships', () => {
  async function claim(landletId, builder) {
    return api(`/landlets/${landletId}/claim`, builder.session({ method: 'POST' }));
  }

  it('rejects a request between a builder and themselves', async () => {
    const solo = await signupBuilder('friendship-solo');
    const rejected = await api('/friendships', solo.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: solo.builderId }),
    }));
    expect(rejected.response.status).toBe(400);
  });

  it('rejects a request referencing a builder that does not exist', async () => {
    const real = await signupBuilder('friendship-real');
    const rejected = await api('/friendships', real.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: 'builder-does-not-exist' }),
    }));
    expect(rejected.response.status).toBe(400);
  });

  it('sends, lists (with direction), accepts, and shows the accepted friend on both sides', async () => {
    const alice = await signupBuilder('friendship-alice');
    const bob = await signupBuilder('friendship-bob');
    await createGreenbeltLandlet('friendship-bob-landlet');
    await claim('friendship-bob-landlet', bob);

    const sent = await api('/friendships', alice.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: bob.builderId }),
    }));
    expect(sent.response.status).toBe(201);
    expect(sent.body.friendship).toMatchObject({
      requesterBuilderId: alice.builderId,
      recipientBuilderId: bob.builderId,
      status: 'pending',
      otherBuilderId: bob.builderId,
      otherLabel: 'friendship-bob',
      direction: 'outgoing',
    });
    const friendshipId = sent.body.friendship.friendshipId;

    // Found via backlog audit (#319): a new request/its acceptance had no
    // passive way to reach the other side.
    const bobNoticesAfterRequest = await api('/notifications', bob.session());
    expect(bobNoticesAfterRequest.body.notifications.some(
      (n) => n.message === 'friendship-alice sent you a friend request.')).toBe(true);

    // Alice's own list shows it outgoing; Bob's shows the same row incoming.
    const aliceList = await api('/friendships', alice.session());
    expect(aliceList.body.friendships).toHaveLength(1);
    expect(aliceList.body.friendships[0].direction).toBe('outgoing');
    expect(aliceList.body.friendships[0].status).toBe('pending');
    // #610 (owner): a pending request shouldn't hand either side a
    // shortcut straight to the other's lándlet before they've actually
    // agreed to connect — Bob already claimed one above, but it stays
    // hidden from Alice's view of this still-pending request.
    expect(aliceList.body.friendships[0].otherLandlet).toBeNull();

    const bobList = await api('/friendships', bob.session());
    expect(bobList.body.friendships).toHaveLength(1);
    expect(bobList.body.friendships[0].direction).toBe('incoming');
    expect(bobList.body.friendships[0].otherLabel).toBe('friendship-alice');
    // Bob hasn't claimed anything yet at this point in the test — Alice
    // (the one being looked up from Bob's list) has no lándlet.
    expect(bobList.body.friendships[0].otherLandlet).toBeNull();

    // Only the recipient (Bob) can accept.
    const acceptedByRequester = await api(`/friendships/${friendshipId}`, alice.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
    expect(acceptedByRequester.response.status).toBe(403);

    const accepted = await api(`/friendships/${friendshipId}`, bob.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
    expect(accepted.response.status).toBe(200);
    expect(accepted.body.friendship.status).toBe('accepted');

    const aliceNoticesAfterAccept = await api('/notifications', alice.session());
    expect(aliceNoticesAfterAccept.body.notifications.some(
      (n) => n.message === 'friendship-bob accepted your friend request.')).toBe(true);

    // From Alice's side, the reported location is Bob's claimed lándlet.
    const aliceListAfter = await api('/friendships', alice.session());
    expect(aliceListAfter.body.friendships[0].status).toBe('accepted');
    expect(aliceListAfter.body.friendships[0].otherLandlet).toMatchObject({
      landletId: 'friendship-bob-landlet',
    });
  });

  // #369: the existing-pair 409 guard only blocks a repeat against the
  // *same* recipient, so nothing stopped one account cycling through fresh
  // recipients to spam friend-request notifications with no limit at all.
  it('rate-limits repeated friend requests from the same builder, even against different recipients', async () => {
    const requester = await signupBuilder('friendship-rate-limit-requester');
    for (let i = 0; i < 20; i++) {
      const recipient = await signupBuilder(`friendship-rate-limit-recipient-${i}`);
      const attempt = await api('/friendships', requester.session({
        method: 'POST', body: JSON.stringify({ recipientBuilderId: recipient.builderId }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const oneMore = await signupBuilder('friendship-rate-limit-recipient-one-more');
    const limited = await api('/friendships', requester.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: oneMore.builderId }),
    }));
    expect(limited.response.status).toBe(429);
  }, 45000); // 21 real signups (password hashing each time) plus 21 POSTs
  // reliably finishes well under 20s in isolation, but the same
  // scheduling-contention flake documented on the purchase rate-limit
  // test below (this whole file, 300+ tests, one process) applies here too
  // — matching its timeout rather than re-discovering the same flake.

  // #4268: the limit follows the account, not the builder profile (a profile can be reset to a new builder_id).
  it('keys the friend-request limit on the account, so a profile reset cannot refill it', async () => {
    const requester = await signupBuilder('friendship-rate-limit-account-requester');
    const userId = (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(requester.builderId).first()).user_id;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 20 }, () => env.DB.prepare(
      'INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)',
    ).bind(`friend-request:${userId}`, now)));
    const recipient = await signupBuilder('friendship-rate-limit-account-recipient');
    const limited = await api('/friendships', requester.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: recipient.builderId }),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #899: unlike POST above (#369), PATCH (accept) and DELETE (decline/
  // cancel/unfriend) never got a checkRateLimit call at all — a single
  // friendship could be re-accepted (a no-op per #353, but still a live
  // request) or deleted an unbounded number of times per second by either
  // side's own session. Both actions share one bucket
  // (FRIENDSHIP_MUTATE_RATE_LIMIT_MAX), so this exercises PATCH calls
  // against the same already-accepted friendship up to the limit, then
  // confirms DELETE against that same bucket is what finally 429s — same
  // shape as the bundle-mutate rate-limit test in commerce.test.js (#892).
  it('rate-limits repeated friendship mutations (PATCH/DELETE) from the same builder', async () => {
    const alice = await signupBuilder('friendship-mutate-rate-limit-alice');
    const bob = await signupBuilder('friendship-mutate-rate-limit-bob');
    const sent = await api('/friendships', alice.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: bob.builderId }),
    }));
    const friendshipId = sent.body.friendship.friendshipId;
    for (let i = 0; i < 20; i++) {
      const attempt = await api(`/friendships/${friendshipId}`, bob.session({
        method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api(`/friendships/${friendshipId}`, bob.session({ method: 'DELETE' }));
    expect(limited.response.status).toBe(429);
  });

  // #353: the accept UPDATE previously matched regardless of the row's
  // current status, so re-PATCHing an already-accepted friendship kept
  // re-sending the requester a duplicate notification with no limit.
  it('does not re-send a notification (or error) when accepting an already-accepted friendship', async () => {
    const alice = await signupBuilder('friendship-reaccept-alice');
    const bob = await signupBuilder('friendship-reaccept-bob');
    const sent = await api('/friendships', alice.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: bob.builderId }),
    }));
    const friendshipId = sent.body.friendship.friendshipId;

    const firstAccept = await api(`/friendships/${friendshipId}`, bob.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
    expect(firstAccept.response.status).toBe(200);
    expect(firstAccept.body.friendship.status).toBe('accepted');

    for (let i = 0; i < 4; i += 1) {
      const reaccept = await api(`/friendships/${friendshipId}`, bob.session({
        method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
      }));
      expect(reaccept.response.status).toBe(200);
      expect(reaccept.body.friendship.status).toBe('accepted');
    }

    const aliceNotices = await api('/notifications', alice.session());
    const acceptNotices = aliceNotices.body.notifications.filter(
      (n) => n.message === 'friendship-reaccept-bob accepted your friend request.',
    );
    expect(acceptNotices).toHaveLength(1);
  });

  it('rejects a second request between the same pair in either direction', async () => {
    const a = await signupBuilder('friendship-duplicate-a');
    const b = await signupBuilder('friendship-duplicate-b');
    await api('/friendships', a.session({ method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }) }));

    const sameDirection = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    expect(sameDirection.response.status).toBe(409);

    const reverseDirection = await api('/friendships', b.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: a.builderId }),
    }));
    expect(reverseDirection.response.status).toBe(409);
  });

  it('accepts only one of two concurrent requests between the same pair, not both', async () => {
    const a = await signupBuilder('friendship-race-a');
    const b = await signupBuilder('friendship-race-b');

    // Fired together, not awaited one at a time — a read-then-insert
    // implementation could let both requests read "no existing friendship",
    // both pass the check, and both land as separate rows for the same
    // unordered pair, even though only one should ever exist (#259).
    const [first, second] = await Promise.all([
      api('/friendships', a.session({ method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }) })),
      api('/friendships', b.session({ method: 'POST', body: JSON.stringify({ recipientBuilderId: a.builderId }) })),
    ]);
    expect([first.response.status, second.response.status].sort()).toEqual([201, 409]);

    const aList = await api('/friendships', a.session());
    expect(aList.body.friendships).toHaveLength(1);
  });

  it('lets a request be declined (deleted while pending) or an accepted friendship removed', async () => {
    const a = await signupBuilder('friendship-decline-a');
    const b = await signupBuilder('friendship-decline-b');
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    const friendshipId = sent.body.friendship.friendshipId;

    // Either party can decline/cancel a pending request — exercise the
    // recipient's side here since the requester's is covered by "resent".
    const declined = await api(`/friendships/${friendshipId}`, b.session({ method: 'DELETE' }));
    expect(declined.response.status).toBe(200);
    expect(declined.body).toEqual({ deleted: true });

    // #857: same "no passive way to find out" gap #319 already fixed for
    // request/accept — a decline previously left the requester with
    // nothing but re-polling GET /api/friendships to notice.
    const aNoticesAfterDecline = await api('/notifications', a.session());
    expect(aNoticesAfterDecline.body.notifications.some(
      (n) => n.message === 'friendship-decline-b declined your friend request.')).toBe(true);
    // #4756: a tap on the decline notice opens Friends.
    expect(aNoticesAfterDecline.body.notifications.find(
      (n) => n.message === 'friendship-decline-b declined your friend request.').kind).toBe('friends');

    // Declining frees the pair up to request again — proves the DELETE
    // really removed the row rather than just marking it something else.
    const resent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    expect(resent.response.status).toBe(201);

    // The lookup for a nonexistent friendship 404s before any ownership
    // check, so these stay unauthenticated on purpose.
    const deleteMissing = await api('/friendships/friendship-does-not-exist', { method: 'DELETE' });
    expect(deleteMissing.response.status).toBe(404);

    const patchMissing = await api('/friendships/friendship-does-not-exist', {
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    });
    expect(patchMissing.response.status).toBe(404);
  });

  // #1006: the DELETE (decline) branch used to decide whether to notify
  // purely from a pre-fetch `existing.status === 'pending'` read, never
  // re-verified against whether this call's own DELETE actually removed a
  // row — unlike the sibling PATCH/accept branch, which #353 already
  // gated on its own UPDATE's row-count for exactly this reason. Two
  // concurrent DELETEs (fired together, not awaited one at a time, same
  // race shape as the "accepts only one of two concurrent requests" test
  // above) used to both read the pending status and both fire the
  // notification, even though only one of them could actually delete the
  // row.
  it('sends only one decline notification when two DELETEs race the same pending friendship', async () => {
    const a = await signupBuilder('friendship-decline-race-a');
    const b = await signupBuilder('friendship-decline-race-b');
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    const friendshipId = sent.body.friendship.friendshipId;

    // Genuinely concurrent, so either request's own top-level existence
    // check can legitimately run after the other's DELETE already
    // committed, correctly 404ing — that's a real outcome of the race, not
    // a bug. The invariant this test actually cares about is the
    // notification count below, not that both calls land a 200.
    const [first, second] = await Promise.all([
      api(`/friendships/${friendshipId}`, b.session({ method: 'DELETE' })),
      api(`/friendships/${friendshipId}`, b.session({ method: 'DELETE' })),
    ]);
    expect([first.response.status, second.response.status].every((s) => s === 200 || s === 404)).toBe(true);

    const aNotices = await api('/notifications', a.session());
    const declineNotices = aNotices.body.notifications.filter(
      (n) => n.message === 'friendship-decline-race-b declined your friend request.',
    );
    expect(declineNotices).toHaveLength(1);
  });

  // #1197: the DELETE (decline) branch's response used to be unconditional
  // `{ deleted: true }`, never checking whether its own conditional DELETE
  // actually removed a row -- so a decline that lost a race to a
  // concurrent PATCH/accept from the same recipient (two tabs/devices)
  // still reported `deleted: true` even though the friendship survived,
  // now 'accepted'. Fired together (not awaited one at a time), same race
  // shape as the DELETE-vs-DELETE test above, but PATCH-vs-DELETE this
  // time. More than two orderings are actually possible here (unlike that
  // simpler test) -- `isDecline` is decided by each request's own
  // `existing.status` read, so a DELETE whose own read happens to land
  // after the PATCH's UPDATE already committed sees 'accepted' and takes
  // the plain unconditional-unfriend path instead, which legitimately
  // succeeds even though accept also won. The one invariant that has to
  // hold regardless of which interleaving occurs -- and the one the bug
  // broke -- is that DELETE's response is never `200` unless the row is
  // actually gone afterward.
  it('never reports a decline as successful when it actually lost a race to a concurrent accept', async () => {
    const a = await signupBuilder('friendship-accept-decline-race-a');
    const b = await signupBuilder('friendship-accept-decline-race-b');
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    const friendshipId = sent.body.friendship.friendshipId;

    const [acceptResult, declineResult] = await Promise.all([
      api(`/friendships/${friendshipId}`, b.session({ method: 'PATCH', body: JSON.stringify({ status: 'accepted' }) })),
      api(`/friendships/${friendshipId}`, b.session({ method: 'DELETE' })),
    ]);

    const row = await env.DB.prepare('SELECT status FROM friendships WHERE friendship_id = ?').bind(friendshipId).first();

    expect([200, 404]).toContain(acceptResult.response.status);
    if (declineResult.response.status === 200) {
      expect(row).toBeNull();
    } else {
      // The only other legitimate outcome: the conditional delete lost the
      // race (row still 'accepted'), correctly reported as 409 rather than
      // a false `deleted: true`.
      expect(declineResult.response.status).toBe(409);
      expect(row?.status).toBe('accepted');
    }
  });

  it('rejects an invalid status transition', async () => {
    const a = await signupBuilder('friendship-invalid-status-a');
    const b = await signupBuilder('friendship-invalid-status-b');
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    // Must be the recipient to get past the ownership check to the status
    // validation this test is actually about.
    const rejected = await api(`/friendships/${sent.body.friendship.friendshipId}`, b.session({
      method: 'PATCH', body: JSON.stringify({ status: 'pending' }),
    }));
    expect(rejected.response.status).toBe(400);
  });

  // #728: GET /friendships had no LIMIT at all before this — the one list
  // endpoint #711's sibling-endpoint audit missed. Now cursor-paginated,
  // newest-first (descending on created_at/friendship_id), same shape
  // GET /notifications already uses. Paging through with a small limit
  // should reassemble the exact same set and order a single call (well
  // under the default 100 cap) returns, with nextCursor turning null
  // exactly on the last page.
  it('paginates GET /friendships with a descending cursor', async () => {
    const requester = await signupBuilder('friendship-page-requester');
    for (const name of ['friendship-page-a', 'friendship-page-b', 'friendship-page-c']) {
      const recipient = await signupBuilder(name);
      await api('/friendships', requester.session({
        method: 'POST', body: JSON.stringify({ recipientBuilderId: recipient.builderId }),
      }));
    }

    const whole = await api('/friendships', requester.session());
    expect(whole.body.nextCursor).toBeNull();
    expect(whole.body.friendships).toHaveLength(3);

    const paged = [];
    let cursor;
    for (;;) {
      const query = new URLSearchParams({ limit: '1' });
      if (cursor) query.set('cursor', cursor);
      const page = await api(`/friendships?${query}`, requester.session());
      expect(page.response.status).toBe(200);
      expect(page.body.friendships.length).toBeLessThanOrEqual(1);
      paged.push(...page.body.friendships);
      if (!page.body.nextCursor) break;
      cursor = page.body.nextCursor;
    }
    expect(paged.map((f) => f.friendshipId)).toEqual(whole.body.friendships.map((f) => f.friendshipId));
  });

  // #1434: the list query's `(requester_builder_id = ? OR recipient_builder_id
  // = ?) ... ORDER BY created_at DESC, friendship_id DESC` had no index
  // covering either side's sort key — same "schema-only change, check the
  // index exists" shape as the auctions/auction_bids test above. The old
  // single-column indexes are dropped in the same migration (now a strict
  // leftmost-prefix subset of the composite ones), so this also confirms
  // that drop didn't silently no-op.
  it('indexes friendships on each side of the requester/recipient OR, covering the sort', async () => {
    const indexes = (await env.DB.prepare('PRAGMA index_list(friendships)').all()).results;
    // #3145: re-expressed on the account columns (migration 0188); the
    // builder-keyed indexes went with the old table.
    expect(indexes.some((idx) => idx.name === 'idx_friendships_requester_user_created')).toBe(true);
    expect(indexes.some((idx) => idx.name === 'idx_friendships_recipient_user_created')).toBe(true);
    expect(indexes.some((idx) => idx.name === 'idx_friendships_requester_created')).toBe(false);
    expect(indexes.some((idx) => idx.name === 'idx_friendships_recipient_created')).toBe(false);
    expect(indexes.some((idx) => idx.name === 'idx_friendships_requester')).toBe(false);
    expect(indexes.some((idx) => idx.name === 'idx_friendships_recipient')).toBe(false);
  });
});
