// #5272 (held sales): the cart does not carry a held sale, so a product that would be sold as held is not added to it and a line that is already
// there says what works (Buy, on its own). Switch off, or a seller with a complete payout account, nothing changes. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { priceBasket } from './lib/basket-quote.js';
import { HELD_NOT_IN_CART_MESSAGE } from './lib/held-sales.js';

let seller;
let paidSeller;
let host;
const landletId = 'hsk-landlet';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const adminSession = (await signupAdmin('hsk-admin')).session;
  seller = await signupSeller('hsk-seller'); // no payout account
  paidSeller = await signupSeller('hsk-paid');
  await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_hsk', stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(paidSeller.sellerId).run();
  host = await signupAdmin('hsk-host');
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

async function product(tag, who) {
  const templateId = `hsk-template-${tag}`;
  expect((await api('/catalog', who.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'building', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: who.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hsk-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return instanceId;
}
const add = (who, instanceId) => api('/basket', who.session({ method: 'POST', body: JSON.stringify({ instanceId }) }));
const withSwitch = async (fn) => {
  env.HELD_SALES_ENABLED = 'true'; env.STRIPE_SECRET_KEY = 'test-stripe-key';
  try { return await fn(); } finally { delete env.HELD_SALES_ENABLED; env.STRIPE_SECRET_KEY = undefined; }
};

describe('the cart and a held sale (#5272)', () => {
  it('with the switch on refuses to add a product that would be sold as held, and says what works', async () => {
    const instanceId = await product('refuse', seller);
    const buyer = await signupBuilder('hsk-buyer-1');
    const refused = await withSwitch(() => add(buyer, instanceId));
    expect(refused.response.status).toBe(409);
    expect(refused.body).toMatchObject({ error: HELD_NOT_IN_CART_MESSAGE, code: 'held_not_in_cart' });
    expect(HELD_NOT_IN_CART_MESSAGE).toMatch(/\bproduct\b/);
    const lines = (await api('/basket', buyer.session())).body.lines;
    expect(lines).toEqual([]);
  });

  it('with the switch off adds it as it always did', async () => {
    const instanceId = await product('off', seller);
    const buyer = await signupBuilder('hsk-buyer-2');
    expect((await add(buyer, instanceId)).response.status).toBe(201);
  });

  it('a seller with a complete payout account is added to the cart with the switch on', async () => {
    const instanceId = await product('paid', paidSeller);
    const buyer = await signupBuilder('hsk-buyer-3');
    expect((await withSwitch(() => add(buyer, instanceId))).response.status).toBe(201);
  });

  it('an admin buyer keeps the path they had (no held sale for them)', async () => {
    const instanceId = await product('admin', seller);
    const admin = await signupAdmin('hsk-buyer-admin');
    expect((await withSwitch(() => add(admin, instanceId))).response.status).toBe(201);
  });

  it('a line already in the cart when the switch goes on reads the same sentence and the cart is not payable', async () => {
    const instanceId = await product('already', seller);
    const buyer = await signupBuilder('hsk-buyer-4');
    expect((await add(buyer, instanceId)).response.status).toBe(201);
    const user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind('hsk-buyer-4').first();
    const quote = await withSwitch(() => priceBasket(env, user, [{ instance_id: instanceId, quantity: 1 }]));
    expect(quote.payable).toBe(false);
    expect(quote.lines[0]).toMatchObject({ status: 'cannot_buy', code: 'held_not_in_cart', message: HELD_NOT_IN_CART_MESSAGE });
  });
});
