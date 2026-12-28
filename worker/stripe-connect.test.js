import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { claimOrResumeBuilderRedemption } from './lib/seller-payouts-tax.js';
import { api, signupAdmin, signupBuilder, signupSeller, createGreenbeltLandletAs } from './test-helpers.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('stripe-connect-admin');
  adminSession = admin.session;
});

// Every KYC field a valid POST needs — individually overridden per test to
// exercise one missing/invalid field at a time.
function validPayload(overrides = {}) {
  return {
    individual: {
      firstName: 'Ada',
      lastName: 'Seller',
      dobDay: 12,
      dobMonth: 6,
      dobYear: 1990,
      ssnLast4: '1234',
      phone: '206-555-0100',
      addressLine1: '123 Main St',
      addressCity: 'Seattle',
      addressState: 'WA',
      addressPostalCode: '98101',
      addressCountry: 'US',
      ...overrides.individual,
    },
    externalAccount: {
      routingNumber: '110000000',
      accountNumber: '000123456789',
      currency: 'usd',
      ...overrides.externalAccount,
    },
  };
}

describe('Seller Stripe Connect account', () => {
  it('requires a session for both GET and POST', async () => {
    const got = await api('/sellers/me/stripe-account');
    expect(got.response.status).toBe(401);

    const posted = await api('/sellers/me/stripe-account', { method: 'POST', body: JSON.stringify(validPayload()) });
    expect(posted.response.status).toBe(401);
  });

  it('reports not_started with no Stripe account yet', async () => {
    const seller = await signupSeller('stripe-status');
    const { response, body } = await api('/sellers/me/stripe-account', seller.session());
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      configured: false,
      connected: false,
      status: 'not_started',
      requirementsCurrentlyDue: [],
    });
  });

  // The test environment never configures STRIPE_SECRET_KEY (same
  // dev-mode-friendly pattern as RESEND_API_KEY elsewhere in this file) —
  // this proves a fully valid submission still gets real 400 validation
  // before ever reaching that check, and only fails at the "not
  // configured" step once the payload itself is sound.
  it('validates required KYC fields before ever touching Stripe', async () => {
    const seller = await signupSeller('stripe-validate');

    const missingField = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { firstName: undefined } })),
    }));
    expect(missingField.response.status).toBe(400);

    const badSsn = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { ssnLast4: '12' } })),
    }));
    expect(badSsn.response.status).toBe(400);

    // #2927
    const badPhone = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { phone: 'nope' } })),
    }));
    expect(badPhone.response.status).toBe(400);

    // #5164: payouts are for the United States only today; any other country is refused with one plain sentence.
    const otherCountry = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { addressCountry: 'DE' } })),
    }));
    expect(otherCountry.response.status).toBe(400);
    expect(otherCountry.body.error).toBe('Payouts are available to sellers in the United States for now.');

    // #5494: what a seller says they will sell is one short sentence; a longer one is refused with the limit, before Stripe.
    const longPitch = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify({ ...validPayload(), productDescription: 'x'.repeat(301) }),
    }));
    expect(longPitch.response.status).toBe(400);
    expect(longPitch.body.error).toBe('Describe what you will sell in 300 characters or fewer.');

    // #2927: optional (omitted entirely in validPayload's defaults), but
    // rejected if supplied malformed.
    const badIdNumber = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { idNumber: '123' } })),
    }));
    expect(badIdNumber.response.status).toBe(400);

    const badDob = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { dobMonth: 13 } })),
    }));
    expect(badDob.response.status).toBe(400);

    // #1940: dobDay (1-31) and dobMonth (1-12) used to validate
    // independently, so Feb 30 (and Apr 31, etc.) passed straight through.
    const febThirtieth = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { dobMonth: 2, dobDay: 30 } })),
    }));
    expect(febThirtieth.response.status).toBe(400);

    // Feb 29 on a real leap year is a valid date and must still pass.
    const leapDayValid = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { dobMonth: 2, dobDay: 29, dobYear: 1992 } })),
    }));
    expect(leapDayValid.response.status).not.toBe(400);
  });

  it('returns 503 once the payload is valid but Stripe is not configured', async () => {
    const seller = await signupSeller('stripe-unconfigured');
    const { response, body } = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload()),
    }));
    expect(response.status).toBe(503);
    expect(body.error).toMatch(/not configured/i);

    // No account should have been recorded for an attempt that never
    // reached Stripe.
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.connected).toBe(false);
  });

  it("never persists KYC fields onto the seller's own row", async () => {
    const seller = await signupSeller('stripe-no-pii');
    await api('/sellers/me/stripe-account', seller.session({
      method: 'POST',
      body: JSON.stringify(validPayload()),
    }));
    const { body } = await api('/sellers/me', seller.session());
    // The generated id and the timestamps are random digits and can contain "1234" by chance (a seller id did, on 2026-12-12, and failed an
    // unrelated PR's run), so only the row's own fields are searched for the typed values.
    const { sellerId, createdAt, updatedAt, ...ownFields } = body.seller;
    const serialized = JSON.stringify(ownFields);
    expect(serialized).not.toContain('1234'); // ssnLast4
    expect(serialized).not.toContain('110000000'); // routing number
  });

  // #948: this endpoint makes a real outbound Stripe API call on every
  // valid submission, unlike every other authenticated mutation in this
  // file, which is always rate-limited. checkRateLimit is placed ahead of
  // the stripeConfigured check (same as #839's own precedent), which is
  // what makes the limiter itself exercisable here — every one of these 20
  // calls still 503s (Stripe never configured in this suite), the point is
  // that the limiter, not Stripe config, is what eventually returns 429.
  it('rate-limits repeated Stripe-account submissions from the same seller', async () => {
    const seller = await signupSeller('stripe-rate-limit-seller');
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
      expect(attempt.response.status).toBe(503);
    }
    const limited = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST', body: JSON.stringify(validPayload()),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #1780: createdNewAccount's own race-recovery branch assumed
  // changes === 0 always means "another concurrent create already won" —
  // but a concurrent self-delete landing in the same window (while this
  // request awaits the outbound Stripe create call) produces
  // changes === 0 too, with no row left to re-SELECT.
  // stripeAccountStatusJson(env, undefined) used to throw, surfacing as an
  // opaque 500 instead of a clean 404. Mocks Stripe's own API outright
  // (same idiom worker/video-generation.test.js's own globalThis.fetch
  // override uses for Tripo) since this suite never otherwise configures
  // STRIPE_SECRET_KEY — scoped to this one test via try/finally so it
  // can't leak into every other test in this file that relies on Stripe
  // staying unconfigured. Same db.prepare monkey-patch idiom as the
  // stripe-account-reset race tests above, injecting the concurrent
  // self-delete right as the real request's own UPDATE is about to run.
  it('returns a clean 404, not a 500, when the seller self-deletes while their first Stripe account creation is in flight', async () => {
    const seller = await signupSeller('stripe-create-delete-race-seller');
    const originalFetch = globalThis.fetch;
    const originalPrepare = env.DB.prepare.bind(env.DB);
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let armed = true;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('UPDATE sellers') && sql.includes('stripe_account_id IS NULL')) {
        armed = false;
        originalPrepare('DELETE FROM sellers WHERE seller_id = ?').bind(seller.sellerId).run();
      }
      return originalPrepare(sql);
    };
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      // #2920: account creation itself now goes through the v2 endpoint
      // first; the v1 mock below is for the follow-up bank-account attach.
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_create_delete_race', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_create_delete_race' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_create_delete_race', requirements: { currently_due: [] } }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_create_delete_race' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let result;
    try {
      result = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
    } finally {
      env.DB.prepare = originalPrepare;
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(result.response.status).toBe(404);
    expect(result.body.error).toMatch(/Seller not found/);
  });
});

// #2920 (sub-issue of #2919): the Accounts v1 -> v2 migration itself --
// asserts on the actual request shapes sent to Stripe, not just the HTTP
// response, since that's the whole point of this sub-issue. Separate from
// the "Seller Stripe Connect account" suite above (which stays focused on
// request validation, rate limiting, and the race guards) to keep this
// migration-specific coverage easy to find on its own.
// #5185: a business can be the seller. The representative is a person on the account; the tax number
// and the representative's details go to Stripe in the request and nowhere else.
describe('Company seller (#5185)', () => {
  function companyPayload(overrides = {}) {
    return {
      ...validPayload(),
      entityType: 'company',
      company: {
        legalName: 'Runbot LLC', taxId: '12-3456789', structure: 'single_member_llc', phone: '206-555-0101',
        addressLine1: '1 Company Way', addressCity: 'SeaTac', addressState: 'WA', addressPostalCode: '98188', addressCountry: 'US',
        ...overrides.company,
      },
      individual: { ...validPayload().individual, title: 'Owner', ...overrides.individual },
    };
  }

  async function postCompany(name, payload, { existingPersons = [] } = {}) {
    const seller = await signupSeller(name);
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.startsWith('https://api.stripe.com/')) return originalFetch(input, init);
      calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
      if (url === 'https://api.stripe.com/v2/core/accounts') return new Response(JSON.stringify({ id: 'acct_company_test' }), { status: 200 });
      if (url.includes('/persons?')) return new Response(JSON.stringify({ data: existingPersons }), { status: 200 });
      if (url.includes('/persons')) return new Response(JSON.stringify({ id: 'person_rep' }), { status: 200 });
      return new Response(JSON.stringify({ id: 'acct_company_test', requirements: { currently_due: [] }, charges_enabled: false, payouts_enabled: false }), { status: 200 });
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(payload) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    return { posted, calls };
  }

  it('creates a company account and lists the representative as its owner', async () => {
    const { posted, calls } = await postCompany('company-create', companyPayload());
    expect(posted.response.status).toBe(200);
    const v2 = JSON.parse(calls.find((c) => c.url === 'https://api.stripe.com/v2/core/accounts').body);
    expect(v2.identity.entity_type).toBe('company');
    expect(v2.identity.business_details.registered_name).toBe('Runbot LLC');
    expect(v2.identity.individual).toBeUndefined();
    expect(v2.defaults.responsibilities).toEqual({ fees_collector: 'application', losses_collector: 'application' });
    expect(v2.dashboard).toBe('none');

    const update = new URLSearchParams(calls.find((c) => c.url === 'https://api.stripe.com/v1/accounts/acct_company_test').body);
    expect(update.get('company[name]')).toBe('Runbot LLC');
    expect(update.get('company[tax_id]')).toBe('123456789');
    expect(update.get('company[structure]')).toBe('single_member_llc');
    expect(update.get('company[address][city]')).toBe('SeaTac');
    expect(update.get('company[owners_provided]')).toBe('true');
    expect(update.get('external_account[routing_number]')).toBe('110000000');
    expect(update.get('individual[phone]')).toBeNull();

    const person = new URLSearchParams(calls.find((c) => c.url === 'https://api.stripe.com/v1/accounts/acct_company_test/persons' && c.method === 'POST').body);
    expect(person.get('first_name')).toBe('Ada');
    expect(person.get('ssn_last_4')).toBe('1234');
    expect(person.get('dob[year]')).toBe('1990');
    expect(person.get('relationship[representative]')).toBe('true');
    expect(person.get('relationship[owner]')).toBe('true');
    expect(person.get('relationship[percent_ownership]')).toBe('100');
    expect(person.get('relationship[title]')).toBe('Owner');
  });

  it('updates the same representative on a re-submit instead of adding another', async () => {
    const { calls } = await postCompany('company-resubmit', companyPayload(), { existingPersons: [{ id: 'person_old' }] });
    expect(calls.some((c) => c.url === 'https://api.stripe.com/v1/accounts/acct_company_test/persons/person_old' && c.method === 'POST')).toBe(true);
    expect(calls.some((c) => c.url === 'https://api.stripe.com/v1/accounts/acct_company_test/persons' && c.method === 'POST')).toBe(false);
  });

  it('leaves other owners to Stripe for a structure with more than one owner', async () => {
    const payload = companyPayload({ company: { structure: 'multi_member_llc' }, individual: { isOwner: true, percentOwnership: 40 } });
    const { calls } = await postCompany('company-multi', payload);
    const update = new URLSearchParams(calls.find((c) => c.url === 'https://api.stripe.com/v1/accounts/acct_company_test').body);
    expect(update.get('company[owners_provided]')).toBe('false');
    const person = new URLSearchParams(calls.find((c) => c.url.endsWith('/persons') && c.method === 'POST').body);
    expect(person.get('relationship[percent_ownership]')).toBe('40');
  });

  it.each([
    ['a tax number that is not 9 digits', { company: { taxId: '12-345' } }, 'company.taxId'],
    ['an unknown structure', { company: { structure: 'dao' } }, 'company.structure'],
    ['a missing legal name', { company: { legalName: undefined } }, 'company.legalName'],
    ['a missing representative title', { individual: { title: undefined } }, 'individual.title'],
  ])('refuses %s and names the field', async (_label, overrides, field) => {
    const { posted, calls } = await postCompany(`company-bad-${field}`, companyPayload(overrides));
    expect(posted.response.status).toBe(400);
    expect(JSON.stringify(posted.body)).toContain(field);
    expect(calls).toHaveLength(0);
  });

  it('never writes the tax number or the representative details to the database', async () => {
    const { posted } = await postCompany('company-nostore', companyPayload());
    expect(posted.response.status).toBe(200);
    const tables = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    for (const { name } of tables.results.filter((t) => !t.name.startsWith('_cf_') && !t.name.startsWith('sqlite'))) {
      const rows = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
      const dump = JSON.stringify(rows.results);
      expect(dump).not.toContain('123456789');
      expect(dump).not.toContain('Runbot LLC');
    }
  });

  it('is refused on the builder route, which stays person-only', async () => {
    const builder = await signupBuilder('company-builder-refused');
    const posted = await api('/builders/me/stripe-account', builder.session({ method: 'POST', body: JSON.stringify(companyPayload()) }));
    expect(posted.response.status).toBe(400);
  });
});

describe('Accounts v2 migration (#2920)', () => {
  // #5173: a refusal about the platform is never shown to the seller; one about their details still is.
  it.each([
    ['Your account must be activated in order to create accounts. You can activate your accounts at https://dashboard.stripe.com/account/onboarding.', 503, 'payout_setup_unavailable'],
    ['Invalid routing number', 400, null],
  ])('maps Stripe refusal %j', async (stripeMessage, expectedStatus, expectedCode) => {
    const seller = await signupSeller(`stripe-5173-${expectedStatus}`);
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: { message: stripeMessage } }), { status: 400 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(validPayload()) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(expectedStatus);
    expect(posted.body.code ?? null).toBe(expectedCode);
    if (expectedCode) expect(JSON.stringify(posted.body)).not.toMatch(/stripe\.com|activated/i);
  });

  it('creates the account via POST /v2/core/accounts with the v2 identity/configuration shape, then attaches the bank account via the still-interoperable v1 endpoint', async () => {
    const seller = await signupSeller('stripe-v2-create-shape');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const v2Requests = [];
    const v1Requests = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        v2Requests.push(init);
        return new Response(JSON.stringify({ id: 'acct_v2_shape_test', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_shape_test' && init?.method === 'POST') {
        v1Requests.push(init);
        return new Response(JSON.stringify({ id: 'acct_v2_shape_test', requirements: { currently_due: [] }, charges_enabled: false, payouts_enabled: false }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify({ ...validPayload(), productDescription: '  Handmade   ceramic mugs ' }),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(200);

    expect(v2Requests).toHaveLength(1);
    expect(v2Requests[0].headers['content-type']).toBe('application/json');
    expect(v2Requests[0].headers['stripe-version']).toBeTruthy();
    // #2958: scoped to the submitted content, not just the seller id --
    // see stripeAccountCreateIdempotencyKey's own comment.
    expect(v2Requests[0].headers['idempotency-key']).toMatch(new RegExp(`^seller-account-create:${seller.sellerId}:[0-9a-f]{64}$`));
    const v2Body = JSON.parse(v2Requests[0].body);
    expect(v2Body.identity.country).toBe('US');
    expect(v2Body.identity.entity_type).toBe('individual');
    expect(v2Body.identity.individual.given_name).toBe('Ada');
    expect(v2Body.identity.individual.surname).toBe('Seller');
    expect(v2Body.identity.individual.id_numbers).toEqual([{ type: 'us_ssn_last_4', value: '1234' }]);
    expect(v2Body.identity.individual.date_of_birth).toEqual({ day: 12, month: 6, year: 1990 });
    expect(v2Body.identity.attestations.terms_of_service.account.ip).toBeTruthy();
    expect(v2Body.identity.attestations.terms_of_service.account.date).toBeTruthy();
    expect(v2Body.configuration.merchant.capabilities.card_payments.requested).toBe(true);
    expect(v2Body.configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested).toBe(true);
    // #2920: the v2 equivalent of v1's `type: 'custom'` -- the platform
    // (not Stripe) collects requirements and is liable for losses, with
    // no Stripe-hosted dashboard access.
    expect(v2Body.defaults.responsibilities).toEqual({ fees_collector: 'application', losses_collector: 'application' });
    expect(v2Body.dashboard).toBe('none');
    // Never sent to Stripe at all -- would have been a real 400 from
    // Stripe's own v1 API (type:'custom' is a v1-only concept).
    expect(v2Body.type).toBeUndefined();

    expect(v1Requests).toHaveLength(1);
    expect(v1Requests[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
    const v1Params = new URLSearchParams(v1Requests[0].body);
    expect(v1Params.get('external_account[object]')).toBe('bank_account');
    expect(v1Params.get('external_account[routing_number]')).toBe('110000000');
    expect(v1Params.get('external_account[account_number]')).toBe('000123456789');
    // The bank-account-attach call must never re-send KYC fields Stripe
    // already has from the v2 create call -- it's purely for the bank
    // account (plus #2927's own additions just below, which v2's own
    // identity/configuration shape has no equivalent slot for).
    expect(v1Params.get('individual[ssn_last_4]')).toBeNull();
    // #2927: Stripe's requirements started asking for these once account
    // creation moved to v2 -- sent via this same v1 call since it's
    // already proven interoperable with a v2-created account id.
    expect(v1Params.get('individual[phone]')).toBe('206-555-0100');
    expect(v1Params.get('business_profile[mcc]')).toBeTruthy();
    expect(v1Params.get('business_profile[url]')).toBeTruthy();
    // #5494: the seller's own sentence, tidied, goes to Stripe's business review.
    expect(v1Params.get('business_profile[product_description]')).toBe('Handmade ceramic mugs');
    expect(v1Params.get('settings[payments][statement_descriptor]')).toBeTruthy();
    // #2927: validPayload() never supplies individual.idNumber (the real
    // onboarding forms never collect one either) -- confirms it's
    // genuinely optional, not silently defaulted to something.
    expect(v1Params.get('individual[id_number]')).toBeNull();

    const row = await env.DB.prepare('SELECT stripe_account_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(row.stripe_account_id).toBe('acct_v2_shape_test');
  });

  // #2927: a caller that does supply idNumber (today, only this suite's
  // own real-Stripe e2e test) gets it forwarded -- this is deliberately
  // NOT exercised through either real onboarding form.
  it('forwards individual.idNumber via the v1 update call when a caller supplies it', async () => {
    const seller = await signupSeller('stripe-v2-id-number');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let v1Request;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_v2_id_number_test', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_id_number_test' && init?.method === 'POST') {
        v1Request = init;
        return new Response(JSON.stringify({ id: 'acct_v2_id_number_test', requirements: { currently_due: [] }, charges_enabled: true, payouts_enabled: true }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload({ individual: { idNumber: '000000000' } })),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(200);
    const v1Params = new URLSearchParams(v1Request.body);
    expect(v1Params.get('individual[id_number]')).toBe('000000000');
  });

  it('updates an existing account by stripping the create-only country/entity_type/defaults/dashboard fields from the v2 payload', async () => {
    const seller = await signupSeller('stripe-v2-update-shape');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_v2_update_test' WHERE seller_id = ?").bind(seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let v2Request;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts/acct_v2_update_test' && init?.method === 'POST') {
        v2Request = init;
        return new Response(JSON.stringify({ id: 'acct_v2_update_test', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_update_test' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_v2_update_test', requirements: { currently_due: [] } }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(200);
    expect(v2Request.headers['idempotency-key']).toBeUndefined();
    const body = JSON.parse(v2Request.body);
    expect(body.identity.country).toBeUndefined();
    expect(body.identity.entity_type).toBeUndefined();
    expect(body.identity.individual.given_name).toBe('Ada');
    expect(body.defaults).toBeUndefined();
    expect(body.dashboard).toBeUndefined();
  });

  // #5613: Stripe refuses any update carrying an ID number once the person's identity is verified, and the form sends it every time.
  it('sends an update again without the ID number when Stripe says a verified identity cannot change it, so the bank account and address still go through', async () => {
    const seller = await signupSeller('stripe-id-number-locked');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_id_locked' WHERE seller_id = ?").bind(seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const v2Bodies = [];
    let v1Body;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts/acct_id_locked' && init?.method === 'POST') {
        const body = JSON.parse(init.body);
        v2Bodies.push(body);
        if (body.identity?.individual?.id_numbers) {
          return new Response(JSON.stringify({ error: { message: 'identity.individual.id_numbers cannot be changed. ID numbers cannot be changed after identity is verified.' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ id: 'acct_id_locked', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_id_locked' && init?.method === 'POST') {
        v1Body = init.body;
        return new Response(JSON.stringify({ id: 'acct_id_locked', requirements: { currently_due: [] } }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(validPayload({ individual: { idNumber: '000000000' } })) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(200);
    expect(v2Bodies).toHaveLength(2);
    expect(v2Bodies[0].identity.individual.id_numbers).toBeDefined();
    expect(v2Bodies[1].identity.individual.id_numbers).toBeUndefined();
    expect(v2Bodies[1].identity.individual.address.line1).toBe('123 Main St'); // the rest of the update is the same
    const v1Params = new URLSearchParams(v1Body);
    expect(v1Params.get('individual[id_number]')).toBeNull();
    expect(v1Params.get('external_account[routing_number]')).toBe('110000000');
  });

  it('does not retry an update that Stripe refuses for any other reason', async () => {
    const seller = await signupSeller('stripe-update-other-refusal');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_other_refusal' WHERE seller_id = ?").bind(seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let v2Calls = 0;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts/acct_other_refusal' && init?.method === 'POST') {
        v2Calls += 1;
        return new Response(JSON.stringify({ error: { message: 'The date of birth is not valid.' } }), { status: 400 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(validPayload()) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(400);
    expect(v2Calls).toBe(1);
  });

  it('answers in our words when Stripe refuses with a message about its own API fields (#5613)', async () => {
    const seller = await signupSeller('stripe-update-internal-field');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_internal_field' WHERE seller_id = ?").bind(seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts/acct_internal_field' && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: { message: 'identity.individual.address.state is not a valid value.' } }), { status: 400 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(validPayload()) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(400);
    expect(posted.body.error).not.toMatch(/identity\./);
    expect(posted.body.error).toMatch(/Check your name, address and bank details/);
  });

  // The v2 create call can succeed (Stripe now has a real, identity-bearing
  // Account) while the follow-up v1 bank-account attach fails (a network
  // blip, a bad routing number Stripe only validates at that step) --
  // without cleanup this would leak an orphaned Stripe account with no DB
  // row ever pointing at it, the same PII-leak shape #2304 already fixed
  // for the DB-race case.
  it('deletes the just-created v2 account if attaching its bank account fails, rather than leaking an orphan', async () => {
    const seller = await signupSeller('stripe-v2-partial-failure');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let deleteCalled = false;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_v2_partial_failure', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_partial_failure' && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: { message: 'Invalid routing number' } }), { status: 400 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_partial_failure' && init?.method === 'DELETE') {
        deleteCalled = true;
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(400);
    expect(deleteCalled).toBe(true);

    const row = await env.DB.prepare('SELECT stripe_account_id FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(row.stripe_account_id).toBeNull();
  });

  // #2958: the idempotency key sent on the v2 create call used to be
  // fixed per seller forever (`seller-account-create:${sellerId}`), so a
  // resubmission after the bank-attach failure above hit Stripe's own
  // idempotency cache and replayed the original, already-deleted account
  // instead of ever sending the corrected routing number to Stripe at
  // all. Confirms the key now changes when the resubmitted content
  // changes (a genuine new attempt that needs a fresh key), but stays
  // the same for a byte-identical resubmit (a genuine network retry,
  // which still needs Stripe's own idempotency cache to work -- minting
  // a random key on every call would defeat that entirely).
  it('mints a fresh idempotency key when a resubmission changes the content, but reuses it for an unchanged resubmit', async () => {
    const seller = await signupSeller('stripe-v2-idempotency-content-scoped');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const v2RequestKeys = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        v2RequestKeys.push(init.headers['idempotency-key']);
        return new Response(JSON.stringify({ id: 'acct_v2_idempotency_test', object: 'v2.core.account' }), { status: 200 });
      }
      // Bank-attach always fails -- keeps stripe_account_id null so every
      // submission below takes the same "create" branch instead of one
      // of them falling through to the update branch (which never uses
      // an idempotency key at all).
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_idempotency_test' && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: { message: 'Invalid routing number' } }), { status: 400 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_v2_idempotency_test' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    try {
      await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
      await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload({ externalAccount: { routingNumber: '990000000' } })),
      }));
      await api('/sellers/me/stripe-account', seller.session({
        method: 'POST', body: JSON.stringify(validPayload({ externalAccount: { routingNumber: '990000000' } })),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(v2RequestKeys).toHaveLength(3);
    const [original, corrected, resubmitOfCorrected] = v2RequestKeys;
    expect(corrected).not.toBe(original);
    expect(resubmitOfCorrected).toBe(corrected);
  });
});

// #624 (sub-issue of #349/#324): the same Custom-account onboarding flow
// as above, mirrored for builders — the prerequisite for #625's
// higgles-to-cash redemption. Same coverage shape, reusing this file's own
// validPayload() helper since the KYC field validation itself is identical
// (buildStripeAccountParams doesn't distinguish builder from seller).
describe('Builder Stripe Connect account (#624)', () => {
  it('requires a session for both GET and POST', async () => {
    const got = await api('/builders/me/stripe-account');
    expect(got.response.status).toBe(401);

    const posted = await api('/builders/me/stripe-account', { method: 'POST', body: JSON.stringify(validPayload()) });
    expect(posted.response.status).toBe(401);
  });

  it('reports not_started with no Stripe account yet', async () => {
    const builder = await signupBuilder('builder-stripe-status');
    const { response, body } = await api('/builders/me/stripe-account', builder.session());
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      configured: false,
      connected: false,
      status: 'not_started',
      requirementsCurrentlyDue: [],
    });
  });

  it('validates required KYC fields before ever touching Stripe', async () => {
    const builder = await signupBuilder('builder-stripe-validate');

    const missingField = await api('/builders/me/stripe-account', builder.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { firstName: undefined } })),
    }));
    expect(missingField.response.status).toBe(400);

    const badSsn = await api('/builders/me/stripe-account', builder.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { ssnLast4: '12' } })),
    }));
    expect(badSsn.response.status).toBe(400);

    // #2927
    const badPhone = await api('/builders/me/stripe-account', builder.session({
      method: 'POST',
      body: JSON.stringify(validPayload({ individual: { phone: 'nope' } })),
    }));
    expect(badPhone.response.status).toBe(400);
  });

  it('returns 503 once the payload is valid but Stripe is not configured', async () => {
    const builder = await signupBuilder('builder-stripe-unconfigured');
    const { response, body } = await api('/builders/me/stripe-account', builder.session({
      method: 'POST',
      body: JSON.stringify(validPayload()),
    }));
    expect(response.status).toBe(503);
    expect(body.error).toMatch(/not configured/i);

    const status = await api('/builders/me/stripe-account', builder.session());
    expect(status.body.connected).toBe(false);
  });

  it("never persists KYC fields onto the builder's own row", async () => {
    const builder = await signupBuilder('builder-stripe-no-pii');
    await api('/builders/me/stripe-account', builder.session({
      method: 'POST',
      body: JSON.stringify(validPayload()),
    }));
    const { body } = await api('/builders/me', builder.session());
    const serialized = JSON.stringify(body.builder);
    expect(serialized).not.toContain('1234'); // ssnLast4
    expect(serialized).not.toContain('110000000'); // routing number
  });

  it("keeps a builder's and a seller's Stripe onboarding independent", async () => {
    // Same account, both roles — every user is auto-provisioned a builder
    // profile (see getOrCreateBuilderForUser's own comment), and this
    // seller-signup path lazily creates the seller one too. Submitting
    // only the builder's own onboarding shouldn't touch the seller row at
    // all, since they're genuinely separate Stripe Connect accounts.
    //
    // Mocks Stripe outright (same idiom as the create/self-delete race
    // tests above) -- without this, the POST below 503s at the
    // stripeConfigured(env) check before ever reaching the real UPDATE
    // builders statement, which made the assertion here trivially true
    // (the seller row was never going to be touched by a request that
    // never wrote anything at all) rather than actually proving
    // cross-row independence.
    const seller = await signupSeller('dual-role-stripe');
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_dual_role_builder', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_dual_role_builder' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_dual_role_builder', requirements: { currently_due: [] } }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let posted;
    try {
      posted = await api('/builders/me/stripe-account', seller.session({
        method: 'POST',
        body: JSON.stringify(validPayload()),
      }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(posted.response.status).toBe(200);
    const builderStatus = await api('/builders/me/stripe-account', seller.session());
    expect(builderStatus.body.connected).toBe(true);
    const sellerStatus = await api('/sellers/me/stripe-account', seller.session());
    expect(sellerStatus.body.connected).toBe(false);
  });

  // #948: same gap and fix as the seller-account rate-limit test above.
  it('rate-limits repeated Stripe-account submissions from the same builder', async () => {
    const builder = await signupBuilder('stripe-rate-limit-builder');
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/builders/me/stripe-account', builder.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
      expect(attempt.response.status).toBe(503);
    }
    const limited = await api('/builders/me/stripe-account', builder.session({
      method: 'POST', body: JSON.stringify(validPayload()),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #1780: same gap/fix as the seller-account sibling test above.
  it('returns a clean 404, not a 500, when the builder self-deletes while their first Stripe account creation is in flight', async () => {
    const builder = await signupBuilder('stripe-create-delete-race-builder');
    const originalFetch = globalThis.fetch;
    const originalPrepare = env.DB.prepare.bind(env.DB);
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let armed = true;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('UPDATE builders') && sql.includes('stripe_account_id IS NULL')) {
        armed = false;
        originalPrepare('DELETE FROM builders WHERE builder_id = ?').bind(builder.builderId).run();
      }
      return originalPrepare(sql);
    };
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_create_delete_race_builder', object: 'v2.core.account' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_create_delete_race_builder' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'acct_create_delete_race_builder', requirements: { currently_due: [] } }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/accounts/acct_create_delete_race_builder' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    let result;
    try {
      result = await api('/builders/me/stripe-account', builder.session({
        method: 'POST', body: JSON.stringify(validPayload()),
      }));
    } finally {
      env.DB.prepare = originalPrepare;
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(result.response.status).toBe(404);
    expect(result.body.error).toMatch(/Builder not found/);
  });
});

// #1065 (sub-issue of #1404): once Stripe permanently disables/closes a
// connected account, the POST .../stripe-account handlers above only ever
// update the existing stripe_account_id, never clear it -- these are the
// admin-gated endpoints that make a fresh onboarding attempt possible
// again. Deliberately mechanical only: no judgment call here about
// whether reconnection *should* be allowed (that's #1407's future job).
describe('Stripe account reset (#1065)', () => {
  it("requires admin for both the seller and builder reset, 404s on an unknown id, and 409s with nothing connected", async () => {
    const seller = await signupSeller('stripe-reset-seller-guards');
    const builder = await signupBuilder('stripe-reset-builder-guards');

    const unauthSeller = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, { method: 'POST' });
    expect(unauthSeller.response.status).toBe(401);
    const unauthBuilder = await api(`/builders/${builder.builderId}/stripe-account-reset`, { method: 'POST' });
    expect(unauthBuilder.response.status).toBe(401);

    const nonAdminSeller = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, seller.session({ method: 'POST' }));
    expect(nonAdminSeller.response.status).toBe(403);
    const nonAdminBuilder = await api(`/builders/${builder.builderId}/stripe-account-reset`, builder.session({ method: 'POST' }));
    expect(nonAdminBuilder.response.status).toBe(403);

    const missingSeller = await api('/sellers/does-not-exist/stripe-account-reset', adminSession({ method: 'POST' }));
    expect(missingSeller.response.status).toBe(404);
    const missingBuilder = await api('/builders/does-not-exist/stripe-account-reset', adminSession({ method: 'POST' }));
    expect(missingBuilder.response.status).toBe(404);

    // Neither has a connected account yet (not_started, per the earlier
    // "reports not_started" tests above).
    const nothingToResetSeller = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    expect(nothingToResetSeller.response.status).toBe(409);
    const nothingToResetBuilder = await api(`/builders/${builder.builderId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    expect(nothingToResetBuilder.response.status).toBe(409);
  });

  it('clears a dead stripe_account_id, logs the admin action, and lets a fresh account be created afterward', async () => {
    const seller = await signupSeller('stripe-reset-seller');
    await env.DB.prepare(`
      UPDATE sellers SET stripe_account_id = 'acct_dead_seller', stripe_onboarding_status = 'action_needed', stripe_requirements_due = '["individual.verification.document"]' WHERE seller_id = ?
    `).bind(seller.sellerId).run();

    const reset = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    expect(reset.response.status).toBe(200);
    expect(reset.body).toMatchObject({ connected: false, status: 'not_started', requirementsCurrentlyDue: [] });

    const row = await env.DB.prepare('SELECT stripe_account_id, stripe_onboarding_status, stripe_requirements_due FROM sellers WHERE seller_id = ?')
      .bind(seller.sellerId).first();
    expect(row.stripe_account_id).toBeNull();
    expect(row.stripe_onboarding_status).toBe('not_started');
    expect(row.stripe_requirements_due).toBeNull();

    // Same GET surface a seller sees themselves now reflects the reset.
    const status = await api('/sellers/me/stripe-account', seller.session());
    expect(status.body.connected).toBe(false);

    // A fresh onboarding submission is possible again rather than trying
    // (and failing) to update the dead account id -- same 503-before-ever-
    // reaching-Stripe shape every other unconfigured POST in this suite
    // hits, which is itself proof it took the "create" branch, not
    // "update acct_dead_seller".
    const resubmit = await api('/sellers/me/stripe-account', seller.session({
      method: 'POST', body: JSON.stringify(validPayload()),
    }));
    expect(resubmit.response.status).toBe(503);

    const me = await api('/auth/me', adminSession());
    const logRow = await env.DB.prepare(
      'SELECT * FROM admin_action_log WHERE action_type = ? AND target_id = ?',
    ).bind('stripe_account_reset', seller.sellerId).first();
    expect(logRow.admin_user_id).toBe(me.body.user.userId);
    expect(logRow.target_type).toBe('seller');
    expect(JSON.parse(logRow.detail_json)).toEqual({ previousAccountId: 'acct_dead_seller' });
  });

  it("resets a builder's dead account independently of the seller reset above", async () => {
    const builder = await signupBuilder('stripe-reset-builder');
    await env.DB.prepare(`
      UPDATE builders SET stripe_account_id = 'acct_dead_builder', stripe_onboarding_status = 'action_needed' WHERE builder_id = ?
    `).bind(builder.builderId).run();

    const reset = await api(`/builders/${builder.builderId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    expect(reset.response.status).toBe(200);
    expect(reset.body).toMatchObject({ connected: false, status: 'not_started' });

    const row = await env.DB.prepare('SELECT stripe_account_id FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(row.stripe_account_id).toBeNull();

    const logRow = await env.DB.prepare(
      'SELECT * FROM admin_action_log WHERE action_type = ? AND target_id = ?',
    ).bind('stripe_account_reset', builder.builderId).first();
    expect(logRow.target_type).toBe('builder');
    expect(JSON.parse(logRow.detail_json)).toEqual({ previousAccountId: 'acct_dead_builder' });
  });

  // #1414: the UPDATE's own WHERE used to only constrain on builder_id/
  // seller_id, not the stripe_account_id this handler's own precondition
  // check just read -- so a reset request built from a stale read could
  // land after the builder/seller already reconnected a brand-new account
  // and silently null that one out instead. Same db.prepare monkey-patch
  // idiom worker/commerce.test.js's own mark-shipped/confirm-delivery
  // refund-race tests use to inject a concurrent write mid-request.
  it('rejects resetting a builder whose dead account was already replaced by a real reconnect in the window between the check and the write', async () => {
    const builder = await signupBuilder('stripe-reset-builder-race');
    await env.DB.prepare(`
      UPDATE builders SET stripe_account_id = 'acct_dead_builder_race', stripe_onboarding_status = 'action_needed' WHERE builder_id = ?
    `).bind(builder.builderId).run();

    const originalPrepare = env.DB.prepare.bind(env.DB);
    let armed = true;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('UPDATE builders') && sql.includes('stripe_account_id = NULL')) {
        armed = false;
        originalPrepare(`
          UPDATE builders SET stripe_account_id = 'acct_new_builder_race', stripe_onboarding_status = 'complete' WHERE builder_id = ?
        `).bind(builder.builderId).run();
      }
      return originalPrepare(sql);
    };
    let rejected;
    try {
      rejected = await api(`/builders/${builder.builderId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    } finally {
      env.DB.prepare = originalPrepare;
    }
    expect(rejected.response.status).toBe(409);
    expect(rejected.body.error).toMatch(/changed concurrently/);

    const row = await env.DB.prepare('SELECT stripe_account_id, stripe_onboarding_status FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(row.stripe_account_id).toBe('acct_new_builder_race');
    expect(row.stripe_onboarding_status).toBe('complete');

    const logRow = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM admin_action_log WHERE action_type = ? AND target_id = ?',
    ).bind('stripe_account_reset', builder.builderId).first();
    expect(logRow.count).toBe(0);
  });

  it('rejects resetting a seller whose dead account was already replaced by a real reconnect in the window between the check and the write', async () => {
    const seller = await signupSeller('stripe-reset-seller-race');
    await env.DB.prepare(`
      UPDATE sellers SET stripe_account_id = 'acct_dead_seller_race', stripe_onboarding_status = 'action_needed' WHERE seller_id = ?
    `).bind(seller.sellerId).run();

    const originalPrepare = env.DB.prepare.bind(env.DB);
    let armed = true;
    env.DB.prepare = (sql) => {
      if (armed && sql.includes('UPDATE sellers') && sql.includes('stripe_account_id = NULL')) {
        armed = false;
        originalPrepare(`
          UPDATE sellers SET stripe_account_id = 'acct_new_seller_race', stripe_onboarding_status = 'complete' WHERE seller_id = ?
        `).bind(seller.sellerId).run();
      }
      return originalPrepare(sql);
    };
    let rejected;
    try {
      rejected = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, adminSession({ method: 'POST' }));
    } finally {
      env.DB.prepare = originalPrepare;
    }
    expect(rejected.response.status).toBe(409);
    expect(rejected.body.error).toMatch(/changed concurrently/);

    const row = await env.DB.prepare('SELECT stripe_account_id, stripe_onboarding_status FROM sellers WHERE seller_id = ?')
      .bind(seller.sellerId).first();
    expect(row.stripe_account_id).toBe('acct_new_seller_race');
    expect(row.stripe_onboarding_status).toBe('complete');

    const logRow = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM admin_action_log WHERE action_type = ? AND target_id = ?',
    ).bind('stripe_account_reset', seller.sellerId).first();
    expect(logRow.count).toBe(0);
  });

  // #2124: stripe-account-reset had no rate limit at all, unlike nearly
  // every other admin mutation that touches money/account state (e.g.
  // suspend-account's own ACCOUNT_SUSPENSION_RATE_LIMIT_MAX bucket) --
  // its own STRIPE_ACCOUNT_RESET_RATE_LIMIT_MAX bucket, bound per-admin.
  it('rate-limits repeated reset attempts against a builder from the same admin', async () => {
    const admin = await signupAdmin('stripe-reset-rate-limit-admin');
    const builder = await signupBuilder('stripe-reset-rate-limit-builder');
    for (let i = 0; i < 20; i++) {
      await env.DB.prepare(`
        UPDATE builders SET stripe_account_id = ?, stripe_onboarding_status = 'action_needed' WHERE builder_id = ?
      `).bind(`acct_rate_limit_builder_${i}`, builder.builderId).run();
      const attempt = await api(`/builders/${builder.builderId}/stripe-account-reset`, admin.session({ method: 'POST' }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api(`/builders/${builder.builderId}/stripe-account-reset`, admin.session({ method: 'POST' }));
    expect(limited.response.status).toBe(429);
  }, 30000); // #978-class: 21 real HTTP requests against this file's own
  // shared D1 instance -- a smaller margin than the 3-requests-per-
  // iteration suspend/unsuspend precedent above, but still worth the same
  // proactive buffer under CI load.

  it('rate-limits repeated reset attempts against a seller from the same admin, in a separate bucket from the builder-side limit above', async () => {
    const admin = await signupAdmin('stripe-reset-rate-limit-seller-admin');
    const seller = await signupSeller('stripe-reset-rate-limit-seller');
    for (let i = 0; i < 20; i++) {
      await env.DB.prepare(`
        UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'action_needed' WHERE seller_id = ?
      `).bind(`acct_rate_limit_seller_${i}`, seller.sellerId).run();
      const attempt = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, admin.session({ method: 'POST' }));
      expect(attempt.response.status).not.toBe(429);
    }
    const limited = await api(`/sellers/${seller.sellerId}/stripe-account-reset`, admin.session({ method: 'POST' }));
    expect(limited.response.status).toBe(429);
  }, 30000);
});

// #625 (sub-issue of #349/#324): redeeming a builder's higgles balance for
// real cash. Stripe is never configured in this suite (see this file's own
// top-of-suite convention), so the actual transfer+payout round trip isn't
// exercised here — only everything this endpoint checks before ever
// reaching Stripe, same limitation as "Seller payouts"' own real-money
// tests in worker/commerce.test.js.
describe('Higgles redemption (#625)', () => {
  async function connectBuilder(builder) {
    await env.DB.prepare(`
      UPDATE builders SET stripe_account_id = 'acct_test_redeem', stripe_onboarding_status = 'complete' WHERE builder_id = ?
    `).bind(builder.builderId).run();
  }

  async function creditHiggles(builder, amountCents) {
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = ? WHERE builder_id = ?')
      .bind(amountCents, builder.builderId).run();
  }

  it('requires a session for both GET and POST', async () => {
    const got = await api('/builders/me/redeem');
    expect(got.response.status).toBe(401);

    const posted = await api('/builders/me/redeem', { method: 'POST', body: JSON.stringify({}) });
    expect(posted.response.status).toBe(401);
  });

  it("reports availableCents from the builder's own higgles balance", async () => {
    const builder = await signupBuilder('redeem-status');
    await creditHiggles(builder, 5000);
    const { response, body } = await api('/builders/me/redeem', builder.session());
    expect(response.status).toBe(200);
    expect(body.availableCents).toBe(5000);
    expect(body.connected).toBe(false); // no Stripe account yet
  });

  // #1029: handleAuctionBids already nets a bidder's currently-leading bid
  // on their other active auctions out of what a NEW bid may spend (#629's
  // "held until outbid or the auction closes"), but handleBuilderRedeem
  // used to report/allow redeeming the raw balance with no such netting —
  // so a builder with a leading bid could see (and would eventually have
  // been able to redeem) higgles their own bid still needs.
  it("nets out higgles held by the caller's own active auction bid from availableCents", async () => {
    const seller = await signupBuilder('redeem-held-bid-seller');
    const builder = await signupBuilder('redeem-held-bid-bidder');
    await creditHiggles(builder, 5000);
    // Generous land-cap headroom so only the higgles hold is under test —
    // same reasoning as commerce.test.js's own "Balance holding (#629)"
    // tests.
    await api(`/builders/${builder.builderId}/land-cap-grants`, adminSession({
      method: 'POST', body: JSON.stringify({ amountCents: 100_000_000 }),
    }));
    await createGreenbeltLandletAs(adminSession, 'redeem-held-bid-landlet');
    await api('/landlets/redeem-held-bid-landlet/claim', seller.session({ method: 'POST' }));
    const started = await api('/landlets/redeem-held-bid-landlet/auction', seller.session({
      method: 'POST', body: JSON.stringify({}),
    }));
    expect(started.response.status).toBe(201);

    const bid = await api(`/auctions/${started.body.auction.auctionId}/bids`, builder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 2000 }),
    }));
    expect(bid.response.status).toBe(201);

    // 3000, not the raw 5000 balance — 2000 is held by the leading bid.
    const status = await api('/builders/me/redeem', builder.session());
    expect(status.body.availableCents).toBe(3000);

    const tooMuch = await api('/builders/me/redeem', builder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 3001 }),
    }));
    expect(tooMuch.response.status).toBe(400);
    expect(tooMuch.body.error).toMatch(/\$30\.00/);
  });

  it('rejects redeeming with nothing available', async () => {
    const builder = await signupBuilder('redeem-empty');
    const got = await api('/builders/me/redeem', builder.session({ method: 'POST', body: JSON.stringify({}) }));
    expect(got.response.status).toBe(400);
  });

  it('rejects redeeming more than the available balance', async () => {
    const builder = await signupBuilder('redeem-too-much');
    await creditHiggles(builder, 1000);
    const got = await api('/builders/me/redeem', builder.session({
      method: 'POST', body: JSON.stringify({ amountCents: 5000 }),
    }));
    expect(got.response.status).toBe(400);

    // Rejected before ever touching the balance.
    const status = await api('/builders/me/redeem', builder.session());
    expect(status.body.availableCents).toBe(1000);
  });

  it('blocks redemption once combined earnings cross the reporting threshold with no tax paperwork on file', async () => {
    const builder = await signupBuilder('redeem-threshold');
    await connectBuilder(builder);
    // Over the $20,000 threshold via the same higgles_earnings_events
    // ledger annualGrossIncome reads — a real earnings event, not just a
    // balance bump, so it's actually counted as this year's gross income.
    await api(`/builders/${builder.builderId}/land-cap-grants`, adminSession({
      method: 'POST', body: JSON.stringify({ amountCents: 2_000_001 }),
    }));
    await creditHiggles(builder, 2_000_001);

    const got = await api('/builders/me/redeem', builder.session({
      method: 'POST', body: JSON.stringify({}),
    }));
    expect(got.response.status).toBe(403);
    expect(got.body.error).toMatch(/tax-reporting/i);
    // #1492: formatCents used to drop the thousands separator, rendering
    // the $20,000 threshold as "$20000.00" in this exact error message.
    expect(got.body.error).toContain('$20,000.00');

    // Blocked before ever touching the balance.
    const status = await api('/builders/me/redeem', builder.session());
    expect(status.body.availableCents).toBe(2_000_001);
  });

  // Owner (Control Room, 2026-09-10, on #651): higgles_balance_cents had no
  // provenance back to real money — the free/simulated purchase path
  // credited builder commission exactly like a real Stripe sale, so
  // redeeming it was a zero-capital, zero-auth mint of real cash. Same
  // stopgap-first shape as the (since-lifted) #629 auction pause:
  // REDEMPTION_PAUSED_PENDING_PROVENANCE occupied the same slot — after
  // every other validation, ahead of the stripeConfigured check — until
  // #653's actual fix shipped: that simulated path is now admin-only (see
  // handleInstancePurchase's own #653 comment), closing the exploit by
  // construction, so the pause itself is gone. A connected builder now
  // falls straight through to the next real check instead, same as an
  // unconnected one already did — this test suite never configures
  // STRIPE_SECRET_KEY, so that's still a 503, just "not configured"
  // rather than "paused".
  it('falls through to the Stripe-not-configured check now that redemption is no longer paused (#653)', async () => {
    const builder = await signupBuilder('redeem-unpaused-unconfigured');
    await connectBuilder(builder);
    await creditHiggles(builder, 5000);
    const got = await api('/builders/me/redeem', builder.session({
      method: 'POST', body: JSON.stringify({}),
    }));
    expect(got.response.status).toBe(503);
    expect(got.body.error).toMatch(/not configured/i);

    const status = await api('/builders/me/redeem', builder.session());
    expect(status.body.availableCents).toBe(5000);
  });

  // #1050: same "real outbound Stripe API call on the shared key" gap
  // #839/#948 already fixed for the stripe-account handlers -- this
  // endpoint's own Stripe transfers/payouts calls (unreachable in this
  // suite since Stripe is never configured here, but not in a real
  // deployment) need the identical guard. Same coverage shape as those
  // handlers' own tests.
  it('rate-limits repeated redemption attempts from the same builder', async () => {
    const builder = await signupBuilder('redeem-rate-limit');
    await creditHiggles(builder, 5000);
    for (let i = 0; i < 20; i++) {
      const attempt = await api('/builders/me/redeem', builder.session({
        method: 'POST', body: JSON.stringify({}),
      }));
      expect(attempt.response.status).toBe(503);
    }
    const limited = await api('/builders/me/redeem', builder.session({
      method: 'POST', body: JSON.stringify({}),
    }));
    expect(limited.response.status).toBe(429);
  });

  // #869: POST /builders/me/redeem itself always 503s in this suite
  // (Stripe is never configured here), so the actual fix -- resuming an
  // in-flight redemption instead of always minting a fresh one with a
  // fresh (and therefore useless) idempotency key -- is tested directly
  // against the exported claim/resume primitive, the same "no real
  // Stripe call needed" shape
  // commerce.test.js's own claimPurchasesForPayout tests already use.
  it('claimOrResumeBuilderRedemption claims a fresh redemption and debits the balance when nothing is pending', async () => {
    const builder = await signupBuilder('redeem-claim-fresh');
    await creditHiggles(builder, 5000);

    const { redemption, resumed } = await claimOrResumeBuilderRedemption(env.DB, builder.builderId, 2000);
    expect(resumed).toBe(false);
    expect(redemption.builder_id).toBe(builder.builderId);
    expect(redemption.amount_cents).toBe(2000);
    expect(redemption.stripe_transfer_id).toBeNull();
    expect(redemption.stripe_payout_id).toBeNull();

    const row = await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(row.higgles_balance_cents).toBe(3000);

    // #5912: the history of the balance names the claim and says which redemption it was.
    const line = await env.DB.prepare("SELECT delta_units, kind, redemption_id FROM higgles_balance_changes WHERE builder_id = ? AND kind = 'redemption'")
      .bind(builder.builderId).first();
    expect(line).toEqual({ delta_units: -2000 * 1000000, kind: 'redemption', redemption_id: redemption.redemption_id });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM higgles_change_notes WHERE builder_id = ?').bind(builder.builderId).first()).n).toBe(0);
  });

  it('claimOrResumeBuilderRedemption resumes an existing incomplete redemption instead of claiming a second one', async () => {
    const builder = await signupBuilder('redeem-resume');
    await creditHiggles(builder, 5000);

    // Manufactures the exact state a lost-response retry leaves behind:
    // the transfer leg already succeeded (stripe_transfer_id set), the
    // payout leg's outcome is unknown (stripe_payout_id still NULL), and
    // the balance was already debited for it (never refunded, since the
    // original attempt never definitively failed).
    await env.DB.prepare('UPDATE builders SET higgles_balance_cents = higgles_balance_cents - 2000 WHERE builder_id = ?')
      .bind(builder.builderId).run();
    await env.DB.prepare(`
      INSERT INTO higgles_redemptions (redemption_id, builder_id, amount_cents, stripe_transfer_id, stripe_payout_id)
      VALUES ('redemption-resume-test', ?, 2000, 'tr_already_succeeded', NULL)
    `).bind(builder.builderId).run();

    const { redemption, resumed } = await claimOrResumeBuilderRedemption(env.DB, builder.builderId, 2000);
    expect(resumed).toBe(true);
    expect(redemption.redemption_id).toBe('redemption-resume-test');
    expect(redemption.stripe_transfer_id).toBe('tr_already_succeeded');

    // Not debited a second time -- claimOrResumeBuilderRedemption must not
    // touch the balance at all when resuming.
    const row = await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(row.higgles_balance_cents).toBe(3000);

    // No second row was created either.
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM higgles_redemptions WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(count.n).toBe(1);
  });

  // #2944: handleBuilderRedeem used to send its real Stripe transfers/
  // payouts calls to sessionBuilder.stripe_account_id -- captured at the
  // very top of the request, before checkRateLimit/readJson/
  // annualGrossIncome/claimOrResumeBuilderRedemption all await. An admin's
  // own stripe-account-reset (worker/index.js, builder-side) landing in
  // that window would null the live stripe_account_id without this
  // handler ever noticing, misdirecting the transfer to an account this
  // builder's own record no longer shows as connected. Deterministic,
  // same "intercept the shared statement and drive the concurrent write
  // to completion before letting the real one proceed" idiom PR #2945
  // just established for the sibling half of this same issue.
  it("re-verifies the live stripe_account_id right before the real Stripe calls, catching an admin's reset that landed mid-request (#2944)", async () => {
    const builder = await signupBuilder('redeem-stale-account-race');
    await connectBuilder(builder);
    await creditHiggles(builder, 5000);

    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let transferCalled = false;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v1/transfers' && init?.method === 'POST') {
        transferCalled = true;
        return new Response(JSON.stringify({ id: 'tr_should_not_happen' }), { status: 200 });
      }
      if (url === 'https://api.stripe.com/v1/payouts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: 'po_should_not_happen' }), { status: 200 });
      }
      return originalFetch(input, init);
    };

    const originalPrepare = env.DB.prepare.bind(env.DB);
    const originalBatch = env.DB.batch.bind(env.DB);
    let armed = true;
    // The balance claim runs inside a batch since #5912 (a note naming the change goes in just before it and out just after), so the
    // statement is marked when it is bound and the reset commits just before the batch that holds it, the same window as before.
    const claimStatements = new WeakSet();
    env.DB.prepare = (sql) => {
      const stmt = originalPrepare(sql);
      if (sql.includes('UPDATE builders SET higgles_balance_cents = higgles_balance_cents - ?')) {
        const originalBind = stmt.bind.bind(stmt);
        stmt.bind = (...bindArgs) => {
          const bound = originalBind(...bindArgs);
          claimStatements.add(bound);
          return bound;
        };
      }
      return stmt;
    };
    env.DB.batch = async (statements) => {
      if (armed && statements.some((statement) => claimStatements.has(statement))) {
        armed = false;
        // The admin's own reset commits here, in the window between
        // sessionBuilder's own capture (already resolved by this
        // point) and the real Stripe calls still to come.
        await originalPrepare(`
          UPDATE builders SET stripe_account_id = NULL, stripe_onboarding_status = 'not_started', stripe_requirements_due = NULL
          WHERE builder_id = ?
        `).bind(builder.builderId).run();
      }
      return originalBatch(statements);
    };
    let redeemed;
    try {
      redeemed = await api('/builders/me/redeem', builder.session({
        method: 'POST', body: JSON.stringify({ amountCents: 2000 }),
      }));
    } finally {
      env.DB.prepare = originalPrepare;
      env.DB.batch = originalBatch;
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }

    expect(redeemed.response.status).toBe(409);
    // The stale, now-disconnected account must never actually receive a
    // transfer -- the whole point of the fix.
    expect(transferCalled).toBe(false);

    // The balance claim must have been released, not left stranded.
    const row = await env.DB.prepare('SELECT higgles_balance_cents FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(row.higgles_balance_cents).toBe(5000);

    // #5912: the history names both halves, the claim and its return, under the same redemption.
    const named = (await env.DB.prepare("SELECT delta_units, kind, redemption_id FROM higgles_balance_changes WHERE builder_id = ? AND kind LIKE 'redemption%' ORDER BY change_id")
      .bind(builder.builderId).all()).results;
    expect(named.map((l) => [l.kind, l.delta_units])).toEqual([['redemption', -2000 * 1000000], ['redemption_returned', 2000 * 1000000]]);
    expect(named[0].redemption_id).toBeTruthy();
    expect(named[1].redemption_id).toBe(named[0].redemption_id);

    // No dangling redemption row left behind either.
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM higgles_redemptions WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(count.n).toBe(0);
  });
});

// #3079 (follow-up to #3071/#3074): the in-app onboarding writers stamp the
// ordering floor (migrations/0179) with their own fetch time, so an older
// delayed account.updated webhook can't overwrite the fresher status they
// just wrote.
describe('In-app Stripe onboarding stamps the account.updated ordering floor (#3079)', () => {
  async function postWithMockedStripe(path, session, accountId) {
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: accountId, object: 'v2.core.account' }), { status: 200 });
      }
      if (url === `https://api.stripe.com/v1/accounts/${accountId}` && init?.method === 'POST') {
        return new Response(JSON.stringify({ id: accountId, requirements: { currently_due: [] } }), { status: 200 });
      }
      return originalFetch(input, init);
    };
    try {
      return await api(path, session({ method: 'POST', body: JSON.stringify(validPayload()) }));
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
  }

  it('stamps stripe_event_created_at on a seller and a builder submission, and only moves it forward', async () => {
    const before = Math.floor(Date.now() / 1000);
    const seller = await signupSeller('stripe-floor-seller');
    const builder = await signupBuilder('stripe-floor-builder');

    const sellerResult = await postWithMockedStripe('/sellers/me/stripe-account', seller.session, 'acct_floor_seller');
    expect(sellerResult.response.status).toBe(200);
    const builderResult = await postWithMockedStripe('/builders/me/stripe-account', builder.session, 'acct_floor_builder');
    expect(builderResult.response.status).toBe(200);

    const sellerRow = await env.DB.prepare('SELECT stripe_event_created_at AS floor FROM sellers WHERE seller_id = ?')
      .bind(seller.sellerId).first();
    const builderRow = await env.DB.prepare('SELECT stripe_event_created_at AS floor FROM builders WHERE builder_id = ?')
      .bind(builder.builderId).first();
    expect(sellerRow.floor).toBeGreaterThanOrEqual(before);
    expect(builderRow.floor).toBeGreaterThanOrEqual(before);

    // A floor already ahead of this fetch (a newer webhook was applied) is kept.
    const ahead = before + 100000;
    await env.DB.prepare('UPDATE sellers SET stripe_event_created_at = ? WHERE seller_id = ?').bind(ahead, seller.sellerId).run();
    await postWithMockedStripe('/sellers/me/stripe-account', seller.session, 'acct_floor_seller');
    const kept = await env.DB.prepare('SELECT stripe_event_created_at AS floor FROM sellers WHERE seller_id = ?')
      .bind(seller.sellerId).first();
    expect(kept.floor).toBe(ahead);
  });
});

// #5228 (leaf 5): only the bank account of a payout account that already exists.
describe('Changing only the payout bank account (#5228)', () => {
  // Stripe stand-in: the account read answers country and currency; the update answers ok or refuses.
  async function withStripe(run, { refuse = null } = {}) {
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.startsWith('https://api.stripe.com/')) return originalFetch(input, init);
      const method = init?.method || 'GET';
      calls.push({ url, method, body: init?.body ? String(init.body) : '' });
      if (method === 'POST' && refuse) return new Response(JSON.stringify({ error: { message: refuse, type: 'invalid_request_error', code: 'routing_number_invalid' } }), { status: 400 });
      return new Response(JSON.stringify({ id: 'acct_bank_test', country: 'US', default_currency: 'usd', requirements: { currently_due: [] }, charges_enabled: true, payouts_enabled: true, capabilities: { transfers: 'active' } }), { status: 200 });
    };
    try { return { out: await run(), calls }; } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
  }
  const bank = (overrides = {}) => JSON.stringify({ externalAccount: { routingNumber: '110000000', accountNumber: '000111111116', ...overrides } });

  it('needs a session, a nine-digit routing number and an account number, before anything else', async () => {
    expect((await api('/sellers/me/stripe-account/bank', { method: 'POST', body: bank() })).response.status).toBe(401);
    const seller = await signupSeller('bank-validate');
    for (const [body, said] of [
      [bank({ routingNumber: '1100' }), 'The routing number is nine digits.'],
      [bank({ accountNumber: '12' }), 'The account number is 4 to 17 digits.'],
      [JSON.stringify({}), 'The routing number is nine digits.'],
    ]) {
      const refused = await api('/sellers/me/stripe-account/bank', seller.session({ method: 'POST', body }));
      expect(refused.response.status).toBe(400);
      expect(refused.body.error).toBe(said);
    }
    expect((await api('/sellers/me/stripe-account/bank', seller.session())).response.status).toBe(404); // POST only
  });

  it('answers 409 for someone with no payout account yet, and asks Stripe nothing', async () => {
    const seller = await signupSeller('bank-none');
    const { out, calls } = await withStripe(() => api('/sellers/me/stripe-account/bank', seller.session({ method: 'POST', body: bank() })));
    expect(out.response.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('sends Stripe the bank account and nothing about the person, then answers the payout status; nothing of the numbers is stored', async () => {
    const seller = await signupSeller('bank-change');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_bank_test', stripe_onboarding_status = 'pending' WHERE seller_id = ?").bind(seller.sellerId).run();
    const { out, calls } = await withStripe(() => api('/sellers/me/stripe-account/bank', seller.session({ method: 'POST', body: bank({ routingNumber: '110 000 000', accountNumber: '0001-1111-1116' }) })));
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ connected: true, status: 'complete' });
    const update = calls.find((c) => c.method === 'POST');
    expect(update.url).toBe('https://api.stripe.com/v1/accounts/acct_bank_test');
    const sent = new URLSearchParams(update.body);
    expect(Object.fromEntries(sent)).toEqual({
      'external_account[object]': 'bank_account', 'external_account[country]': 'US', 'external_account[currency]': 'usd',
      'external_account[routing_number]': '110000000', 'external_account[account_number]': '000111111116',
    });
    const row = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(row.stripe_onboarding_status).toBe('complete');
    expect(JSON.stringify(row)).not.toContain('000111111116');
    expect(JSON.stringify(out.body)).not.toContain('1116');
  });

  it("says a refusal in our words, never Stripe's", async () => {
    const seller = await signupSeller('bank-refused');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_bank_test', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    const { out } = await withStripe(() => api('/sellers/me/stripe-account/bank', seller.session({ method: 'POST', body: bank() })), { refuse: 'Routing number 110000000 is not valid (external_account.routing_number).' });
    expect(out.response.status).toBe(400);
    expect(out.body.error).toBe('Stripe could not accept that bank account. Check the routing number and the account number and try again.');
  });

  it('is the same for a builder, on the builder\'s own account', async () => {
    const builder = await signupBuilder('bank-builder');
    await env.DB.prepare("UPDATE builders SET stripe_account_id = 'acct_bank_test', stripe_onboarding_status = 'complete' WHERE builder_id = ?").bind(builder.builderId).run();
    const { out, calls } = await withStripe(() => api('/builders/me/stripe-account/bank', builder.session({ method: 'POST', body: bank() })));
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(out.body.connected).toBe(true);
  });
});

describe('Correcting only a business\'s name and tax number (#5228)', () => {
  // Stripe stand-in: the account read says whose account it is; the update answers ok or refuses.
  async function withStripe(run, { refuse = null, businessType = 'company' } = {}) {
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.startsWith('https://api.stripe.com/')) return originalFetch(input, init);
      const method = init?.method || 'GET';
      calls.push({ url, method, body: init?.body ? String(init.body) : '' });
      if (method === 'POST' && refuse) return new Response(JSON.stringify({ error: { message: refuse, type: 'invalid_request_error', code: 'tax_id_invalid' } }), { status: 400 });
      return new Response(JSON.stringify({ id: 'acct_business_test', business_type: businessType, country: 'US', requirements: { currently_due: [] }, charges_enabled: true, payouts_enabled: true, capabilities: { transfers: 'active' } }), { status: 200 });
    };
    try { return { out: await run(), calls }; } finally { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; }
  }
  const details = (overrides = {}) => JSON.stringify({ company: { legalName: 'Example Works LLC', taxId: '12-3456789', ...overrides } });
  const send = (seller, body = details()) => api('/sellers/me/stripe-account/business', seller.session({ method: 'POST', body }));

  it('needs a session, a legal name and a nine-digit EIN, before anything else', async () => {
    expect((await api('/sellers/me/stripe-account/business', { method: 'POST', body: details() })).response.status).toBe(401);
    const seller = await signupSeller('business-validate');
    for (const [body, said] of [
      [details({ legalName: '  ' }), 'The legal name is needed.'],
      [details({ legalName: 'x'.repeat(201) }), 'The legal name is at most 200 characters.'],
      [details({ taxId: '12345' }), 'The EIN is nine digits.'],
      [JSON.stringify({}), 'The legal name is needed.'],
    ]) {
      const refused = await send(seller, body);
      expect(refused.response.status).toBe(400);
      expect(refused.body.error).toBe(said);
    }
    expect((await api('/sellers/me/stripe-account/business', seller.session())).response.status).toBe(404); // POST only
  });

  it('answers 409 with no payout account (asking Stripe nothing), and 409 for a person\'s account (changing nothing)', async () => {
    const seller = await signupSeller('business-none');
    const none = await withStripe(() => send(seller));
    expect(none.out.response.status).toBe(409);
    expect(none.calls).toHaveLength(0);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_business_test', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
    const person = await withStripe(() => send(seller), { businessType: 'individual' });
    expect(person.out.response.status).toBe(409);
    expect(person.out.body.error).toBe("This payout account is in a person's name, so it has no business name or EIN to correct.");
    expect(person.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('sends Stripe the name and the tax number and nothing else, then answers the payout status; neither is stored', async () => {
    const seller = await signupSeller('business-change');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_business_test', stripe_onboarding_status = 'action_needed', stripe_requirements_due = '[\"company.tax_id\"]' WHERE seller_id = ?").bind(seller.sellerId).run();
    const { out, calls } = await withStripe(() => send(seller, details({ legalName: '  Example Works LLC ', taxId: '12 3456789' })));
    expect(out.response.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ connected: true, status: 'complete', requirementsCurrentlyDue: [] });
    const update = calls.find((c) => c.method === 'POST');
    expect(update.url).toBe('https://api.stripe.com/v1/accounts/acct_business_test');
    expect(Object.fromEntries(new URLSearchParams(update.body))).toEqual({ 'company[name]': 'Example Works LLC', 'company[tax_id]': '123456789' });
    const row = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(row.stripe_onboarding_status).toBe('complete');
    expect(JSON.stringify(row)).not.toContain('123456789');
    expect(JSON.stringify(row)).not.toContain('Example Works');
    expect(JSON.stringify(out.body)).not.toContain('3456789');
  });

  it("says a refusal in our words, never Stripe's", async () => {
    const seller = await signupSeller('business-refused');
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_business_test', stripe_onboarding_status = 'action_needed' WHERE seller_id = ?").bind(seller.sellerId).run();
    const { out } = await withStripe(() => send(seller), { refuse: 'The tax ID 123456789 cannot be changed (company.tax_id).' });
    expect(out.response.status).toBe(400);
    expect(out.body.error).toBe('Stripe could not accept that change. Check the legal name and the EIN and try again, or continue with Stripe.');
  });

  it('has no builder route: a builder redeems as a person', async () => {
    const builder = await signupBuilder('business-builder');
    const res = await api('/builders/me/stripe-account/business', builder.session({ method: 'POST', body: details() }));
    expect(res.response.status).toBe(404);
  });
});
