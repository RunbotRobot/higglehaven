// #5272 (the longest hold and the admin list; design on the issue, 2026-12-24). With HELD_MAX_DAYS set, a seller whose oldest held sale is
// older than it stops being sold from (the same derived "not on sale yet" the caps use), a purchase is refused, and they are told once.
// With it empty, as it ships, a hold has no end. The owner's list says what is held for whom, to a full admin only. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller } from './test-helpers.js';
import { heldMaxDays, holdExpired, heldAgeDays, HELD_CAP_CENTS, HELD_CAP_SALES } from './lib/held-sales-state.js';
import { canTakeHeldSale, heldSellingStopped, heldTotalsFor } from './lib/held-sales.js';
import { notOnSaleTemplateIds } from './lib/payouts-to-charge.js';
import { sweepHeldReminders, heldStoppedMessage } from './lib/held-sales-reminders.js';

const DAY = 86400000;
let admin;
let seller;
let other;
let host;
let builderId;
const landletId = 'hsh-landlet';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('hsh-admin');
  seller = await signupSeller('hsh-seller'); // no payout account
  other = await signupSeller('hsh-other');
  host = await signupAdmin('hsh-host');
  builderId = (await env.DB.prepare('SELECT b.builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?').bind(seller.sellerId).first()).builder_id;
  expect((await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, host.session({ method: 'POST' }))).response.status).toBe(200);
});

const isoDaysAgo = (days, now = Date.now()) => new Date(now - days * DAY).toISOString();
async function addHeld(purchaseId, sellerId, cents, createdAt) {
  await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state, created_at) VALUES (?, ?, ?, 'held', ?)")
    .bind(purchaseId, sellerId, cents, createdAt).run();
}
const clearHeld = () => env.DB.batch([env.DB.prepare('DELETE FROM held_seller_shares'), env.DB.prepare('DELETE FROM held_share_reminders')]);
async function notices() {
  const { results } = await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? ORDER BY rowid').bind(builderId).all();
  return results.map((r) => r.message);
}
async function product(tag) {
  const templateId = `hsh-template-${tag}`;
  expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category: 'avatar', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 1000, sellerId: seller.sellerId,
  }) }))).response.status).toBe(201);
  const instanceId = `hsh-instance-${tag}`;
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  return { templateId, instanceId };
}
// Buy with Stripe faked at the fetch boundary; `sent` is true when a payment was asked of it.
async function buy(instanceId, buyer, vars) {
  const originalFetch = globalThis.fetch;
  Object.assign(env, { STRIPE_SECRET_KEY: 'test-stripe-key', HELD_SALES_ENABLED: 'true' }, vars);
  let sent = false;
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (url.includes('stripe.com')) {
      if (url.endsWith('/payment_intents')) sent = true;
      return new Response(JSON.stringify({ id: 'pi_hsh', client_secret: 'cs_pi_hsh' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  try {
    return { res: await api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify({}) })), sent };
  } finally {
    globalThis.fetch = originalFetch;
    env.STRIPE_SECRET_KEY = undefined;
    delete env.HELD_SALES_ENABLED;
    for (const key of Object.keys(vars || {})) delete env[key];
  }
}

describe('the longest hold: the setting (#5272)', () => {
  it('is empty unless the variable is a whole number of days', () => {
    expect(heldMaxDays({})).toBeNull();
    expect(heldMaxDays(undefined)).toBeNull();
    for (const bad of ['', ' ', '0', '-3', '12.5', 'abc', '120 days', '00120', '10000']) expect(heldMaxDays({ HELD_MAX_DAYS: bad }), bad).toBeNull();
    expect(heldMaxDays({ HELD_MAX_DAYS: '120' })).toBe(120);
    expect(heldMaxDays({ HELD_MAX_DAYS: ' 30 ' })).toBe(30);
    expect(heldMaxDays({ HELD_MAX_DAYS: 120 })).toBeNull(); // a Worker variable is text; anything else is not the setting
  });

  it('a hold is past it only when older than that many days, and never while it is empty', () => {
    const now = Date.now();
    expect(holdExpired(heldAgeDays(isoDaysAgo(30.5, now), now), 30)).toBe(true);
    expect(holdExpired(heldAgeDays(isoDaysAgo(29.5, now), now), 30)).toBe(false);
    expect(holdExpired(heldAgeDays(isoDaysAgo(5000, now), now), null)).toBe(false);
    expect(holdExpired(heldAgeDays(isoDaysAgo(5000, now), now))).toBe(false);
    expect(heldAgeDays(null)).toBe(0);
    expect(heldAgeDays('not a time')).toBe(0);
  });
});

describe('the longest hold: what it stops (#5272)', () => {
  it('takes a seller off sale once their oldest held sale is past it, and only then', async () => {
    await clearHeld();
    const rows = [{ seller_id: seller.sellerId, price_cents: 1000, template_id: 'hsh-t' }];
    const on = (extra) => notOnSaleTemplateIds(env.DB, rows, { HELD_SALES_ENABLED: 'true', ...extra }).then((set) => [...set]);
    await addHeld('hsh-old', seller.sellerId, 980, isoDaysAgo(31));
    await addHeld('hsh-new', seller.sellerId, 980, isoDaysAgo(1));
    expect(await on({})).toEqual([]); // no longest hold: on sale however old
    expect(await on({ HELD_MAX_DAYS: '60' })).toEqual([]); // not past it yet
    expect(await on({ HELD_MAX_DAYS: '30' })).toEqual(['hsh-t']);
    expect(await canTakeHeldSale(env.DB, seller.sellerId, 100)).toBe(true);
    expect(await canTakeHeldSale(env.DB, seller.sellerId, 100, 60)).toBe(true);
    expect(await canTakeHeldSale(env.DB, seller.sellerId, 100, 30)).toBe(false);
    // What the seller's own Payouts read carries.
    const totals = await heldTotalsFor(env.DB, seller.sellerId);
    expect(heldSellingStopped(totals, 30)).toBe(true);
    expect(heldSellingStopped(totals, 60)).toBe(false);
    expect(heldSellingStopped(totals, null)).toBe(false);
    expect(heldSellingStopped({ heldCount: 0, heldCents: 0, oldestAt: null }, 30)).toBe(false);
    expect(heldSellingStopped({ heldCount: HELD_CAP_SALES, heldCents: 100, oldestAt: isoDaysAgo(0) }, null)).toBe(true);
    expect(heldSellingStopped({ heldCount: 1, heldCents: HELD_CAP_CENTS, oldestAt: isoDaysAgo(0) }, null)).toBe(true);
    // The old sale is paid or taken back: only the new one is held, and they sell again.
    await env.DB.prepare("UPDATE held_seller_shares SET state = 'voided' WHERE purchase_id = 'hsh-old'").run();
    expect(await on({ HELD_MAX_DAYS: '30' })).toEqual([]);
    expect(await canTakeHeldSale(env.DB, seller.sellerId, 100, 30)).toBe(true);
  });

  it('refuses a purchase from a seller past it, with the sentence, and asks Stripe for nothing', async () => {
    await clearHeld();
    const { instanceId } = await product('refuse');
    const buyer = await signupBuilder('hsh-buyer');
    await addHeld('hsh-old-2', seller.sellerId, 980, isoDaysAgo(45));
    const refused = await buy(instanceId, buyer, { HELD_MAX_DAYS: '30' });
    expect(refused.res.response.status).toBe(403);
    expect(refused.res.body).toMatchObject({ code: 'held_cap_reached', error: 'This seller has reached the most they can sell before setting up payouts.' });
    expect(refused.sent).toBe(false);
    // The same seller and sale with the setting empty: sold as a held sale.
    const sold = await buy(instanceId, buyer, {});
    expect(sold.res.response.status, JSON.stringify(sold.res.body)).toBe(200);
    expect(sold.sent).toBe(true);
  });

  it('tells the price step the truth: a seller still setting up is on sale with held sales on, and not once something has stopped them', async () => {
    await clearHeld();
    const read = async (vars) => {
      Object.assign(env, { PAYOUTS_REQUIRED_TO_CHARGE: 'true' }, vars);
      try { return (await api('/sellers/me/payouts', seller.session())).body.payoutsNeededToCharge; } finally { for (const key of ['PAYOUTS_REQUIRED_TO_CHARGE', ...Object.keys(vars)]) delete env[key]; env.PAYOUTS_REQUIRED_TO_CHARGE = 'false'; }
    };
    expect(await read({})).toBe(true); // held sales off: saved, not on sale yet (#5160)
    expect(await read({ HELD_SALES_ENABLED: 'true' })).toBe(false); // on sale, the share is held
    await addHeld('hsh-note-1', seller.sellerId, 500, isoDaysAgo(45));
    expect(await read({ HELD_SALES_ENABLED: 'true' })).toBe(false);
    expect(await read({ HELD_SALES_ENABLED: 'true', HELD_MAX_DAYS: '30' })).toBe(true); // past the longest hold: off sale again
    await clearHeld();
    await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'action_needed' WHERE seller_id = ?").bind(seller.sellerId).run();
    expect(await read({ HELD_SALES_ENABLED: 'true' })).toBe(true); // stopped by Stripe
    await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'not_started' WHERE seller_id = ?").bind(seller.sellerId).run();
    await env.DB.prepare('INSERT INTO held_returned_sellers (seller_id) VALUES (?)').bind(seller.sellerId).run();
    expect(await read({ HELD_SALES_ENABLED: 'true' })).toBe(true); // their held sales were returned
    await env.DB.prepare('DELETE FROM held_returned_sellers WHERE seller_id = ?').bind(seller.sellerId).run();
  });

  it('says so on the seller\'s own payouts read', async () => {
    await clearHeld();
    await addHeld('hsh-old-3', seller.sellerId, 1250, isoDaysAgo(45));
    const read = async (vars) => {
      Object.assign(env, vars);
      try { return (await api('/sellers/me/payouts', seller.session())).body.heldWaiting; } finally { for (const key of Object.keys(vars)) delete env[key]; }
    };
    expect(await read({})).toEqual({ count: 1, cents: 1250, stopped: false });
    expect(await read({ HELD_MAX_DAYS: '30' })).toEqual({ count: 1, cents: 1250, stopped: true });
  });
});

describe('the longest hold: the seller is told once (#5272)', () => {
  it('sends one notice when the oldest held sale passes it, in place of the reminder due in the same run, and not again', async () => {
    await clearHeld();
    const before = (await notices()).length;
    const now = Date.now();
    await addHeld('hsh-n1', seller.sellerId, 1250, isoDaysAgo(0, now));
    await addHeld('hsh-n2', seller.sellerId, 500, isoDaysAgo(0, now));
    env.HELD_SALES_ENABLED = 'true';
    env.HELD_MAX_DAYS = '30';
    try {
      expect(await sweepHeldReminders(env, now)).toEqual({ sent: 1, stoppedTold: 0 }); // the first reminder
      expect(await sweepHeldReminders(env, now + 8 * DAY)).toEqual({ sent: 1, stoppedTold: 0 }); // 7 days
      expect(await sweepHeldReminders(env, now + 29 * DAY)).toEqual({ sent: 0, stoppedTold: 0 });
      // Past 30 days: the 30-day reminder is due in the same run, and the one notice that matters is sent.
      expect(await sweepHeldReminders(env, now + 31 * DAY)).toEqual({ sent: 0, stoppedTold: 1 });
      expect(await sweepHeldReminders(env, now + 32 * DAY)).toEqual({ sent: 0, stoppedTold: 0 });
      expect(await sweepHeldReminders(env, now + 61 * DAY)).toEqual({ sent: 1, stoppedTold: 0 }); // 60 days still comes
      const seen = (await notices()).slice(before);
      expect(seen).toHaveLength(4);
      expect(seen[2]).toBe('Your priced products are not on sale. $17.50 from 2 sales has waited more than 30 days. Set up payouts to receive it and sell again.');
      expect(seen[2]).toBe(heldStoppedMessage(1750, 2, 30));
      expect(seen[2]).not.toMatch(/\bitem\b|Stripe/i);
    } finally {
      delete env.HELD_SALES_ENABLED;
      delete env.HELD_MAX_DAYS;
    }
  });

  it('sends it again for a later run of held sales, and never with the setting empty', async () => {
    await clearHeld();
    const before = (await notices()).length;
    const now = Date.now();
    await addHeld('hsh-n3', seller.sellerId, 300, isoDaysAgo(200, now));
    env.HELD_SALES_ENABLED = 'true';
    try {
      expect((await sweepHeldReminders(env, now)).stoppedTold).toBe(0); // no longest hold
      env.HELD_MAX_DAYS = '120';
      expect((await sweepHeldReminders(env, now)).stoppedTold).toBe(1);
      expect((await sweepHeldReminders(env, now)).stoppedTold).toBe(0);
      expect((await notices()).slice(before).at(-1)).toBe('Your priced products are not on sale. $3.00 from 1 sale has waited more than 120 days. Set up payouts to receive it and sell again.');
    } finally {
      delete env.HELD_SALES_ENABLED;
      delete env.HELD_MAX_DAYS;
    }
  });
});

describe('the owner\'s list of money held for sellers (#5272)', () => {
  const list = (who) => api('/auth/admin-held-sales', who ? who.session() : {});

  it('is for a full admin only', async () => {
    expect((await list(null)).response.status).toBe(401);
    expect((await list(seller)).response.status).toBe(403);
    expect((await list(admin)).response.status).toBe(200);
  });

  it('says nothing is held, with the rules as the server has them, while the switch is off', async () => {
    await clearHeld();
    const { heldSales } = (await list(admin)).body;
    expect(heldSales).toEqual({
      enabled: false, capCents: HELD_CAP_CENTS, capSales: HELD_CAP_SALES, maxDays: null, totals: { sellers: 0, sales: 0, cents: 0 }, shown: 0, sellers: [],
    });
  });

  it('lists each seller with money held, oldest first, with their orders and what has stopped them', async () => {
    await clearHeld();
    const { instanceId } = await product('listed');
    const buyer = await signupBuilder('hsh-buyer-list');
    const sold = await buy(instanceId, buyer, {});
    expect(sold.res.response.status).toBe(200);
    // One real order of the seller's, held 40 days ago; two more held rows; another seller at the dollar cap, newer.
    await env.DB.prepare(`
      INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, buyer_user_id, buyer_label, unit_price_cents, quantity,
        total_cents, commission_cents, builder_share_cents, platform_share_cents, product_name, tax_cents, seller_id)
      VALUES ('hsh-order-1', ?, 'hsh-template-listed', ?, NULL, 'someone', 1000, 1, 1000, 20, 10, 10, 'Thing listed', 65, ?)
    `).bind(instanceId, builderId, seller.sellerId).run();
    await addHeld('hsh-order-1', seller.sellerId, 980, isoDaysAgo(40));
    await addHeld('hsh-order-2', seller.sellerId, 490, isoDaysAgo(3));
    await addHeld('hsh-other-1', other.sellerId, HELD_CAP_CENTS, isoDaysAgo(10));
    await addHeld('hsh-other-paid', other.sellerId, 700, isoDaysAgo(90));
    await env.DB.prepare("UPDATE held_seller_shares SET state = 'transferred' WHERE purchase_id = 'hsh-other-paid'").run(); // not held any more: not listed
    // #5668: Stripe has refused the late Transfer of one of the first seller's sales seven times.
    await env.DB.prepare("UPDATE held_seller_shares SET transfer_attempts = 7 WHERE purchase_id = 'hsh-order-2'").run();

    env.HELD_SALES_ENABLED = 'true';
    env.HELD_MAX_DAYS = '30';
    let heldSales;
    try { heldSales = (await list(admin)).body.heldSales; } finally { delete env.HELD_SALES_ENABLED; delete env.HELD_MAX_DAYS; }
    expect(heldSales).toMatchObject({ enabled: true, maxDays: 30, totals: { sellers: 2, sales: 3, cents: 980 + 490 + HELD_CAP_CENTS }, shown: 2 });
    expect(heldSales.sellers.map((s) => s.sellerId)).toEqual([seller.sellerId, other.sellerId]);
    const [first, second] = heldSales.sellers;
    expect(first).toMatchObject({ payoutStatus: 'not_started', heldCount: 2, heldCents: 1470, oldestAgeDays: 40, atCap: false, pastLongestHold: true });
    expect(first).toMatchObject({ refusedSales: 1, mostRefusals: 7, refusalsSlowed: true });
    expect(first.sellerName).toBeTruthy();
    expect(first.orders).toEqual([
      { purchaseId: 'hsh-order-1', productName: 'Thing listed', shareCents: 980, paidCents: 1065, heldAt: first.oldestHeldAt },
      { purchaseId: 'hsh-order-2', productName: null, shareCents: 490, paidCents: null, heldAt: first.orders[1].heldAt },
    ]);
    expect(second).toMatchObject({ heldCount: 1, heldCents: HELD_CAP_CENTS, oldestAgeDays: 10, atCap: true, pastLongestHold: false, refusedSales: 0, mostRefusals: 0, refusalsSlowed: false });
    // Nothing personal about a buyer or a seller's email is in it.
    expect(JSON.stringify(heldSales)).not.toMatch(/@|email|buyer/i);
    // With the setting empty the same rows are past nothing.
    const plain = (await list(admin)).body.heldSales;
    expect(plain.maxDays).toBeNull();
    expect(plain.sellers.every((s) => s.pastLongestHold === false)).toBe(true);
  });
});
