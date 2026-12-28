// #5913: the Payouts screen says where payouts go, read from the provider when it opens. Stripe is faked at the fetch boundary; own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';
import { readPayoutDestination } from './lib/payout-destination.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; });

// `answer` is what the provider's list of external accounts says: a body, a status, or a function throwing.
function fakeStripe(answer) {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('stripe.com')) return originalFetch(input, init);
    calls.push({ url, method: init?.method || 'GET', body: String(init?.body || '') });
    if (url.includes('/external_accounts')) {
      const out = typeof answer === 'function' ? answer() : answer;
      return new Response(JSON.stringify(out.body ?? {}), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ id: 'acct_x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

async function sellerWithAccount(tag, accountId = `acct_dest_${tag}`) {
  const seller = await signupSeller(`pd-${tag}`);
  if (accountId) await env.DB.prepare("UPDATE sellers SET stripe_account_id = ?, stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(accountId, seller.sellerId).run();
  return seller;
}
const bank = (extra = {}) => ({ object: 'bank_account', bank_name: 'STRIPE TEST BANK', last4: '6789', default_for_currency: true, routing_number: '110000000', ...extra });

describe('where payouts go (#5913)', () => {
  it('says the bank and its last four digits, and nothing else the provider knows', async () => {
    const calls = fakeStripe({ body: { data: [bank({ account_number: '000123456789', fingerprint: 'fp_secret' })] } });
    const seller = await sellerWithAccount('set');
    const { response, body } = await api('/sellers/me/payouts', seller.session());
    expect(response.status).toBe(200);
    expect(body.payoutDestination).toEqual({ state: 'set', kind: 'bank_account', bankName: 'STRIPE TEST BANK', last4: '6789' });
    expect(JSON.stringify(body)).not.toMatch(/110000000|000123456789|fp_secret/);
    expect(calls.filter((c) => c.url.includes('/external_accounts'))).toHaveLength(1);
    expect(calls[0].url).toContain('accounts/acct_dest_set/external_accounts');
    expect(calls[0].method).toBe('GET');
  });

  it('keeps nothing: the answer is not written to the database', async () => {
    fakeStripe({ body: { data: [bank()] } });
    const seller = await sellerWithAccount('kept');
    await api('/sellers/me/payouts', seller.session());
    const row = await env.DB.prepare('SELECT * FROM sellers WHERE seller_id = ?').bind(seller.sellerId).first();
    expect(JSON.stringify(row)).not.toMatch(/6789|STRIPE TEST BANK/);
    const logged = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_action_log WHERE detail_json LIKE '%6789%'").first();
    expect(logged.n).toBe(0);
  });

  it('with no bank account on the provider\'s record says so; the line carries no digits', async () => {
    fakeStripe({ body: { data: [] } });
    const seller = await sellerWithAccount('none');
    const { body } = await api('/sellers/me/payouts', seller.session());
    expect(body.payoutDestination).toEqual({ state: 'none' });
  });

  it('when the provider cannot be reached, or says no, the answer has no line and is otherwise whole', async () => {
    for (const answer of [{ status: 500, body: { error: { message: 'down' } } }, { status: 403, body: { error: { message: 'no' } } }, () => { throw new Error('network'); }]) {
      fakeStripe(answer);
      const seller = await sellerWithAccount(`fail${Math.random().toString(36).slice(2, 7)}`);
      const { response, body } = await api('/sellers/me/payouts', seller.session());
      expect(response.status).toBe(200);
      expect('payoutDestination' in body).toBe(false);
      expect(body).toHaveProperty('availableCents');
    }
  });

  it('asks nothing of the provider for a seller with no payout account, or when Stripe is not configured', async () => {
    const calls = fakeStripe({ body: { data: [bank()] } });
    const noAccount = await sellerWithAccount('noacct', null);
    expect('payoutDestination' in (await api('/sellers/me/payouts', noAccount.session())).body).toBe(false);
    expect(calls.filter((c) => c.url.includes('/external_accounts'))).toHaveLength(0);
    env.STRIPE_SECRET_KEY = undefined;
    const seller = await sellerWithAccount('unconfigured');
    expect('payoutDestination' in (await api('/sellers/me/payouts', seller.session())).body).toBe(false);
  });

  it('is read for the signed-in seller only: someone else\'s account is never asked about', async () => {
    const calls = fakeStripe({ body: { data: [bank()] } });
    const mine = await sellerWithAccount('mine');
    const other = await sellerWithAccount('other');
    await api('/sellers/me/payouts', mine.session());
    expect(calls.every((c) => !c.url.includes('acct_dest_other'))).toBe(true);
    expect(other.sellerId).not.toBe(mine.sellerId);
  });
});

describe('what is read from the provider\'s list (#5913)', () => {
  const read = (entries) => { fakeStripe({ body: { data: entries } }); return readPayoutDestination(env, 'acct_list'); };

  it('prefers the default for the currency, then a bank account, then a card', async () => {
    expect(await read([bank({ last4: '1111', default_for_currency: false }), bank({ last4: '2222', bank_name: 'B' })])).toMatchObject({ last4: '2222', bankName: 'B' });
    expect(await read([{ object: 'card', last4: '4242', brand: 'Visa' }, bank({ last4: '3333', default_for_currency: false })])).toMatchObject({ kind: 'bank_account', last4: '3333' });
    expect(await read([{ object: 'card', last4: '4242' }])).toEqual({ state: 'set', kind: 'card', bankName: null, last4: '4242' });
  });

  it('names a bank without a name by its digits alone, and trims a long or spaced name', async () => {
    expect(await read([bank({ bank_name: null })])).toMatchObject({ bankName: null, last4: '6789' });
    expect((await read([bank({ bank_name: `  A   ${'long '.repeat(40)}` })])).bankName.length).toBeLessThanOrEqual(60);
  });

  it('never passes on a value that is not four digits, and treats an unreadable list as unknown', async () => {
    expect(await read([bank({ last4: '12345' })])).toBeNull();
    expect(await read([bank({ last4: '12a4' })])).toBeNull();
    expect(await read([bank({ last4: 6789 })])).toBeNull();
    fakeStripe({ body: { nothing: true } });
    expect(await readPayoutDestination(env, 'acct_list')).toBeNull();
  });
});
