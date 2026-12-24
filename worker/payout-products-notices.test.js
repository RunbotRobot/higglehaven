// #5160 (revised rule): the two notices a seller gets when payouts decide whether their priced products are on sale.
//   - payouts become complete: "Your payouts are set up. N products are now on sale." (once, only for a seller with a priced product);
//   - payouts stop being complete: the existing notice (#4499) also says the priced products are not on sale until then.
// Both only while PAYOUTS_REQUIRED_TO_CHARGE is on; with it off, nothing was ever waiting. Own file: the webhook secret set here must not
// leak into the suites that rely on it being unset.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.STRIPE_WEBHOOK_SECRET = 'test-payout-products-webhook-secret';
});
afterEach(() => { env.PAYOUTS_REQUIRED_TO_CHARGE = 'false'; delete env.HELD_SALES_ENABLED; });
afterAll(() => { env.STRIPE_WEBHOOK_SECRET = undefined; });

async function sign(timestamp, rawBody) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function accountUpdated(accountId, overrides, created) {
  const rawBody = JSON.stringify({ type: 'account.updated', created, data: { object: { id: accountId, charges_enabled: false, payouts_enabled: false, requirements: { currently_due: [] }, ...overrides } } });
  const ts = Math.floor(Date.now() / 1000);
  return SELF.fetch('https://higglehaven.test/api/auth/stripe-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${await sign(ts, rawBody)}` }, body: rawBody,
  });
}
const COMPLETE = { charges_enabled: true, payouts_enabled: true };
const STOPPED = { requirements: { currently_due: ['individual.verification.document'] } };

async function product(seller, templateId, priceCents) {
  const created = await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({ templateId, sellerId: seller.sellerId, name: `Notice ${templateId}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents }),
  }));
  expect(created.response.status).toBe(201);
}
async function notices(seller) {
  const me = await api('/builders/me', seller.session());
  const { results } = await env.DB.prepare('SELECT message, kind FROM notifications WHERE builder_id = ? ORDER BY rowid').bind(me.body.builder.builderId).all();
  return results;
}

describe('payouts and priced products notices (#5160)', () => {
  it('tells a seller how many products are now on sale when payouts become complete, once', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const seller = await signupSeller('payoutproductson');
    await product(seller, 'ppn-priced-a', 500);
    await product(seller, 'ppn-priced-b', 900);
    await product(seller, 'ppn-free', 0); // free: never waiting, not counted
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_on' WHERE seller_id = ?").bind(seller.sellerId).run();
    expect((await accountUpdated('acct_ppn_on', COMPLETE, 2000)).status).toBe(200);
    expect(await notices(seller)).toEqual([{ message: 'Your payouts are set up. 2 products are now on sale.', kind: 'products' }]);
    await accountUpdated('acct_ppn_on', COMPLETE, 2001); // the same state again: nothing more
    expect(await notices(seller)).toHaveLength(1);
  });

  it('says "1 product is" for one, and nothing for a seller with no priced product or while the rule is off', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const one = await signupSeller('payoutproductsone');
    await product(one, 'ppn-one', 700);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_one' WHERE seller_id = ?").bind(one.sellerId).run();
    await accountUpdated('acct_ppn_one', COMPLETE, 2000);
    expect((await notices(one)).map((n) => n.message)).toEqual(['Your payouts are set up. 1 product is now on sale.']);

    const none = await signupSeller('payoutproductsnone');
    await product(none, 'ppn-only-free', 0);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_none' WHERE seller_id = ?").bind(none.sellerId).run();
    await accountUpdated('acct_ppn_none', COMPLETE, 2000);
    expect(await notices(none)).toEqual([]);

    env.PAYOUTS_REQUIRED_TO_CHARGE = 'false';
    const off = await signupSeller('payoutproductsoff');
    await product(off, 'ppn-off', 700);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_off' WHERE seller_id = ?").bind(off.sellerId).run();
    await accountUpdated('acct_ppn_off', COMPLETE, 2000);
    expect(await notices(off)).toEqual([]);
  });

  it('adds that priced products are not on sale when payouts stop, only for a seller who has some', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    const priced = await signupSeller('payoutproductsstops');
    await product(priced, 'ppn-stops', 500);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_stops', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(priced.sellerId).run();
    await accountUpdated('acct_ppn_stops', STOPPED, 3000);
    expect(await notices(priced)).toEqual([{
      message: 'Stripe needs more information before it can pay you out. Your priced products are not on sale until then. Open Payouts to finish.', kind: 'payouts',
    }]);

    const free = await signupSeller('payoutproductsstopsfree');
    await product(free, 'ppn-stops-free', 0);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_stopsfree', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(free.sellerId).run();
    await accountUpdated('acct_ppn_stopsfree', STOPPED, 3000);
    expect((await notices(free)).map((n) => n.message)).toEqual(['Stripe needs more information before it can pay you out. Open Payouts to finish.']);
  });
});

// #5272: with held sales on, a seller who is still setting up is being sold from, so neither notice may say otherwise.
describe('the same notices with held sales on (#5272)', () => {
  it('does not say products are "now on sale" to a seller who was already on sale as held, and still says it to one a cap had stopped', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    env.HELD_SALES_ENABLED = 'true';
    const selling = await signupSeller('payoutheldselling');
    await product(selling, 'ppn-held-selling', 500);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_held' WHERE seller_id = ?").bind(selling.sellerId).run();
    await accountUpdated('acct_ppn_held', COMPLETE, 4000);
    expect((await notices(selling)).map((n) => n.message).filter((m) => /now on sale/.test(m))).toEqual([]);

    const capped = await signupSeller('payoutheldcapped');
    await product(capped, 'ppn-held-capped', 500);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_capped' WHERE seller_id = ?").bind(capped.sellerId).run();
    // At the dollar cap, and refunded since so the late Transfer has nothing to say: their products were off sale and now are not.
    await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state) VALUES ('ppn-held-cap', ?, 30000, 'held')").bind(capped.sellerId).run();
    await accountUpdated('acct_ppn_capped', COMPLETE, 4000);
    expect((await notices(capped)).map((n) => n.message)).toContain('Your payouts are set up. 1 product is now on sale.');
  });

  it('says priced products are off sale only when the account is stopped, not when it only needs more information', async () => {
    env.PAYOUTS_REQUIRED_TO_CHARGE = 'true';
    env.HELD_SALES_ENABLED = 'true';
    const more = await signupSeller('payoutheldmore');
    await product(more, 'ppn-held-more', 500);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_more', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(more.sellerId).run();
    await accountUpdated('acct_ppn_more', STOPPED, 5000); // more information wanted: still sold from, the share held
    expect((await notices(more)).map((n) => n.message)).toEqual(['Stripe needs more information before it can pay you out. Open Payouts to finish.']);

    const disabled = await signupSeller('payouthelddisabled');
    await product(disabled, 'ppn-held-disabled', 500);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_ppn_disabled', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(disabled.sellerId).run();
    await accountUpdated('acct_ppn_disabled', { requirements: { currently_due: [], disabled_reason: 'rejected.other' } }, 5000);
    expect((await notices(disabled)).map((n) => n.message)).toEqual(['Stripe needs more information before it can pay you out. Your priced products are not on sale until then. Open Payouts to finish.']);
  });
});
