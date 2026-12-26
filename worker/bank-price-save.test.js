// #5812 (leaf 6 of #5795, slice a): a seller types one of a product's two prices and the server keeps both, behind BANK_PRICE_MODEL_ENABLED.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bankPriceCents, cardTotalCents } from '../shared/bank-price.js';
import { api, signupAdmin, signupSeller, signupBuilder } from './test-helpers.js';

let adminSession;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('bps-admin')).session;
});
afterEach(() => { env.BANK_PRICE_MODEL_ENABLED = undefined; delete env.PAYMENT_CHOICE_ENABLED; });

const row = async (templateId) => env.DB.prepare('SELECT price_cents AS card, bank_price_cents AS bank, price_typed AS typed FROM catalog_templates WHERE template_id = ?').bind(templateId).first();
const body = (o) => JSON.stringify(o);
const base = (templateId, seller) => ({ templateId, sellerId: seller.sellerId, name: templateId, category: 'furniture', color: '#654321', dimensions: { width: 1, depth: 1, height: 1 } });

describe('typing one of the two prices (#5812)', () => {
  it('config says whether the model is on; off by default', async () => {
    const shopper = await signupBuilder('bps-config');
    expect((await api('/basket-config', shopper.session())).body.bankPriceModel).toBe(false);
    env.BANK_PRICE_MODEL_ENABLED = 'true';
    // The model needs the choice of how to pay (one definition of the switch, #5809): its own variable alone is still off.
    expect((await api('/basket-config', shopper.session())).body.bankPriceModel).toBe(false);
    env.PAYMENT_CHOICE_ENABLED = 'true';
    expect((await api('/basket-config', shopper.session())).body.bankPriceModel).toBe(true);
  });

  it('switch off: priceTyped is ignored, the price is the price in the world and the trigger keeps the bank price', async () => {
    const seller = await signupSeller('bps-off');
    const made = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-off-t', seller), priceCents: 2000, priceTyped: 'bank', bankPriceCents: 999 }) }));
    expect(made.response.status).toBe(201);
    expect(await row('bps-off-t')).toEqual({ card: 2000, bank: 1931, typed: 'card' });
  });

  it('switch on: a price typed in the world, or a bank price, is kept exactly and the other follows', async () => {
    env.BANK_PRICE_MODEL_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const seller = await signupSeller('bps-on');
    const made = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-on-bank', seller), priceTyped: 'bank', bankPriceCents: 2000 }) }));
    expect(made.response.status).toBe(201);
    expect(made.body.template.priceCents).toBe(2070); // $20.00 by bank is $20.70 in the world
    expect(await row('bps-on-bank')).toEqual({ card: 2070, bank: 2000, typed: 'bank' });
    const typedCard = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-on-card', seller), priceTyped: 'card', priceCents: 2000 }) }));
    expect(typedCard.response.status).toBe(201);
    expect(await row('bps-on-card')).toEqual({ card: 2000, bank: 1931, typed: 'card' });
    const free = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-on-free', seller), priceTyped: 'card', priceCents: 0 }) }));
    expect(free.response.status).toBe(201);
    expect(await row('bps-on-free')).toEqual({ card: 0, bank: 0, typed: 'card' });
  });

  it('switch on: an edit retypes the price, and an older page that sends only priceCents types the price in the world', async () => {
    env.BANK_PRICE_MODEL_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const seller = await signupSeller('bps-edit');
    await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-edit-t', seller), priceTyped: 'bank', bankPriceCents: 2000 }) }));
    const edit = (patch) => api('/catalog/bps-edit-t', seller.session({ method: 'PATCH', body: body(patch) }));
    expect((await edit({ priceTyped: 'bank', bankPriceCents: 4500 })).response.status).toBe(200);
    expect(await row('bps-edit-t')).toEqual({ card: cardTotalCents(4500), bank: 4500, typed: 'bank' });
    expect((await edit({ priceCents: 3000 })).response.status).toBe(200); // an older page: no priceTyped
    expect(await row('bps-edit-t')).toEqual({ card: 3000, bank: bankPriceCents(3000), typed: 'card' });
    expect((await edit({ name: 'renamed' })).response.status).toBe(200); // no price named: nothing about the price moves
    expect(await row('bps-edit-t')).toEqual({ card: 3000, bank: bankPriceCents(3000), typed: 'card' });
  });

  it('a price in the world from 1 to 31 cents is refused with the reason, and a bank price of a cent is allowed', async () => {
    env.BANK_PRICE_MODEL_ENABLED = 'true';
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const seller = await signupSeller('bps-small');
    const refused = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-small-card', seller), priceTyped: 'card', priceCents: 20 }) }));
    expect(refused.response.status).toBe(400);
    expect(refused.body.error).toContain('type the bank price instead');
    expect(await row('bps-small-card')).toBeNull();
    const ok = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-small-bank', seller), priceTyped: 'bank', bankPriceCents: 1 }) }));
    expect(ok.response.status).toBe(201);
    expect(await row('bps-small-bank')).toEqual({ card: 32, bank: 1, typed: 'bank' });
    const bad = await api('/catalog', seller.session({ method: 'POST', body: body({ ...base('bps-bad', seller), priceTyped: 'bank', bankPriceCents: 12.5 }) }));
    expect(bad.response.status).toBe(400);
  });
});
