// #5910 (leaf 3): a new seller account is put on a manual payout schedule only while SELLER_PAYOUT_SCHEDULE_ENABLED is "true"; a failure to set
// it never stops the onboarding; the request is the provider's own: POST /v1/balance_settings for the connected account.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import { sellerPayoutScheduleEnabled, setManualPayoutSchedule } from './lib/seller-payout-schedule.js';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  env.STRIPE_SECRET_KEY = undefined;
  env.SELLER_PAYOUT_SCHEDULE_ENABLED = undefined;
});

const payload = () => ({
  individual: {
    firstName: 'Ada', lastName: 'Seller', dobDay: 12, dobMonth: 6, dobYear: 1990, ssnLast4: '1234', phone: '206-555-0100',
    addressLine1: '123 Main St', addressCity: 'Seattle', addressState: 'WA', addressPostalCode: '98101', addressCountry: 'US',
  },
  externalAccount: { routingNumber: '110000000', accountNumber: '000123456789', currency: 'usd' },
});

// Stripe, answered locally: the v2 create, the v1 bank attach, and the balance settings call (accepted or refused).
function fakeStripe(calls, { balanceSettings = 'accept' } = {}) {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.stripe.com/v2/core/accounts' && init?.method === 'POST') return new Response(JSON.stringify({ id: 'acct_sched_test', object: 'v2.core.account' }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/accounts/acct_sched_test' && init?.method === 'POST') return new Response(JSON.stringify({ id: 'acct_sched_test', requirements: { currently_due: [] }, payouts_enabled: true, charges_enabled: true }), { status: 200 });
    if (url === 'https://api.stripe.com/v1/balance_settings' && init?.method === 'POST') {
      calls.push({ body: String(init.body), account: init.headers['stripe-account'] ?? init.headers.get?.('stripe-account') });
      return balanceSettings === 'accept'
        ? new Response(JSON.stringify({ object: 'balance_settings' }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'No such account' } }), { status: 404 });
    }
    return originalFetch(input, init);
  };
}

describe('the switch', () => {
  it('is on only for the string "true"', () => {
    expect(sellerPayoutScheduleEnabled({})).toBe(false);
    expect(sellerPayoutScheduleEnabled({ SELLER_PAYOUT_SCHEDULE_ENABLED: 'false' })).toBe(false);
    expect(sellerPayoutScheduleEnabled({ SELLER_PAYOUT_SCHEDULE_ENABLED: '1' })).toBe(false);
    expect(sellerPayoutScheduleEnabled({ SELLER_PAYOUT_SCHEDULE_ENABLED: 'true' })).toBe(true);
  });
});

describe('setManualPayoutSchedule', () => {
  it('sends the interval for that connected account and says whether it was accepted', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    fakeStripe(calls);
    expect(await setManualPayoutSchedule(env, 'acct_sched_test')).toBe(true);
    expect(decodeURIComponent(calls[0].body)).toBe('payments[payouts][schedule][interval]=manual');
    expect(calls[0].account).toBe('acct_sched_test');
    expect(await setManualPayoutSchedule(env, 'not-an-account')).toBe(false);
  });
  it('answers false, and does not throw, when the provider refuses', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    fakeStripe(calls, { balanceSettings: 'refuse' });
    expect(await setManualPayoutSchedule(env, 'acct_sched_test')).toBe(false);
  });
});

describe('a new seller account', () => {
  it('is put on a manual schedule while the switch is on', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const calls = [];
    fakeStripe(calls);
    const seller = await signupSeller('sched-on');
    const { response } = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(payload()) }));
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].account).toBe('acct_sched_test');
  });
  it('is left on the provider default while the switch is off', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    const calls = [];
    fakeStripe(calls);
    const seller = await signupSeller('sched-off');
    const { response } = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(payload()) }));
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(0);
  });
  it('is still onboarded when the schedule cannot be set', async () => {
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    env.SELLER_PAYOUT_SCHEDULE_ENABLED = 'true';
    const calls = [];
    fakeStripe(calls, { balanceSettings: 'refuse' });
    const seller = await signupSeller('sched-refused');
    const { response } = await api('/sellers/me/stripe-account', seller.session({ method: 'POST', body: JSON.stringify(payload()) }));
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });
});
