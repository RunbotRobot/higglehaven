// #5142 (part of #5126): GET /api/seller-stock-holds, how much of the signed-in seller's stock is held for bank payments that
// are on their way, so the seller's card can say why a count is lower (or "sold out") with no order to explain it.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller } from './test-helpers.js';
import { holdStockForBankPayment, releaseStockHolds } from './lib/bank-payments.js';

let seller;
let other;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('ssh-seller');
  other = await signupSeller('ssh-other');
});
afterEach(async () => {
  delete env.PAYMENT_CHOICE_ENABLED;
  await env.DB.prepare('DELETE FROM bank_stock_holds').run();
});

async function product(tag, who, stockQuantity) {
  const templateId = `ssh-template-${tag}`;
  const made = await api('/catalog', who.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'decor', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: who.sellerId,
    ...(stockQuantity === undefined ? {} : { stockQuantity }),
  }) }));
  expect(made.response.status, JSON.stringify(made.body)).toBe(201);
  return templateId;
}
// A bank payment known to be on its way for `quantity` of one product, by the function the payment's own event calls.
const onItsWay = (id, templateId, quantity) => holdStockForBankPayment(env.DB, { id, metadata: { paymentMethod: 'bank', templateId, quantity: String(quantity) } });
const stockOf = async (templateId) => (await env.DB.prepare('SELECT stock_quantity FROM catalog_templates WHERE template_id = ?').bind(templateId).first()).stock_quantity;
const ask = (who = seller) => api('/seller-stock-holds', who.session());

describe('what a seller is told is held for bank payments (#5142)', () => {
  it('says nothing is shown while the payment switch is off and nothing is held', async () => {
    const answer = await ask();
    expect(answer.response.status).toBe(200);
    expect(answer.body).toEqual({ shown: false, holds: [] });
  });

  it('with the switch on and nothing held, is shown and empty', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    expect((await ask()).body).toEqual({ shown: true, holds: [] });
  });

  it('counts what each of the seller\'s products has held, across payments, and stock is lower by exactly that', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const a = await product('a', seller, 5);
    const b = await product('b', seller, 1);
    await onItsWay('pi_ssh_1', a, 2);
    await onItsWay('pi_ssh_2', a, 1);
    await onItsWay('pi_ssh_3', b, 1);
    expect(await stockOf(a)).toBe(2);
    expect(await stockOf(b)).toBe(0);
    expect((await ask()).body).toEqual({ shown: true, holds: [{ templateId: a, quantity: 3, stockQuantity: 2 }, { templateId: b, quantity: 1, stockQuantity: 0 }] }); // #5542: stock as it is now, with the count
  });

  it('is only ever the asker\'s own products', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const mine = await product('mine', seller, 3);
    const theirs = await product('theirs', other, 3);
    await onItsWay('pi_ssh_4', mine, 1);
    await onItsWay('pi_ssh_5', theirs, 2);
    expect((await ask(seller)).body.holds).toEqual([{ templateId: mine, quantity: 1, stockQuantity: 2 }]);
    expect((await ask(other)).body.holds).toEqual([{ templateId: theirs, quantity: 2, stockQuantity: 1 }]);
  });

  it('leaves out a hold that took nothing, a product with no limit, and a hold given back', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const gone = await product('gone', seller, 0);
    const endless = await product('endless', seller);
    const back = await product('back', seller, 2);
    await onItsWay('pi_ssh_6', gone, 1); // nothing was left to hold
    await onItsWay('pi_ssh_7', endless, 4); // no stock count, so nothing is held
    await onItsWay('pi_ssh_8', back, 1);
    await releaseStockHolds(env.DB, 'pi_ssh_8'); // the payment failed
    expect(await stockOf(back)).toBe(2);
    expect((await ask()).body.holds).toEqual([]);
  });

  it('still tells of a hold when the payment switch has been turned off since', async () => {
    const still = await product('still', seller, 2);
    await onItsWay('pi_ssh_9', still, 1);
    expect((await ask()).body).toEqual({ shown: true, holds: [{ templateId: still, quantity: 1, stockQuantity: 1 }] });
  });

  it('answers a person who has never sold with nothing, and makes no seller of them', async () => {
    env.PAYMENT_CHOICE_ENABLED = 'true';
    const shopper = await signupBuilder('ssh-shopper');
    const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sellers').first()).n;
    expect((await ask(shopper)).body).toEqual({ shown: true, holds: [] });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM sellers').first()).n).toBe(before);
  });

  it('is refused to someone not signed in', async () => {
    const answer = await api('/seller-stock-holds');
    expect(answer.response.status).toBe(401);
  });
});
