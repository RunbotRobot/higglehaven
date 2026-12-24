// #2928 (part 1): the classifier that decides which outstanding Stripe
// requirements go to Stripe's own onboarding step. Pure unit tests, plus the
// status endpoint's use of it.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyStripeRequirements, eventuallyDueOnly, isRequirementCollectedByUs, stripeStepEventuallyDueOnly } from './lib/stripe-requirements.js';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('classifyStripeRequirements (#2928)', () => {
  it('sends identity-document and full-ID items to Stripe, never to our forms', () => {
    const result = classifyStripeRequirements([
      'individual.id_number',
      'individual.verification.document',
      'individual.verification.additional_document',
    ]);
    expect(result.needsStripeStep).toEqual([
      'individual.id_number',
      'individual.verification.document',
      'individual.verification.additional_document',
    ]);
    expect(result.ours).toEqual([]);
  });

  it('treats everything our own forms already send as ours', () => {
    const ours = [
      'individual.first_name', 'individual.last_name', 'individual.dob.day', 'individual.dob.month',
      'individual.dob.year', 'individual.address.line1', 'individual.address.postal_code',
      'individual.ssn_last_4', 'individual.phone', 'individual.email', 'business_type',
      'business_profile.mcc', 'business_profile.url', 'settings.payments.statement_descriptor',
      'external_account', 'tos_acceptance.date', 'tos_acceptance.ip', 'capabilities',
    ];
    const result = classifyStripeRequirements(ours);
    expect(result.ours).toEqual(ours);
    expect(result.needsStripeStep).toEqual([]);
  });

  it('splits a mixed list and keeps input order', () => {
    const result = classifyStripeRequirements(['individual.phone', 'individual.id_number', 'person_abc.id_number', 'external_account']);
    expect(result.ours).toEqual(['individual.phone', 'external_account']);
    expect(result.needsStripeStep).toEqual(['individual.id_number', 'person_abc.id_number']);
  });

  it('counts what the business step of our form sends as ours, and leaves people, owners and documents to Stripe (#5228)', () => {
    const ours = ['company.name', 'company.tax_id', 'company.structure', 'company.phone', 'company.address.line1', 'company.address.postal_code'];
    const stripes = [
      'company.owners_provided', 'company.verification.document', 'company.tax_id_registrar', 'company.name_kana',
      'person_abc.first_name', 'person_abc.dob.day', 'person_abc.id_number', 'person_abc.verification.document',
      'representative.first_name', 'relationship.owner', 'owners.first_name',
    ];
    const result = classifyStripeRequirements([...ours, ...stripes]);
    expect(result.ours).toEqual(ours);
    expect(result.needsStripeStep).toEqual(stripes);
  });

  it('does not match a prefix as a substring, and ignores non-string input', () => {
    expect(isRequirementCollectedByUs('individual.phone_number_extra')).toBe(false);
    expect(isRequirementCollectedByUs('individual.dob')).toBe(false);
    expect(classifyStripeRequirements(null)).toEqual({ ours: [], needsStripeStep: [] });
    expect(classifyStripeRequirements([null, 7, '', 'individual.id_number'])).toEqual({
      ours: [], needsStripeStep: ['individual.id_number'],
    });
  });
});

describe('eventually_due early heads-up helpers (#2928)', () => {
  it('keeps only later-only items, and reads NULL/garbage columns as empty', () => {
    expect(eventuallyDueOnly('["individual.phone"]', '["individual.phone","individual.id_number","company.tax_id"]'))
      .toEqual(['individual.id_number', 'company.tax_id']);
    expect(eventuallyDueOnly(null, null)).toEqual([]);
    expect(eventuallyDueOnly('[]', 'not json')).toEqual([]);
    expect(eventuallyDueOnly([], [null, 3, '', 'individual.id_number'])).toEqual(['individual.id_number']);
  });

  it('classifies the later-only items the same way, so only Stripe-collected ones remain', () => {
    expect(stripeStepEventuallyDueOnly('[]', '["individual.phone","individual.verification.document"]'))
      .toEqual(['individual.verification.document']);
  });
});

describe('GET /sellers/me/stripe-account stripeStepRequirements (#2928)', () => {
  it('is empty with no Stripe account, and lists only what Stripe must collect', async () => {
    const seller = await signupSeller('stripe-step-requirements');
    const empty = await api('/sellers/me/stripe-account', seller.session());
    expect(empty.body.stripeStepRequirements).toEqual([]);

    await env.DB.prepare(
      "UPDATE sellers SET stripe_account_id = 'acct_step_req', stripe_onboarding_status = 'requirements_due', stripe_requirements_due = ? WHERE seller_id = ?",
    ).bind(JSON.stringify(['individual.phone', 'individual.id_number']), seller.sellerId).run();
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.requirementsCurrentlyDue).toEqual(['individual.phone', 'individual.id_number']);
    expect(status.body.stripeStepRequirements).toEqual(['individual.id_number']);
  });
});

describe('GET /sellers/me/stripe-account early heads-up (#2928)', () => {
  it('reports eventually_due items without changing status or the due-now list', async () => {
    const seller = await signupSeller('stripe-eventually-due');
    await env.DB.prepare(
      "UPDATE sellers SET stripe_account_id = 'acct_later', stripe_onboarding_status = 'complete', stripe_requirements_due = '[]', stripe_requirements_eventually_due = ? WHERE seller_id = ?",
    ).bind(JSON.stringify(['individual.phone', 'individual.id_number']), seller.sellerId).run();
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.status).toBe('complete');
    expect(status.body.requirementsCurrentlyDue).toEqual([]);
    expect(status.body.stripeStepRequirements).toEqual([]);
    expect(status.body.requirementsEventuallyDue).toEqual(['individual.phone', 'individual.id_number']);
    expect(status.body.stripeStepEventuallyDue).toEqual(['individual.id_number']);
  });
});

// #2928 (part 2): hand-off to Stripe's own onboarding step, and resuming
// after it. Stripe is mocked at fetch (same idiom as stripe-connect.test.js).
describe('Stripe onboarding hand-off and resume (#2928)', () => {
  async function withStripe(handler, run) {
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.startsWith('https://api.stripe.com/')) return originalFetch(input, init);
      const call = { url, method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(init.body) : null };
      calls.push(call);
      const result = handler(call);
      return new Response(JSON.stringify(result.body), { status: result.status || 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      return await run(calls);
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
  }

  const accountWith = (currentlyDue, eventuallyDue) => ({
    id: 'acct_handoff', charges_enabled: false, payouts_enabled: false,
    requirements: { currently_due: currentlyDue, ...(eventuallyDue ? { eventually_due: eventuallyDue } : {}) },
  });

  it('hands off for an eventually_due-only item, collecting eventually_due, and stores it', async () => {
    const seller = await signupSeller('stripe-handoff-later');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff', stripe_onboarding_status = 'complete' WHERE seller_id = ?")
      .bind(seller.sellerId).run();
    await withStripe((call) => (
      call.url.endsWith('/v1/accounts/acct_handoff')
        ? { body: accountWith([], ['individual.id_number']) }
        : { body: { url: 'https://connect.stripe.com/setup/e/later' } }
    ), async (calls) => {
      const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
      expect(res.response.status).toBe(200);
      const link = calls.find((c) => c.url.endsWith('/v2/core/account_links'));
      expect(link.body.use_case.account_onboarding.collection_options).toEqual({ fields: 'eventually_due' });
    });
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.stripeStepEventuallyDue).toEqual(['individual.id_number']);
    expect(status.body.stripeStepRequirements).toEqual([]);
  });

  it('still refuses to hand off when eventually_due holds only items our forms collect', async () => {
    const seller = await signupSeller('stripe-handoff-later-ours');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff' WHERE seller_id = ?").bind(seller.sellerId).run();
    const res = await withStripe((call) => (
      call.url.includes('/v1/accounts/') ? { body: accountWith([], ['individual.phone']) } : { status: 500, body: {} }
    ), () => api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' })));
    expect(res.response.status).toBe(409);
  });

  it('creates a hosted v2 account link only when Stripe needs a step, never sending configurations', async () => {
    const seller = await signupSeller('stripe-handoff-seller');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff', stripe_onboarding_status = 'requirements_due', stripe_requirements_due = '[]' WHERE seller_id = ?")
      .bind(seller.sellerId).run();

    await withStripe((call) => {
      if (call.url.endsWith('/v1/accounts/acct_handoff')) return { body: accountWith(['individual.id_number']) };
      if (call.url.endsWith('/v2/core/account_links')) return { body: { url: 'https://connect.stripe.com/setup/e/abc', expires_at: '2026-11-05T17:00:00Z' } };
      return { status: 404, body: {} };
    }, async (calls) => {
      const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
      expect(res.response.status).toBe(200);
      expect(res.body.url).toBe('https://connect.stripe.com/setup/e/abc');
      const link = calls.find((c) => c.url.endsWith('/v2/core/account_links'));
      expect(link.body.account).toBe('acct_handoff');
      expect(link.body.use_case.type).toBe('account_onboarding');
      const onboarding = link.body.use_case.account_onboarding;
      expect(onboarding).not.toHaveProperty('configurations');
      expect(onboarding.return_url).toContain('stripe=return');
      expect(onboarding.refresh_url).toContain('stripe=refresh');
      expect(onboarding.collection_options).toEqual({ fields: 'currently_due' });
    });
    // The refreshed requirements were stored, so the status now shows the step.
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.stripeStepRequirements).toEqual(['individual.id_number']);
  });

  it('refuses to hand off when Stripe needs nothing we cannot collect, or there is no account yet', async () => {
    const seller = await signupSeller('stripe-handoff-none');
    const noAccount = await withStripe(() => ({ body: {} }), () =>
      api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' })));
    expect(noAccount.response.status).toBe(409);

    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff' WHERE seller_id = ?").bind(seller.sellerId).run();
    const nothing = await withStripe((call) => (
      call.url.includes('/v1/accounts/') ? { body: accountWith(['individual.phone']) } : { status: 500, body: {} }
    ), async (calls) => {
      const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
      expect(calls.some((c) => c.url.endsWith('/v2/core/account_links'))).toBe(false);
      return res;
    });
    expect(nothing.response.status).toBe(409);
  });

  it('opens Stripe\'s page for a flagged account whose only due requirement is one our form sends (#5228)', async () => {
    // A tax number that did not match can be settled on Stripe's page with the IRS letter, so the way there stays open.
    const seller = await signupSeller('stripe-handoff-flagged-ours');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff' WHERE seller_id = ?").bind(seller.sellerId).run();
    const flagged = {
      id: 'acct_handoff', charges_enabled: false, payouts_enabled: false,
      requirements: {
        currently_due: ['company.tax_id'], disabled_reason: 'requirements.past_due',
        errors: [{ code: 'verification_failed_tax_id_match', requirement: 'company.tax_id', reason: 'not shown' }],
      },
    };
    await withStripe((call) => (
      call.url.endsWith('/v1/accounts/acct_handoff') ? { body: flagged } : { body: { url: 'https://connect.stripe.com/setup/e/flagged' } }
    ), async (calls) => {
      const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      const link = calls.find((c) => c.url.endsWith('/v2/core/account_links'));
      expect(link.body.use_case.account_onboarding.collection_options).toEqual({ fields: 'currently_due' });
    });
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.status).toBe('action_needed');
    expect(status.body.requirementsCurrentlyDue).toEqual(['company.tax_id']);
    expect(status.body.stripeStepRequirements).toEqual([]); // the short form on our side can settle it too
  });

  it('opens Stripe\'s page for a failed check that is due while the account only reads as needing more (#5228)', async () => {
    // What Stripe's test mode answered for a fresh EIN mismatch: the check listed as failed, the EIN due, no disabled reason yet.
    const seller = await signupSeller('stripe-handoff-problem-due');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff' WHERE seller_id = ?").bind(seller.sellerId).run();
    const mismatch = {
      id: 'acct_handoff', charges_enabled: false, payouts_enabled: false,
      requirements: { currently_due: ['company.tax_id'], errors: [{ code: 'verification_failed_tax_id_match', requirement: 'company.tax_id', reason: 'not shown' }] },
    };
    await withStripe((call) => (
      call.url.endsWith('/v1/accounts/acct_handoff') ? { body: mismatch } : { body: { url: 'https://connect.stripe.com/setup/e/mismatch' } }
    ), async (calls) => {
      const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
      expect(res.response.status, JSON.stringify(res.body)).toBe(200);
      expect(calls.find((c) => c.url.endsWith('/v2/core/account_links')).body.use_case.account_onboarding.collection_options).toEqual({ fields: 'currently_due' });
    });
    expect((await api('/sellers/me/stripe-account', seller.session())).body.status).toBe('requirements_due');
  });

  it('requires a session, and 503s when Stripe is not configured', async () => {
    expect((await api('/sellers/me/stripe-onboarding-link', { method: 'POST' })).response.status).toBe(401);
    const seller = await signupSeller('stripe-handoff-unconfigured');
    const res = await api('/sellers/me/stripe-onboarding-link', seller.session({ method: 'POST' }));
    expect(res.response.status).toBe(503);
  });

  it('serves the same hand-off for a builder', async () => {
    const { signupBuilder } = await import('./test-helpers.js');
    const builder = await signupBuilder('stripe-handoff-builder');
    await env.DB.prepare("UPDATE builders SET stripe_account_id = 'acct_handoff' WHERE builder_id = ?").bind(builder.builderId).run();
    await withStripe((call) => (
      call.url.includes('/v1/accounts/') ? { body: accountWith(['individual.verification.document']) } : { body: { url: 'https://connect.stripe.com/setup/e/b' } }
    ), async (calls) => {
      const res = await api('/builders/me/stripe-onboarding-link', builder.session({ method: 'POST' }));
      expect(res.response.status).toBe(200);
      expect(res.body.url).toBe('https://connect.stripe.com/setup/e/b');
      expect(calls.find((c) => c.url.endsWith('/v2/core/account_links')).body.use_case.account_onboarding.return_url).toContain('role=builder');
    });
  });

  it('re-reads Stripe on GET ?refresh=1 (resume), and falls back to the stored status if Stripe is down', async () => {
    const seller = await signupSeller('stripe-resume');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_handoff', stripe_onboarding_status = 'requirements_due', stripe_requirements_due = ? WHERE seller_id = ?")
      .bind(JSON.stringify(['individual.id_number']), seller.sellerId).run();

    // Without refresh=1 Stripe is never called.
    await withStripe(() => ({ status: 500, body: {} }), async (calls) => {
      const plain = await api('/sellers/me/stripe-account', seller.session());
      expect(plain.body.stripeStepRequirements).toEqual(['individual.id_number']);
      expect(calls).toHaveLength(0);
    });

    // Back from Stripe's step: requirements cleared, account complete.
    await withStripe(() => ({ body: { id: 'acct_handoff', charges_enabled: true, payouts_enabled: true, requirements: { currently_due: [] } } }), async () => {
      const resumed = await api('/sellers/me/stripe-account?refresh=1', seller.session());
      expect(resumed.body.status).toBe('complete');
      expect(resumed.body.stripeStepRequirements).toEqual([]);
    });

    // Stripe unreachable: the stored (now complete) status still renders.
    await withStripe(() => ({ status: 500, body: {} }), async () => {
      const down = await api('/sellers/me/stripe-account?refresh=1', seller.session());
      expect(down.response.status).toBe(200);
      expect(down.body.status).toBe('complete');
    });
  });
});

// #5228: Stripe's failed checks become plain lines; an unknown code gets a general line, never Stripe's own reason text.
import { plainRequirementProblems } from './lib/stripe-requirements.js';
describe('plainRequirementProblems', () => {
  it('maps the known codes to one plain line each', () => {
    const lines = plainRequirementProblems([
      { code: 'verification_failed_tax_id_match', requirement: 'company.tax_id', reason: 'secret 12-3456789' },
      { code: 'verification_failed_keyed_identity', requirement: 'person_x.verification.document' },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('EIN');
    expect(lines[0]).toContain('few weeks');
    expect(lines[0]).toContain('IRS letter');
    expect(lines[1]).toContain('full SSN or a photo ID');
    expect(lines.join(' ')).not.toContain('12-3456789');
  });
  it('never reads as the person having got something wrong (owner, 2026-12-10)', () => {
    const codes = ['verification_failed_tax_id_match', 'verification_failed_keyed_identity', 'verification_failed_keyed_match', 'verification_document_name_mismatch',
      'verification_document_expired', 'verification_document_failed_greyscale', 'verification_failed_address_match', 'verification_failed_id_number_match',
      'verification_failed_residential_address', 'verification_requires_additional_memberships', 'invalid_address_po_box_not_allowed',
      'invalid_dob_age_under_minimum', 'invalid_tos_acceptance', 'something_new'];
    for (const code of codes) {
      const [line] = plainRequirementProblems([{ code }]);
      expect(line, code).not.toMatch(/\b(?:wrong|incorrect|invalid|mistake|failed|did not match|not valid|your fault)\b/i);
      expect(line, code).toMatch(/\.$/);
    }
  });
  it('gives an unknown code the general line, once, and ignores junk', () => {
    expect(plainRequirementProblems([{ code: 'brand_new' }, { code: 'other_new' }, null, {}, 'x'])).toEqual(['Stripe still needs to confirm part of your details.']);
    expect(plainRequirementProblems(undefined)).toEqual([]);
  });
});

// #5228: both payout surfaces print the plain lines when the read carried them (the leaves need a page to run, so the source is read).
import payoutsLeafSource from '../src/sell/payoutsLeaf.js?raw';
import sceneSource from '../src/build/scene.js?raw';
describe('the payout surfaces show requirementProblems', () => {
  it('seller leaf and builder redeem both print them for a flagged account', () => {
    expect(payoutsLeafSource).toContain("account.requirementProblems.join(' ')");
    expect(sceneSource).toContain("redeemStatus.requirementProblems.join(' ')");
  });
});
