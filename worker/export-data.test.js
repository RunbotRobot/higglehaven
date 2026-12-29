// #1984 (sub-issue of #1983, owner-greenlit on #1480): GET /api/auth/export-data,
// the foundational endpoint + identity/profile section of the GDPR/CCPA
// "right to access" companion to #1145's own "right to erasure". Later
// sub-issues (#1985 commerce/economy, #1986 social/content) add their own
// top-level keys to this same response shape -- this file covers the
// `profile` section #1984 itself ships, plus the `commerce` section #1985
// adds below.
import {
  applyD1Migrations, env,
} from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import {
  api, extractSessionCookie, signup, signupBuilder, signupSeller, withSession,
} from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('GET /auth/export-data (#1984)', () => {
  it('requires a session', async () => {
    const anon = await api('/auth/export-data');
    expect(anon.response.status).toBe(401);
  });

  it('returns the account and builder profile, with no seller profile yet', async () => {
    const account = await signupBuilder('export-data-builder');
    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.exportedAt).toBeTruthy();
    expect(result.body.profile.account.email).toBe(account.email);
    expect(result.body.profile.account.password_hash).toBeUndefined();
    expect(result.body.profile.builder.builderId).toBe(account.builderId);
    expect(result.body.profile.seller).toBeNull();
    expect(result.body.profile.diditVerificationSessions).toEqual([]);
  });

  it('includes the seller profile once one exists', async () => {
    const email = `export-data-seller-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here', { username: 'export-data-seller' });
    const sessionToken = extractSessionCookie(signedUp.response);
    await api('/sellers/me', withSession(sessionToken));
    const result = await api('/auth/export-data', withSession(sessionToken));
    expect(result.response.status).toBe(200);
    expect(result.body.profile.seller).not.toBeNull();
    expect(result.body.profile.seller.label).toBe('export-data-seller');
  });

  it('includes didit verification sessions by status/timestamp only, never a raw payload', async () => {
    const account = await signupBuilder('export-data-didit');
    const userId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(account.email).first()).user_id;
    await env.DB.prepare(
      'INSERT INTO didit_verification_sessions (session_id, user_id, status, processed_at) VALUES (?, ?, ?, ?)',
    ).bind('didit-export-test-session', userId, 'approved', '2026-10-01T00:00:00.000Z').run();

    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.profile.diditVerificationSessions).toEqual([{
      sessionId: 'didit-export-test-session',
      status: 'approved',
      createdAt: expect.any(String),
      processedAt: '2026-10-01T00:00:00.000Z',
    }]);
  });

  // #2385 (owner decision 2026-10-25): account_moderation_decisions rows
  // naming this account's own builder as subject belong in the export --
  // but only outcome/reasoning/decidedAt, never rubric_version or the
  // secondary-review fields (decision methodology, deliberately kept off
  // anything a user could read and reverse-engineer).
  it('includes account moderation decisions by outcome/reasoning/timestamp only, never the rubric or review fields', async () => {
    const account = await signupBuilder('export-data-moderation');
    await env.DB.prepare(`
      INSERT INTO account_moderation_decisions
        (decision_id, decision_type, subject_builder_id, outcome, rubric_version, reasoning, decided_by, decided_at,
         review_status, reviewed_by, review_outcome, review_notes, reviewed_at)
      VALUES (?, 'stripe_reinstatement', ?, 'denied', 'v3-secret-thresholds', 'Repeat chargeback pattern within 90 days', 'claude',
              '2026-10-01T00:00:00.000Z', 'reviewed', 'admin-x', 'confirmed', 'internal notes a user must never see', '2026-10-02T00:00:00.000Z')
    `).bind('moderation-export-test-decision', account.builderId).run();

    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.profile.moderationDecisions).toEqual([{
      outcome: 'denied',
      reasoning: 'Repeat chargeback pattern within 90 days',
      decidedAt: '2026-10-01T00:00:00.000Z',
    }]);
  });

  it('reports no moderation decisions for an account with none', async () => {
    const account = await signupBuilder('export-data-moderation-none');
    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.profile.moderationDecisions).toEqual([]);
  });

  // #2385: the subject's own account is the only one this export scopes
  // by -- a decision naming a DIFFERENT builder as subject must never leak
  // into this account's own export just because both rows exist in the
  // same table.
  it('does not include another builder\'s own moderation decisions', async () => {
    const account = await signupBuilder('export-data-moderation-other');
    const other = await signupBuilder('export-data-moderation-victim');
    await env.DB.prepare(`
      INSERT INTO account_moderation_decisions
        (decision_id, decision_type, subject_builder_id, outcome, rubric_version, reasoning, decided_by)
      VALUES (?, 'stripe_reinstatement', ?, 'approved', 'v3', 'Not this account', 'claude')
    `).bind('moderation-export-test-other-decision', other.builderId).run();

    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.profile.moderationDecisions).toEqual([]);
  });

  it('rate-limits repeated calls from the same account', async () => {
    const account = await signupBuilder('export-data-rate-limit');
    for (let i = 0; i < 10; i += 1) {
      const attempt = await api('/auth/export-data', account.session());
      expect(attempt.response.status).toBe(200);
    }
    const limited = await api('/auth/export-data', account.session());
    expect(limited.response.status).toBe(429);
  });
});

// #1985 (sub-issue of #1983): the commerce/economy section -- purchases
// (as buyer), owned avatars/animations, video-generation jobs, higgles
// redemptions/earnings, authored bundles, and tax_1099_forms submission
// metadata (owner decision 2026-10-24: form type/tax year/status/gross
// income/timestamps, never the raw decrypted taxIdNumber/foreignTaxId).
// Deliberately excludes owned_avatar_purchases/owned_animation_purchases
// (internal grant-bookkeeping tables with no field not already present on
// the corresponding owned_avatars/owned_animations row itself).
describe('GET /auth/export-data commerce section (#1985)', () => {
  it('returns every commerce list empty for a fresh account with no builder profile at all', async () => {
    const email = `export-data-commerce-no-builder-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here', { username: 'export-data-no-builder' });
    const sessionToken = extractSessionCookie(signedUp.response);
    const result = await api('/auth/export-data', withSession(sessionToken));
    expect(result.response.status).toBe(200);
    expect(result.body.commerce).toEqual({
      purchasesAsBuyer: [],
      ownedAvatars: [],
      ownedAnimations: [],
      videoGenerationJobs: [],
      avatarGenerationJobs: [],
      higglesRedemptions: [],
      higglesEarningsEvents: [],
      higglesBalanceChanges: [],
      bundles: [],
      commissionHolds: [],
      auctionsRun: [],
      auctionBidsPlaced: [],
      suspendedPlacements: [],
      creditOrbsCollected: [],
      listings: [],
      tax1099Forms: [],
      purchaseTabs: [],
      bankPayments: [],
      bankReturns: [],
      disputeRecoveries: [],
      sellerDebts: [],
      bankEarlyUse: [],
      tabCard: null,
      spendEarningsConsent: null,
    });
  });

  it('returns every commerce list empty for a fresh builder with no commerce history', async () => {
    const account = await signupBuilder('export-data-commerce-empty');
    const result = await api('/auth/export-data', account.session());
    expect(result.response.status).toBe(200);
    expect(result.body.commerce).toEqual({
      purchasesAsBuyer: [],
      ownedAvatars: [],
      ownedAnimations: [],
      videoGenerationJobs: [],
      avatarGenerationJobs: [],
      higglesRedemptions: [],
      higglesEarningsEvents: [],
      higglesBalanceChanges: [],
      bundles: [],
      commissionHolds: [],
      auctionsRun: [],
      auctionBidsPlaced: [],
      suspendedPlacements: [],
      creditOrbsCollected: [],
      listings: [],
      tax1099Forms: [],
      purchaseTabs: [],
      bankPayments: [],
      bankReturns: [],
      disputeRecoveries: [],
      sellerDebts: [],
      bankEarlyUse: [],
      tabCard: null,
      spendEarningsConsent: null,
    });
  });

  it('includes a purchase made as buyer, scoped by buyer_builder_id not builder_id (the host)', async () => {
    const host = await signupBuilder('export-data-commerce-host');
    const buyer = await signupBuilder('export-data-commerce-buyer');
    const purchaseId = `purchase-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO purchases (
        purchase_id, instance_id, template_id, builder_id, buyer_builder_id, unit_price_cents, quantity,
        total_cents, commission_cents, builder_share_cents, platform_share_cents, shipping_address_json
      ) VALUES (?, 'export-data-instance', 'export-data-template', ?, ?, 500, 1, 500, 10, 490, 10, ?)
    `).bind(purchaseId, host.builderId, buyer.builderId, JSON.stringify({ name: 'Export Buyer', line1: '1 Export Street', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' })).run();

    const buyerResult = await api('/auth/export-data', buyer.session());
    expect(buyerResult.body.commerce.purchasesAsBuyer).toHaveLength(1);
    expect(buyerResult.body.commerce.purchasesAsBuyer[0]).toMatchObject({
      purchaseId, builderId: host.builderId, buyerBuilderId: buyer.builderId, totalCents: 500,
      // #4599: the address an order was bought for is the buyer's own personal data, so their export lists it.
      shippingAddress: { name: 'Export Buyer', line1: '1 Export Street', city: 'Portland', country: 'US' },
    });

    // The host earned commission on this purchase but didn't buy anything —
    // buyer_builder_id, not builder_id, is what scopes "as buyer".
    const hostResult = await api('/auth/export-data', host.session());
    expect(hostResult.body.commerce.purchasesAsBuyer).toEqual([]);
  });

  it('includes owned avatars and animations with their purchasedAt timestamp', async () => {
    const builder = await signupBuilder('export-data-commerce-owned');
    await env.DB.prepare(`
      INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents)
      VALUES ('export-data-avatar-template', 'Export Data Avatar', 'avatar', '#123456', 1, 1, 2, 500)
    `).run();
    await env.DB.prepare(`
      INSERT INTO catalog_templates (template_id, name, category, color, width_m, depth_m, height_m, price_cents)
      VALUES ('export-data-animation-template', 'Export Data Animation', 'animation', '#654321', 1, 1, 2, 500)
    `).run();
    await env.DB.prepare(`
      INSERT INTO owned_avatars (builder_id, template_id, purchased_at) VALUES (?, 'export-data-avatar-template', '2026-10-01T00:00:00.000Z')
    `).bind(builder.builderId).run();
    await env.DB.prepare(`
      INSERT INTO owned_animations (builder_id, template_id, purchased_at) VALUES (?, 'export-data-animation-template', '2026-10-02T00:00:00.000Z')
    `).bind(builder.builderId).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.commerce.ownedAvatars).toEqual([expect.objectContaining({
      templateId: 'export-data-avatar-template', purchasedAt: '2026-10-01T00:00:00.000Z',
    })]);
    expect(result.body.commerce.ownedAnimations).toEqual([expect.objectContaining({
      templateId: 'export-data-animation-template', purchasedAt: '2026-10-02T00:00:00.000Z',
    })]);
  });

  it('includes video generation jobs, higgles redemptions, and higgles earnings events', async () => {
    const builder = await signupBuilder('export-data-commerce-economy');
    await env.DB.prepare(`
      INSERT INTO video_generation_jobs (job_id, builder_id, provider_task_id, status, model_url)
      VALUES ('export-data-job', ?, 'export-data-task', 'complete', '/uploads/export-data.glb')
    `).bind(builder.builderId).run();
    const redemptionId = `redemption-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, stripe_transfer_id, stripe_payout_id)
      VALUES (?, ?, 10000, 'tr_export_data', 'po_export_data')
    `).bind(redemptionId, builder.builderId).run();
    const eventId = `earnings-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO higgles_earnings_events (event_id, builder_id, amount_cents) VALUES (?, ?, 250)
    `).bind(eventId, builder.builderId).run();

    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents + 250 WHERE builder_id = ?').bind(builder.builderId).run(); // #5912: the ledger writes the line itself

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.commerce.videoGenerationJobs).toEqual([{
      jobId: 'export-data-job', providerTaskId: 'export-data-task', status: 'complete',
      modelUrl: '/uploads/export-data.glb', error: null, createdAt: expect.any(String), processedAt: null,
    }]);
    expect(result.body.commerce.higglesRedemptions).toEqual([{
      redemptionId, amountCents: 10000, stripeTransferId: 'tr_export_data', stripePayoutId: 'po_export_data',
      createdAt: expect.any(String),
    }]);
    expect(result.body.commerce.higglesEarningsEvents).toEqual([{
      eventId, amountCents: 250, amountUnits: 0, createdAt: expect.any(String), // #5248: the part under a cent, 0 here
    }]);
    expect(result.body.commerce.higglesBalanceChanges).toEqual([{
      changeId: expect.any(Number), deltaUnits: 250 * 1000000, balanceAfterCents: expect.any(Number), fractionAfterUnits: 0,
      kind: null, purchaseId: null, redemptionId: null, bidId: null, landletId: null, createdAt: expect.any(String),
    }]);
  });

  it('includes authored bundles', async () => {
    const builder = await signupBuilder('export-data-commerce-bundles');
    const bundleId = `bundle-${crypto.randomUUID()}`;
    await env.DB.prepare(
      "INSERT INTO bundles (bundle_id, builder_id, name, items_json) VALUES (?, ?, 'Export Data Bundle', '[]')",
    ).bind(bundleId, builder.builderId).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.commerce.bundles).toEqual([expect.objectContaining({ bundleId, name: 'Export Data Bundle' })]);
  });

  it('scopes every commerce list to the requesting builder only, never another builder\'s own', async () => {
    const builderA = await signupBuilder('export-data-commerce-scope-a');
    const builderB = await signupBuilder('export-data-commerce-scope-b');
    const bundleId = `bundle-${crypto.randomUUID()}`;
    await env.DB.prepare(
      "INSERT INTO bundles (bundle_id, builder_id, name, items_json) VALUES (?, ?, 'Builder B Bundle', '[]')",
    ).bind(bundleId, builderB.builderId).run();

    const resultA = await api('/auth/export-data', builderA.session());
    expect(resultA.body.commerce.bundles).toEqual([]);
  });

  // Owner decision 2026-10-24 (resolving #1983's own "Real judgment calls"
  // section): tax_1099_forms submission metadata is included, but the raw
  // decrypted taxIdNumber/foreignTaxId (payee_tax_id_encrypted) never is.
  it('includes tax_1099_forms submission metadata but never the raw encrypted tax id', async () => {
    const builder = await signupBuilder('export-data-commerce-tax-forms');
    const userId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(builder.email).first()).user_id;
    const formId = `form-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO tax_1099_forms (
        form_id, user_id, tax_year, form_type, status, gross_income_cents, generated_at, approved_at,
        filed_at, filing_reference, payee_email, payee_tax_id_encrypted, payee_tax_form_type
      ) VALUES (?, ?, 2026, '1099-nec', 'filed', 50000, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z',
        '2026-01-03T00:00:00.000Z', 'filing-ref-123', ?, 'super-secret-encrypted-ssn', 'w9')
    `).bind(formId, userId, builder.email).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.response.status).toBe(200);
    expect(result.body.commerce.tax1099Forms).toEqual([{
      formId, taxYear: 2026, formType: '1099-nec', status: 'filed', grossIncomeCents: 50000,
      generatedAt: '2026-01-01T00:00:00.000Z', approvedAt: '2026-01-02T00:00:00.000Z',
      filedAt: '2026-01-03T00:00:00.000Z', filingReference: 'filing-ref-123',
    }]);
    const serialized = JSON.stringify(result.body.commerce.tax1099Forms);
    expect(serialized).not.toContain('super-secret-encrypted-ssn');
    expect(serialized).not.toContain('payee_tax_id_encrypted');
  });

  it('includes tax_1099_forms for an account with no builder profile at all (keyed by user_id, not builder_id)', async () => {
    const email = `export-data-tax-no-builder-${crypto.randomUUID()}@example.com`;
    const signedUp = await signup(email, 'a fine long password here', { username: 'export-data-tax-no-builder' });
    const sessionToken = extractSessionCookie(signedUp.response);
    const userId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(email).first()).user_id;
    const formId = `form-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO tax_1099_forms (form_id, user_id, tax_year, form_type, status, gross_income_cents, generated_at)
      VALUES (?, ?, 2026, '1099-k', 'draft', 1000, '2026-01-01T00:00:00.000Z')
    `).bind(formId, userId).run();

    const result = await api('/auth/export-data', withSession(sessionToken));
    expect(result.response.status).toBe(200);
    expect(result.body.commerce.tax1099Forms).toEqual([expect.objectContaining({ formId, taxYear: 2026, formType: '1099-k' })]);
  });

  it('scopes tax_1099_forms to the requesting account only, never another user\'s own', async () => {
    const builderA = await signupBuilder('export-data-tax-scope-a');
    const builderB = await signupBuilder('export-data-tax-scope-b');
    const userIdB = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(builderB.email).first()).user_id;
    await env.DB.prepare(`
      INSERT INTO tax_1099_forms (form_id, user_id, tax_year, form_type, status, gross_income_cents, generated_at)
      VALUES (?, ?, 2026, '1099-nec', 'draft', 1000, '2026-01-01T00:00:00.000Z')
    `).bind(`form-${crypto.randomUUID()}`, userIdB).run();

    const resultA = await api('/auth/export-data', builderA.session());
    expect(resultA.body.commerce.tax1099Forms).toEqual([]);
  });
});

// #1986 (sub-issue of #1983): the `social` section.
describe('GET /auth/export-data -- social section (#1986)', () => {
  async function signupIdVerifiedBuilder(label) {
    const builder = await signupBuilder(label);
    await env.DB.prepare("UPDATE users SET trust_tier = 'id_verified' WHERE user_id = (SELECT user_id FROM builders WHERE builder_id = ?)")
      .bind(builder.builderId).run();
    return builder;
  }

  async function becomeFriends(a, b) {
    const sent = await api('/friendships', a.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: b.builderId }),
    }));
    await api(`/friendships/${sent.body.friendship.friendshipId}`, b.session({
      method: 'PATCH', body: JSON.stringify({ status: 'accepted' }),
    }));
  }

  async function createTemplate(templateId) {
    const created = await api('/catalog', {
      method: 'POST',
      body: JSON.stringify({
        templateId, name: `Export test product ${templateId}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 },
      }),
    });
    expect(created.response.status).toBe(201);
    return templateId;
  }

  async function createPurchase(templateId, buyer) {
    const host = (await api('/builders', { method: 'POST', body: JSON.stringify({ label: `Host for ${templateId} ${crypto.randomUUID()}` }) })).body.builder;
    const purchaseId = `purchase-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO purchases
        (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, buyer_builder_id,
         unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, 500, 1, 500, 10, 5, 5)
    `).bind(purchaseId, `instance-${crypto.randomUUID()}`, templateId, host.builderId, `seller-${crypto.randomUUID()}`, buyer.builder.label, buyer.builderId).run();
    return purchaseId;
  }

  it('includes friendships, direct messages, and the notification a DM fires', async () => {
    const alice = await signupIdVerifiedBuilder('export-social-alice');
    const bob = await signupIdVerifiedBuilder('export-social-bob');
    await becomeFriends(alice, bob);
    // #2384: a real other-side label/landlet, same as GET /api/friendships
    // would report for this exact accepted pair -- exportSocialSection used
    // to pass two brand-new empty Maps into friendshipFromRow instead of
    // real lookups, so these always came back null regardless of status.
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES (?, ?, ?, 'claimed')
    `).bind('export-social-bob-landlet', 'Export Social Bob Landlet', bob.builderId).run();
    const sent = await api('/direct-messages', alice.session({
      method: 'POST', body: JSON.stringify({ recipientBuilderId: bob.builderId, text: 'Hi Bob, from the export test' }),
    }));
    expect(sent.response.status).toBe(201);

    const aliceExport = await api('/auth/export-data', alice.session());
    expect(aliceExport.body.social.friendships).toHaveLength(1);
    expect(aliceExport.body.social.friendships[0].otherBuilderId).toBe(bob.builderId);
    expect(aliceExport.body.social.friendships[0].otherLabel).toBe('export-social-bob');
    // #5957: a friend's lándlet is no longer reported, and a live position is never part of an export.
    expect(aliceExport.body.social.friendships[0].otherPlace).toBeNull();
    expect(aliceExport.body.social.friendships[0]).not.toHaveProperty('otherLandlet');
    expect(aliceExport.body.social.directMessages).toHaveLength(1);
    expect(aliceExport.body.social.directMessages[0].text).toBe('Hi Bob, from the export test');

    const bobExport = await api('/auth/export-data', bob.session());
    expect(bobExport.body.social.friendships).toHaveLength(1);
    expect(bobExport.body.social.friendships[0].otherLabel).toBe('export-social-alice');
    expect(bobExport.body.social.directMessages).toHaveLength(1);
    expect(bobExport.body.social.notifications.some((n) => n.message.includes('sent you a message'))).toBe(true);
  });

  it('does not exceed D1\'s bound-parameter cap when a builder has more than 100 distinct friendships (#2703)', async () => {
    const alice = await signupBuilder('export-social-many-friends-alice');
    // #3145: friendships key on the account, so each friend is a real user
    // with a builder profile; Alice's own user id comes from hers.
    const aliceUserId = (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?')
      .bind(alice.builderId).first()).user_id;
    const otherIds = [];
    for (let i = 0; i < 101; i++) {
      const otherId = `export-social-many-friends-other-${i}`;
      const otherUserId = `export-social-many-friends-user-${i}`;
      otherIds.push(otherId);
      await env.DB.prepare(
        'INSERT INTO users (user_id, email, username, password_hash) VALUES (?, ?, ?, ?)',
      ).bind(otherUserId, `export-many-friends-${i}@example.test`, `export-many-friends-${i}`, 'x').run();
      await env.DB.prepare(
        'INSERT INTO builders (builder_id, label, user_id) VALUES (?, ?, ?)',
      ).bind(otherId, `export-social-many-friends-other-${i}`, otherUserId).run();
      await env.DB.prepare(
        "INSERT INTO friendships (friendship_id, requester_user_id, recipient_user_id, status) VALUES (?, ?, ?, 'accepted')",
      ).bind(`export-social-many-friends-${i}`, aliceUserId, otherUserId).run();
    }

    const aliceExport = await api('/auth/export-data', alice.session());
    expect(aliceExport.response.status).toBe(200);
    expect(aliceExport.body.social.friendships).toHaveLength(101);
    expect(new Set(aliceExport.body.social.friendships.map((f) => f.otherBuilderId))).toEqual(new Set(otherIds));
    expect(aliceExport.body.social.friendships.every((f) => f.otherLabel !== null)).toBe(true);
  });

  it('includes a product review and seller feedback authored as the buyer, via the real purchase_id link', async () => {
    const buyer = await signupBuilder('export-social-buyer');
    const templateId = await createTemplate('export-social-template');
    const purchaseId = await createPurchase(templateId, buyer);

    const review = await api(`/catalog/${templateId}/reviews`, buyer.session({
      method: 'POST', body: JSON.stringify({ rating: 5, text: 'Great for the export test' }),
    }));
    expect(review.response.status).toBe(201);
    const feedback = await api(`/purchases/${purchaseId}/feedback`, buyer.session({
      method: 'POST', body: JSON.stringify({ rating: 4, text: 'Good service' }),
    }));
    expect(feedback.response.status).toBe(201);

    const result = await api('/auth/export-data', buyer.session());
    expect(result.body.social.productReviews).toHaveLength(1);
    expect(result.body.social.productReviews[0].text).toBe('Great for the export test');
    expect(result.body.social.sellerFeedback).toHaveLength(1);
    expect(result.body.social.sellerFeedback[0].text).toBe('Good service');
  });

  it('includes sign posts by this account\'s real user_id, not another account\'s', async () => {
    const author = await signupBuilder('export-social-sign-author');
    const stranger = await signupBuilder('export-social-sign-stranger');
    const authorUserId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(author.email).first()).user_id;
    const strangerUserId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(stranger.email).first()).user_id;
    const templateId = await createTemplate('export-social-sign-template');
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES (?, ?, ?, 'claimed')
    `).bind('export-social-sign-landlet', 'Export Sign Landlet', author.builderId).run();
    await env.DB.prepare(`
      INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, is_community_sign)
      VALUES (?, ?, ?, 0, 0, 1)
    `).bind('export-social-sign-instance', 'export-social-sign-landlet', templateId).run();
    await env.DB.prepare(`
      INSERT INTO sign_posts (post_id, instance_id, author_label, text, user_id) VALUES (?, ?, ?, ?, ?)
    `).bind('export-social-sign-post', 'export-social-sign-instance', author.builder.label, 'My own sign post', authorUserId).run();
    await env.DB.prepare(`
      INSERT INTO sign_posts (post_id, instance_id, author_label, text, user_id) VALUES (?, ?, ?, ?, ?)
    `).bind('export-social-sign-post-stranger', 'export-social-sign-instance', stranger.builder.label, 'A stranger\'s sign post', strangerUserId).run();

    const authorExport = await api('/auth/export-data', author.session());
    expect(authorExport.body.social.signPosts).toHaveLength(1);
    expect(authorExport.body.social.signPosts[0].text).toBe('My own sign post');
  });

  // #2032's own migrations/0135_calendar_events_user_id.sql gave
  // calendar_events a real user_id FK (same shape sign_posts already got
  // in #1830) -- this used to match on author_label alone, a spoofable
  // approximation this test's own old title called out explicitly. A row
  // with no user_id at all (predating that migration) is correctly left
  // out, same as the sign-posts test above does for a stranger's post.
  it('includes calendar events by this account\'s real user_id, not another account\'s or a legacy unattributed one', async () => {
    const author = await signupBuilder('export-social-calendar-author');
    const stranger = await signupBuilder('export-social-calendar-stranger');
    const authorUserId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(author.email).first()).user_id;
    const strangerUserId = (await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(stranger.email).first()).user_id;
    const templateId = await createTemplate('export-social-calendar-template');
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES (?, ?, ?, 'claimed')
    `).bind('export-social-calendar-landlet', 'Export Calendar Landlet', author.builderId).run();
    await env.DB.prepare(`
      INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m, is_community_calendar)
      VALUES (?, ?, ?, 0, 0, 1)
    `).bind('export-social-calendar-instance', 'export-social-calendar-landlet', templateId).run();
    await env.DB.prepare(`
      INSERT INTO calendar_events (event_id, instance_id, author_label, text, user_id) VALUES (?, ?, ?, ?, ?)
    `).bind('export-social-calendar-event', 'export-social-calendar-instance', author.builder.label, 'My own calendar event', authorUserId).run();
    await env.DB.prepare(`
      INSERT INTO calendar_events (event_id, instance_id, author_label, text, user_id) VALUES (?, ?, ?, ?, ?)
    `).bind('export-social-calendar-event-other', 'export-social-calendar-instance', stranger.builder.label, 'Not my event', strangerUserId).run();
    // A legacy row predating migrations/0135 — no user_id to attribute at
    // all, even though its author_label happens to match today.
    await env.DB.prepare(`
      INSERT INTO calendar_events (event_id, instance_id, author_label, text) VALUES (?, ?, ?, ?)
    `).bind('export-social-calendar-event-legacy', 'export-social-calendar-instance', author.builder.label, 'Pre-migration, unattributed').run();

    const result = await api('/auth/export-data', author.session());
    expect(result.body.social.calendarEvents).toHaveLength(1);
    expect(result.body.social.calendarEvents[0].text).toBe('My own calendar event');
  });

  it('includes saved level layouts with their saved instances', async () => {
    const builder = await signupBuilder('export-social-saved-layout');
    const templateId = await createTemplate('export-social-saved-layout-template');
    await env.DB.prepare(`
      INSERT INTO saved_level_layouts (saved_layout_id, builder_id, source_level_index, name)
      VALUES (?, ?, 0, 'My Saved Layout')
    `).bind('export-social-saved-layout', builder.builderId).run();
    await env.DB.prepare(`
      INSERT INTO saved_layout_instances (saved_layout_id, source_instance_id, template_id, x_m, y_m, z_m)
      VALUES (?, ?, ?, 1, 2, 0)
    `).bind('export-social-saved-layout', 'export-social-saved-instance', templateId).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.social.savedLevelLayouts).toHaveLength(1);
    expect(result.body.social.savedLevelLayouts[0].name).toBe('My Saved Layout');
    expect(result.body.social.savedLevelLayouts[0].instanceCount).toBe(1);
    expect(result.body.social.savedLevelLayouts[0].instances).toHaveLength(1);
  });

  it('includes landlet versions and their instances, for landlets this builder currently owns', async () => {
    const builder = await signupBuilder('export-social-landlet-version');
    const templateId = await createTemplate('export-social-landlet-version-template');
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES (?, ?, ?, 'claimed')
    `).bind('export-social-version-landlet', 'Export Version Landlet', builder.builderId).run();
    await env.DB.prepare(`
      INSERT INTO landlet_versions (version_id, landlet_id, version_number, name) VALUES (?, ?, 1, 'v1')
    `).bind('export-social-version', 'export-social-version-landlet').run();
    await env.DB.prepare(`
      INSERT INTO version_instances (version_id, source_instance_id, template_id, x_m, y_m, z_m, rotation_z_rad)
      VALUES (?, ?, ?, 1, 2, 0, 0)
    `).bind('export-social-version', 'export-social-version-instance', templateId).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.social.landletVersions).toHaveLength(1);
    expect(result.body.social.landletVersions[0].name).toBe('v1');
    expect(result.body.social.landletVersions[0].instanceCount).toBe(1);
    expect(result.body.social.landletVersions[0].instances).toHaveLength(1);
  });

  // #2185: archived_landlet_versions/archived_version_instances
  // (migrations/0140) preserve a landlet's version history past its
  // source landlet changing hands -- a real builder_id column, not an
  // ownership-join approximation like landletVersions above, so this
  // exercises the direct match and confirms sourceLandletId round-trips.
  it('includes archived landlet versions and their instances, by builder_id directly', async () => {
    const builder = await signupBuilder('export-social-archived-version');
    const templateId = await createTemplate('export-social-archived-version-template');
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES (?, ?, ?, 'greenbelt')
    `).bind('export-social-archived-version-landlet', 'Export Archived Version Landlet', builder.builderId).run();
    await env.DB.prepare(`
      INSERT INTO archived_landlet_versions (version_id, builder_id, source_landlet_id, version_number, name, created_at)
      VALUES (?, ?, ?, 1, 'archived-v1', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    `).bind('export-social-archived-version', builder.builderId, 'export-social-archived-version-landlet').run();
    await env.DB.prepare(`
      INSERT INTO archived_version_instances (version_id, source_instance_id, template_id, x_m, y_m, z_m, rotation_z_rad)
      VALUES (?, ?, ?, 1, 2, 0, 0)
    `).bind('export-social-archived-version', 'export-social-archived-version-instance', templateId).run();

    const result = await api('/auth/export-data', builder.session());
    expect(result.body.social.archivedLandletVersions).toHaveLength(1);
    expect(result.body.social.archivedLandletVersions[0].name).toBe('archived-v1');
    expect(result.body.social.archivedLandletVersions[0].sourceLandletId).toBe('export-social-archived-version-landlet');
    expect(result.body.social.archivedLandletVersions[0].instanceCount).toBe(1);
    expect(result.body.social.archivedLandletVersions[0].instances).toHaveLength(1);
  });

  // #2185: archived_landlet_versions keys directly on builder_id, not
  // landlet ownership -- confirms another builder's archived version
  // never leaks into this account's own export.
  it('scopes archived landlet versions to the requesting builder only, never another builder\'s own', async () => {
    const owner = await signupBuilder('export-social-archived-version-owner');
    const other = await signupBuilder('export-social-archived-version-other');
    await env.DB.prepare(`
      INSERT INTO archived_landlet_versions (version_id, builder_id, version_number, name, created_at)
      VALUES (?, ?, 1, 'owner-only', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    `).bind('export-social-archived-version-owner-only', owner.builderId).run();

    const result = await api('/auth/export-data', other.session());
    expect(result.body.social.archivedLandletVersions).toEqual([]);
  });

  it('keeps every social collection empty for an account with none of this activity', async () => {
    const quiet = await signupBuilder('export-social-quiet');
    const result = await api('/auth/export-data', quiet.session());
    expect(result.body.social).toMatchObject({
      friendships: [], directMessages: [], notifications: [], productReviews: [], sellerFeedback: [],
      signPosts: [], calendarEvents: [], savedLevelLayouts: [], landletVersions: [], archivedLandletVersions: [],
    });
  });
});

// #4142: the account's own assistant conversations and blocks it made.
describe('GET /auth/export-data -- communication section (#4142)', () => {
  async function userIdOf(builder) {
    return (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(builder.builderId).first()).user_id;
  }

  it('includes the account\'s assistant thread, left questions and own blocks, and nothing of anyone else', async () => {
    const shopper = await signupBuilder('export-comm-shopper');
    const assistant = await signupBuilder('export-comm-assistant');
    const other = await signupBuilder('export-comm-other');
    const shopperId = await userIdOf(shopper);
    const assistantId = await userIdOf(assistant);
    const otherId = await userIdOf(other);
    await env.DB.prepare(`
      INSERT INTO assistant_conversations (conversation_id, assistant_user_id, shopper_user_id, status, ended_by, ended_at)
      VALUES ('export-comm-conv', ?, ?, 'ended', 'shopper', '2026-01-01T00:10:00.000Z'),
             ('export-comm-conv-other', ?, ?, 'open', NULL, NULL)
    `).bind(assistantId, shopperId, assistantId, otherId).run();
    await env.DB.prepare(`
      INSERT INTO assistant_messages (message_id, conversation_id, sender, text, created_at) VALUES
        ('export-comm-m1', 'export-comm-conv', 'shopper', 'How do I place a wall?', '2026-01-01T00:01:00.000Z'),
        ('export-comm-m2', 'export-comm-conv', 'assistant', 'Open Build, then the catalog.', '2026-01-01T00:02:00.000Z'),
        ('export-comm-m3', 'export-comm-conv-other', 'shopper', 'someone else secret', '2026-01-01T00:03:00.000Z')
    `).run();
    await env.DB.prepare(`
      INSERT INTO assistant_questions (question_id, shopper_user_id, text, status, answer_text, answered_at)
      VALUES ('export-comm-q1', ?, 'Is anyone there?', 'answered', 'Yes, now.', '2026-01-02T00:00:00.000Z')
    `).bind(shopperId).run();
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?), (?, ?)')
      .bind(shopperId, otherId, otherId, shopperId).run();

    const result = await api('/auth/export-data', shopper.session());
    expect(result.response.status).toBe(200);
    const comm = result.body.communication;
    expect(comm.assistantConversations).toHaveLength(1);
    expect(comm.assistantConversations[0]).toMatchObject({ status: 'ended', endedBy: 'shopper' });
    expect(comm.assistantConversations[0].messages.map((m) => [m.sender, m.text])).toEqual([
      ['shopper', 'How do I place a wall?'],
      ['assistant', 'Open Build, then the catalog.'],
    ]);
    expect(comm.assistantQuestions).toHaveLength(1);
    expect(comm.assistantQuestions[0]).toMatchObject({ question: 'Is anyone there?', answer: 'Yes, now.', status: 'answered' });
    // Only the block this account made; the one against it stays out.
    expect(comm.blocksMade).toHaveLength(1);
    expect(JSON.stringify(result.body)).not.toContain('someone else secret');
  });

  it('lists the bug reports the account submitted, without the render-state dump or anyone else\'s', async () => {
    const reporter = await signupBuilder('export-comm-reporter');
    const stranger = await signupBuilder('export-comm-stranger');
    await env.DB.prepare(`
      INSERT INTO bug_reports (report_id, user_id, description, user_agent, platform, render_state_buffer_json, submitted_at)
      VALUES ('report-mine', ?, 'The wall flickers', 'TestAgent/1', 'Linux', '{"big":"dump"}', '2026-01-03T00:00:00.000Z'),
             ('report-theirs', ?, 'Not mine', 'Other/1', 'Mac', '{}', '2026-01-03T00:00:00.000Z')
    `).bind((await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(reporter.builderId).first()).user_id,
      (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(stranger.builderId).first()).user_id).run();
    const result = await api('/auth/export-data', reporter.session());
    expect(result.body.communication.bugReports).toEqual([expect.objectContaining({
      reportId: 'report-mine', description: 'The wall flickers', userAgent: 'TestAgent/1', platform: 'Linux',
    })]);
    expect(JSON.stringify(result.body)).not.toContain('"big":"dump"');
    expect(JSON.stringify(result.body)).not.toContain('Not mine');
  });

  it('is present, and empty, for an account that has never used any of it', async () => {
    const quiet = await signupBuilder('export-comm-quiet');
    const result = await api('/auth/export-data', quiet.session());
    expect(result.body.communication).toEqual({
      addresses: [], assistantConversations: [], assistantQuestions: [], basketLines: [], blocksMade: [], bugReports: [], contentEditHistory: [], orderThreads: [],
    });
  });
});

// #4142: a builder's held commissions and the auctions they ran or bid in.
describe('GET /auth/export-data -- commission holds and auctions (#4142)', () => {
  async function purchaseFor(label, buyerBuilderId) {
    const templateId = `export-hold-template-${crypto.randomUUID()}`;
    const created = await api('/catalog', {
      method: 'POST',
      body: JSON.stringify({ templateId, name: `Hold test ${templateId}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 } }),
    });
    expect(created.response.status).toBe(201);
    const host = (await api('/builders', { method: 'POST', body: JSON.stringify({ label: `Host ${label} ${crypto.randomUUID()}` }) })).body.builder;
    const purchaseId = `purchase-${crypto.randomUUID()}`;
    await env.DB.prepare(`
      INSERT INTO purchases
        (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, buyer_builder_id,
         unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, 500, 1, 500, 10, 5, 5)
    `).bind(purchaseId, `instance-${crypto.randomUUID()}`, templateId, host.builderId, `seller-${crypto.randomUUID()}`, label, buyerBuilderId).run();
    return purchaseId;
  }

  it('lists the builder\'s own holds, auctions run and bids placed, and nobody else\'s', async () => {
    const me = await signupBuilder('export-hold-me');
    const other = await signupBuilder('export-hold-other');
    const purchaseId = await purchaseFor('export-hold-buyer', other.builderId);
    await env.DB.prepare(`
      INSERT INTO landlets (landlet_id, name, owner_builder_id, status) VALUES
        ('export-hold-landlet-mine', 'Mine', ?, 'claimed'), ('export-hold-landlet-theirs', 'Theirs', ?, 'claimed')
    `).bind(me.builderId, other.builderId).run();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO commission_holds (hold_id, purchase_id, builder_id, amount_cents, release_at) VALUES
        ('hold-mine', ?, ?, 250, '2026-12-01T00:00:00.000Z'), ('hold-theirs', ?, ?, 999, '2026-12-01T00:00:00.000Z')`)
        .bind(purchaseId, me.builderId, purchaseId, other.builderId),
      env.DB.prepare(`INSERT INTO auctions (auction_id, landlet_id, seller_builder_id, starting_bid_cents, ends_at) VALUES
        ('auction-mine', 'export-hold-landlet-mine', ?, 0, '2026-12-02T00:00:00.000Z'),
        ('auction-theirs', 'export-hold-landlet-theirs', ?, 5, '2026-12-02T00:00:00.000Z')`)
        .bind(me.builderId, other.builderId),
      env.DB.prepare(`INSERT INTO auction_bids (bid_id, auction_id, bidder_builder_id, amount_cents) VALUES
        ('bid-mine', 'auction-theirs', ?, 700), ('bid-theirs', 'auction-mine', ?, 800)`)
        .bind(me.builderId, other.builderId),
    ]);
    const result = await api('/auth/export-data', me.session());
    expect(result.response.status).toBe(200);
    const { commissionHolds, auctionsRun, auctionBidsPlaced } = result.body.commerce;
    expect(commissionHolds.map((h) => [h.holdId, h.amountCents])).toEqual([['hold-mine', 250]]);
    expect(auctionsRun.map((a) => a.auctionId)).toEqual(['auction-mine']);
    expect(auctionBidsPlaced.map((b) => [b.bidId, b.amountCents])).toEqual([['bid-mine', 700]]);
  });
});

// #4142: a seller's own listings, and the orbs a builder collected.
describe('GET /auth/export-data -- listings and collected orbs (#4142)', () => {
  it('lists the seller\'s own listings (not what they own) and the orbs they collected', async () => {
    const seller = await signupSeller('export-listing-seller');
    const other = await signupSeller('export-listing-other');
    // Listings are written straight into the tables (the upload route has its own
    // tests); what matters here is which seller_id each row carries.
    const mineId = `export-listing-mine-${crypto.randomUUID()}`;
    const theirsId = `export-listing-theirs-${crypto.randomUUID()}`;
    for (const [templateId, name, sellerId] of [[mineId, 'My export listing', seller.sellerId], [theirsId, 'Their export listing', other.sellerId]]) {
      await env.DB.prepare(`INSERT INTO products (product_id, name, color, width_m, depth_m, height_m) VALUES (?, ?, '#abcdef', 1, 1, 1)`)
        .bind(templateId, name).run();
      await env.DB.prepare(`
        INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, product_id, stock_quantity, metadata_json)
        VALUES (?, ?, '#abcdef', 1, 1, 1, 750, ?, ?, 3, ?)
      `).bind(templateId, name, sellerId, templateId, JSON.stringify({ description: 'Hand made oak.', specs: [{ label: 'Weight', value: '4 kg' }] })).run();
    }
    const builderOf = async (s) => (await env.DB.prepare(
      'SELECT builder_id FROM builders WHERE user_id = (SELECT user_id FROM sellers WHERE seller_id = ?)',
    ).bind(s.sellerId).first())?.builder_id;
    const mineBuilder = await builderOf(seller);
    const theirBuilder = await builderOf(other);
    expect(mineBuilder).toBeTruthy();
    expect(theirBuilder).toBeTruthy();
    await env.DB.prepare(`
      INSERT INTO credit_orbs (orb_id, landlet_id, x_m, y_m, collected_at, collected_by_builder_id)
      VALUES ('export-orb-mine', 'greenbelt', 1, 1, '2026-01-04T00:00:00.000Z', ?), ('export-orb-theirs', 'greenbelt', 1, 1, '2026-01-04T00:00:00.000Z', ?)
    `).bind(mineBuilder, theirBuilder).run();
    const result = await api('/auth/export-data', seller.session());
    expect(result.response.status).toBe(200);
    expect(result.body.commerce.listings.map((l) => l.name)).toEqual(['My export listing']);
    expect(result.body.commerce.listings[0]).toMatchObject({ priceCents: 750, stockQuantity: 3 });
    // #5258: the seller's own description and detail rows are theirs to take with them.
    expect(result.body.commerce.listings[0]).toMatchObject({ description: 'Hand made oak.', specs: [{ label: 'Weight', value: '4 kg' }] });
    expect(JSON.stringify(result.body)).not.toContain('Their export listing');
    expect(result.body.commerce.creditOrbsCollected.map((o) => o.orbId)).toEqual(['export-orb-mine']);
  });
});

// #4142: earlier versions of the person's own content, and what a suspension took down.
describe('GET /auth/export-data -- edit history and suspended placements (#4142)', () => {
  it('lists the account\'s own edit history and its builder\'s suspension snapshots, not anyone else\'s', async () => {
    const me = await signupBuilder('export-edit-me');
    const other = await signupBuilder('export-edit-other');
    const userOf = async (b) => (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(b.builderId).first()).user_id;
    await env.DB.prepare(`
      INSERT INTO user_content_edit_history (history_id, source_table, source_id, action, snapshot_json, actor_user_id) VALUES
        ('hist-mine', 'sign_posts', 'post-1', 'edit', '{"text":"my earlier words"}', ?),
        ('hist-theirs', 'sign_posts', 'post-2', 'edit', '{"text":"their earlier words"}', ?)
    `).bind(await userOf(me), await userOf(other)).run();
    await env.DB.prepare(`
      INSERT INTO suspended_seller_instance_snapshots (snapshot_id, seller_id, builder_id, landlet_id, template_id, instance_json) VALUES
        ('snap-mine', 'seller-a', ?, 'landlet-a', 'template-a', '{"x":1}'),
        ('snap-theirs', 'seller-b', ?, 'landlet-b', 'template-b', '{"x":2}')
    `).bind(me.builderId, other.builderId).run();
    const result = await api('/auth/export-data', me.session());
    expect(result.response.status).toBe(200);
    expect(result.body.communication.contentEditHistory).toEqual([
      expect.objectContaining({ source: 'sign_posts', sourceId: 'post-1', action: 'edit', snapshot: { text: 'my earlier words' } }),
    ]);
    expect(result.body.commerce.suspendedPlacements).toEqual([
      expect.objectContaining({ landletId: 'landlet-a', templateId: 'template-a', instance: { x: 1 } }),
    ]);
    expect(JSON.stringify(result.body)).not.toContain('their earlier words');
  });
});
