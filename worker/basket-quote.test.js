// #4613 (Basket 3/7, part of #4604, under #4394): the read-only quote of a basket. Every line is judged by the same
// function Buy uses and comes back with a status of its own (nothing dropped silently); what can be bought is priced
// with commission per line and shipping by the rule in #4604's design. It writes nothing.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, grantAdminTo } from './test-helpers.js';
import { combinedShippingCents, shippingSharesCents, basketShippingShares } from './lib/basket-quote.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  // A claimed lándlet: Buy refuses an item with no builder to credit.
  const owner = await signupBuilder('bq-lot-owner');
  await env.DB.prepare(`
    INSERT INTO landlets (landlet_id, name, status, polygon_json, owner_builder_id) VALUES ('bq-lot', 'bq-lot', 'claimed', '[]', ?)
  `).bind(owner.builderId).run();
});

describe('the combined shipping rule (#4604 design, section 5)', () => {
  // Zone United States, amounts the seller set; cents.
  it('example 1: one seller, two items, no additional-item amount: the buyer pays both', () => {
    expect(combinedShippingCents([
      { quantity: 1, firstCents: 500, additionalCents: null }, // lamp
      { quantity: 1, firstCents: 800, additionalCents: null }, // rug
    ])).toBe(1300);
  });

  it('example 2: each product also has an each-additional-item amount: the larger first item, the other at its additional amount', () => {
    const lamp = { quantity: 1, firstCents: 500, additionalCents: 150 };
    const rug = { quantity: 1, firstCents: 800, additionalCents: 200 };
    expect(combinedShippingCents([lamp, rug])).toBe(800 + 150);
    // The order things were added never changes the price.
    expect(combinedShippingCents([rug, lamp])).toBe(950);
  });

  it('example 3: two sellers are never combined: each is priced on its own', () => {
    const sellerA = combinedShippingCents([{ quantity: 1, firstCents: 500, additionalCents: 150 }]);
    const sellerB = combinedShippingCents([{ quantity: 1, firstCents: 800, additionalCents: 200 }]);
    expect(sellerA + sellerB).toBe(1300);
  });

  it('counts a quantity as that many items, and free shipping stays free', () => {
    // Three lamps: the first at 500, the other two at the additional 150.
    expect(combinedShippingCents([{ quantity: 3, firstCents: 500, additionalCents: 150 }])).toBe(500 + 2 * 150);
    // Without an additional amount every item pays its own.
    expect(combinedShippingCents([{ quantity: 3, firstCents: 500, additionalCents: null }])).toBe(1500);
    expect(combinedShippingCents([{ quantity: 4, firstCents: 0, additionalCents: null }])).toBe(0);
    expect(combinedShippingCents([])).toBe(0);
  });

  it('breaks a tie between equal first amounts the same way whatever the order', () => {
    const a = { quantity: 1, firstCents: 500, additionalCents: 100 };
    const b = { quantity: 1, firstCents: 500, additionalCents: 300 };
    expect(combinedShippingCents([a, b])).toBe(combinedShippingCents([b, a]));
  });
});

async function item(id, { priceCents = 500, sellerId = null, extra = '' } = {}) {
  await env.DB.prepare(`
    INSERT INTO catalog_templates (template_id, name, category, subcategory, color, width_m, depth_m, height_m, price_cents, seller_id)
    VALUES (?, ?, 'building', 'misc', '#aaaaaa', 1, 1, 1, ?, ?)
  `).bind(`tpl-${id}`, `Product ${id}`, priceCents, sellerId).run();
  if (extra) await env.DB.prepare(`UPDATE catalog_templates SET ${extra} WHERE template_id = ?`).bind(`tpl-${id}`).run();
  await env.DB.prepare(`
    INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m) VALUES (?, 'bq-lot', ?, 1, 1)
  `).bind(`inst-${id}`, `tpl-${id}`).run();
  return `inst-${id}`;
}
const add = (who, instanceId, quantity = 1) => api('/basket', who.session({ method: 'POST', body: JSON.stringify({ instanceId, quantity }) }));
const quote = (who, query = '') => api(`/basket/quote${query}`, who.session());

describe('the basket quote (#4613)', () => {
  it('refuses without a session', async () => {
    expect((await api('/basket/quote')).response.status).toBe(401);
  });

  it('an empty basket is not payable and costs nothing', async () => {
    const person = await signupBuilder('bq-empty');
    const { response, body } = await quote(person);
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ lines: [], sellers: [], totals: { goodsCents: 0, shippingCents: 0, totalCents: 0 }, payable: false });
  });

  it('prices every line that can be bought, with commission per line, and is payable only when all can', async () => {
    const person = await signupBuilder('bq-ok');
    await grantAdminTo(person);
    const lamp = await item('ok-lamp', { priceCents: 1000 });
    const rug = await item('ok-rug', { priceCents: 2500 });
    await add(person, lamp, 2);
    await add(person, rug);
    const { response, body } = await quote(person);
    expect(response.status).toBe(200);
    expect(body.lines.map((l) => [l.instanceId, l.status, l.quantity, l.unitPriceCents, l.lineTotalCents])).toEqual([
      [lamp, 'ok', 2, 1000, 2000],
      [rug, 'ok', 1, 2500, 2500],
    ]);
    // The commission is the single purchase's own math, per line (2% of the line).
    expect(body.lines[0].commissionCents).toBe(40);
    expect(body.lines[1].commissionCents).toBe(50);
    expect(body.totals).toEqual({ goodsCents: 4500, shippingCents: 0, totalCents: 4500 });
    expect(body.payable).toBe(true);
  });

  it('adds the destination zone\'s stored shipping cost per item, only while the switch is on and a country is given (#4812)', async () => {
    const person = await signupBuilder('bq-ship');
    await grantAdminTo(person);
    const metadata = JSON.stringify({ shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } });
    const lamp = await item('ship-lamp', { priceCents: 1000, extra: `metadata_json = '${metadata}'` });
    const rug = await item('ship-rug', { priceCents: 2500, extra: `metadata_json = '${metadata}'` });
    await add(person, lamp, 2);
    await add(person, rug);
    const goods = 4500;
    // Off (the default), or no country: nothing is added, exactly as before.
    expect((await quote(person, '?country=US')).body.totals).toEqual({ goodsCents: goods, shippingCents: 0, totalCents: goods });
    env.SHIPPING_COSTS_ENABLED = 'true';
    try {
      expect((await quote(person)).body.totals.shippingCents).toBe(0);
      // Three items at 500 each (the seller's per-item amount, no additional-item amount), for the one (seller-less) group.
      expect((await quote(person, '?country=us')).body.totals).toEqual({ goodsCents: goods, shippingCents: 1500, totalCents: goods + 1500 });
      expect((await quote(person, '?country=CA')).body.totals.shippingCents).toBe(3750);
      expect((await quote(person, '?country=ZZ')).body.totals.shippingCents).toBe(0);
    } finally {
      delete env.SHIPPING_COSTS_ENABLED;
    }
  });

  it('prices a seller\'s opt-in regional amount by the ZIP, the zone amount elsewhere, and the same as a purchase would (#4603, slice 4)', async () => {
    const person = await signupBuilder('bq-region');
    await grantAdminTo(person);
    const metadata = JSON.stringify({ shippingZones: ['us'], shippingZoneCosts: { us: 500 }, shippingUsRegionCosts: { west: 900 }, shippingUsRegionAdditionalCosts: { west: 100 } });
    const lamp = await item('region-lamp', { priceCents: 1000, extra: `metadata_json = '${metadata}'` });
    await add(person, lamp, 3);
    env.SHIPPING_COSTS_ENABLED = 'true';
    try {
      // Three items. West: 9.00 for the first and 1.00 for each further one = 11.00; Midwest or no ZIP: the zone's 5.00 an item = 15.00.
      expect((await quote(person, '?country=US&zip=97201')).body.totals.shippingCents).toBe(1100);
      expect((await quote(person, '?country=US&zip=60601')).body.totals.shippingCents).toBe(1500);
      expect((await quote(person, '?country=US')).body.totals.shippingCents).toBe(1500);
      expect((await quote(person, '?country=CA&zip=97201')).body.totals.shippingCents).toBe(0);
    } finally {
      delete env.SHIPPING_COSTS_ENABLED;
    }
  });

  it('lists a line that cannot be bought with its own status and leaves it out of the totals, never dropping it', async () => {
    const person = await signupBuilder('bq-mixed');
    await grantAdminTo(person);
    const good = await item('mixed-good', { priceCents: 1000 });
    const soldOut = await item('mixed-sold', { priceCents: 700 });
    const delisted = await item('mixed-delisted', { priceCents: 700 });
    const gone = await item('mixed-gone', { priceCents: 700 });
    for (const id of [good, soldOut, delisted, gone]) expect((await add(person, id)).response.status).toBe(201);
    // What changes after the line was added: the seller sells out, delists, or the item leaves the lándlet.
    await env.DB.prepare("UPDATE catalog_templates SET stock_quantity = 0 WHERE template_id = 'tpl-mixed-sold'").run();
    await env.DB.prepare("UPDATE catalog_templates SET delisted_at = '2026-01-01T00:00:00.000Z' WHERE template_id = 'tpl-mixed-delisted'").run();
    await env.DB.prepare('DELETE FROM placed_instances WHERE instance_id = ?').bind(gone).run();
    const { body } = await quote(person);
    const status = Object.fromEntries(body.lines.map((l) => [l.instanceId, l.status]));
    expect(status).toEqual({ [good]: 'ok', [soldOut]: 'sold_out', [delisted]: 'not_for_sale', [gone]: 'item_gone' });
    expect(body.lines).toHaveLength(4);
    expect(body.lines.find((l) => l.instanceId === soldOut).code).toBe('sold_out');
    expect(body.totals.goodsCents).toBe(1000);
    expect(body.payable).toBe(false);
  });

  it('says a price changed, with the price the person saw and the new one, and only for the line that changed', async () => {
    const person = await signupBuilder('bq-price');
    await grantAdminTo(person);
    const a = await item('price-a', { priceCents: 1000 });
    const b = await item('price-b', { priceCents: 2000 });
    await add(person, a);
    await add(person, b);
    await env.DB.prepare("UPDATE catalog_templates SET price_cents = 1200 WHERE template_id = 'tpl-price-a'").run();
    const { body } = await quote(person, `?expected=${a}:1000&expected=${b}:2000`);
    const lineA = body.lines.find((l) => l.instanceId === a);
    const lineB = body.lines.find((l) => l.instanceId === b);
    expect(lineA).toMatchObject({ status: 'price_changed', code: 'price_changed', previousUnitPriceCents: 1000, unitPriceCents: 1200 });
    expect(lineB.status).toBe('ok');
    expect(body.payable).toBe(false);
    // Without an expectation there is nothing to have changed from.
    expect((await quote(person)).body.lines.find((l) => l.instanceId === a).status).toBe('ok');
  });

  it('says when a seller cannot be paid yet, the same refusal Buy gives a shopper', async () => {
    const person = await signupBuilder('bq-notready'); // not an admin: only a seller connected for real payments can be bought from
    const id = await item('notready', { priceCents: 1000 });
    await add(person, id);
    const { body } = await quote(person);
    expect(body.lines[0]).toMatchObject({ instanceId: id, status: 'seller_not_ready', code: 'seller_not_ready' });
    expect(body.payable).toBe(false);
  });

  it('reads only the signed-in person\'s own lines and writes nothing', async () => {
    const mine = await signupBuilder('bq-own');
    const other = await signupBuilder('bq-other');
    await grantAdminTo(mine);
    const id = await item('own', { priceCents: 1000 });
    await add(other, id);
    const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases').first()).n;
    expect((await quote(mine)).body.lines).toEqual([]);
    await add(mine, id);
    expect((await quote(mine)).body.lines).toHaveLength(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases').first()).n).toBe(before);
  });
});

describe('splitting the rule across a seller\'s lines (#4951)', () => {
  it('gives each line a share and the shares add up to the combined amount, whatever the order', () => {
    const lamp = { quantity: 1, firstCents: 500, additionalCents: 150 };
    const rug = { quantity: 2, firstCents: 800, additionalCents: 200 };
    expect(shippingSharesCents([lamp, rug])).toEqual([150, 800 + 200]); // the rug leads: its first item 800, its second 200; the lamp 150
    expect(shippingSharesCents([rug, lamp])).toEqual([1000, 150]);
    for (const lines of [[lamp, rug], [rug, lamp], [lamp], []]) {
      expect(shippingSharesCents(lines).reduce((a, b) => a + b, 0)).toBe(combinedShippingCents(lines));
    }
    expect(shippingSharesCents([{ quantity: 0, firstCents: 500, additionalCents: null }])).toEqual([0]);
  });

  it('splits two identical products the same way whichever was added first (#4982)', () => {
    const a = { key: 'inst-a', quantity: 1, firstCents: 500, additionalCents: 200 };
    const b = { key: 'inst-b', quantity: 1, firstCents: 500, additionalCents: 200 };
    const [aFirst, bSecond] = shippingSharesCents([a, b]);
    const [bFirst, aSecond] = shippingSharesCents([b, a]);
    expect(aFirst).toBe(aSecond); // the item with the smaller id carries the first-item amount in both orders
    expect(bSecond).toBe(bFirst);
    expect([aFirst, bSecond]).toEqual([500, 200]);
    // Without a key the first line still wins, as before.
    expect(shippingSharesCents([{ quantity: 1, firstCents: 500, additionalCents: 200 }, { quantity: 1, firstCents: 500, additionalCents: 200 }])).toEqual([500, 200]);
  });

  it('never combines two sellers', () => {
    const lines = [
      { sellerId: 'a', quantity: 1, firstCents: 500, additionalCents: 150 },
      { sellerId: 'b', quantity: 1, firstCents: 800, additionalCents: 200 },
      { sellerId: 'a', quantity: 1, firstCents: 300, additionalCents: 100 },
    ];
    expect(basketShippingShares(lines)).toEqual([500, 800, 100]);
  });
});

// #5256: an avatar or an animation is bought once. The cart refuses a second one at add time; the quote (which the checkout
// reads) also refuses a row that predates that rule, so it can never be paid for twice.
describe('an avatar or an animation in the quote (#5256)', () => {
  async function digital(id) {
    await env.DB.prepare(`
      INSERT INTO catalog_templates (template_id, name, category, subcategory, color, width_m, depth_m, height_m, price_cents)
      VALUES (?, ?, 'avatar', 'misc', '#aaaaaa', 1, 1, 1, 50)
    `).bind(`tpl-${id}`, `Product ${id}`).run();
    for (const n of [1, 2]) {
      await env.DB.prepare("INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m) VALUES (?, 'bq-lot', ?, ?, 1)")
        .bind(`inst-${id}-${n}`, `tpl-${id}`, n).run();
    }
    return [`inst-${id}-1`, `inst-${id}-2`];
  }

  it('prices one avatar at quantity one, and does not pay a row of quantity 3 or two lines of the same product', async () => {
    const person = await signupBuilder('bq-digital');
    await grantAdminTo(person);
    const [first, second] = await digital('bq-dg');
    const userId = (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(person.builderId).first()).user_id;
    expect((await add(person, first)).response.status).toBe(201);
    const one = await quote(person);
    expect(one.body.lines.map((l) => [l.status, l.quantity])).toEqual([['ok', 1]]);
    expect(one.body.payable).toBe(true);
    // Rows the cart no longer lets in, as an older cart could hold them.
    await env.DB.prepare('UPDATE basket_lines SET quantity = 3 WHERE user_id = ? AND instance_id = ?').bind(userId, first).run();
    const many = await quote(person);
    expect(many.body.payable).toBe(false);
    expect(many.body.lines[0].message).toMatch(/bought once/i);
    await env.DB.prepare('UPDATE basket_lines SET quantity = 1 WHERE user_id = ? AND instance_id = ?').bind(userId, first).run();
    await env.DB.prepare('INSERT INTO basket_lines (user_id, instance_id, quantity) VALUES (?, ?, 1)').bind(userId, second).run();
    const twice = await quote(person);
    expect(twice.body.payable).toBe(false);
    expect(twice.body.lines.map((l) => l.status).sort()).toEqual(['cannot_buy', 'ok']);
  });
});
