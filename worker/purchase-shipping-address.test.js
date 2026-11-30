import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin, signupBuilder, signupSeller, grantAdminTo, glbFile, TEST_SHIPPING_ADDRESS } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';

// #4599 (shipping, 2/8; owner decision 2026-11-27, option B): a shipped product is bought with an address. The server
// refuses a purchase with none, or an incomplete one, or one to a country the seller does not send to, all before any
// card is touched; the order keeps its own copy; digital goods never ask. Admin no-card path here (the card path's
// metadata is checked below with Stripe mocked).
let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('shipaddr-admin')).session;
});

async function setup(tag, { category = 'furniture', metadata, withModel } = {}) {
  let modelUrl;
  if (withModel) {
    const form = new FormData();
    form.set('file', glbFile());
    modelUrl = (await (await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form })).json()).modelUrl;
  }
  const seller = await signupBuilder(`shipaddr-seller-${tag}`);
  const landletId = `shipaddr-landlet-${tag}`;
  expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
  expect((await api(`/landlets/${landletId}/claim`, seller.session({ method: 'POST' }))).response.status).toBe(200);
  const templateId = `shipaddr-template-${tag}`;
  const created = await api('/catalog', { method: 'POST', body: JSON.stringify({
    templateId, name: `Thing ${tag}`, category, color: '#654321', dimensions: { width: 1, depth: 1, height: 2 }, priceCents: 500, ...(metadata ? { metadata } : {}), ...(modelUrl ? { modelUrl } : {}),
  }) });
  expect(created.response.status, JSON.stringify(created.body)).toBe(201);
  const instanceId = `shipaddr-instance-${tag}`;
  expect((await api('/instances', seller.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
  await grantAdminTo(seller);
  return { seller, instanceId, templateId };
}
const buy = (instanceId, buyer, body) => api(`/instances/${instanceId}/purchase`, buyer.session({ method: 'POST', body: JSON.stringify(body) }));
const orders = async (templateId) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM purchases WHERE template_id = ?').bind(templateId).first()).n;

describe('a shipped product is bought with an address (#4599)', () => {
  it('refuses a purchase with no address, saying why and that nothing was charged, and writes nothing', async () => {
    const { seller, instanceId, templateId } = await setup('none');
    const refused = await buy(instanceId, seller, { shippingAddress: null });
    expect(refused.response.status).toBe(400);
    expect(refused.body.code).toBe('shipping_address_required');
    expect(refused.body.error).toContain('not charged');
    expect(await orders(templateId)).toBe(0);
  });

  it('refuses an incomplete or unknown address with the missing line named', async () => {
    const { seller, instanceId, templateId } = await setup('bad');
    const attempt = (change) => buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, ...change } });
    for (const [change, words] of [
      [{ name: '' }, 'name'], [{ line1: '  ' }, 'street'], [{ city: '' }, 'city'], [{ postalCode: '' }, 'postal'],
      [{ region: '' }, 'state'], [{ country: '' }, 'country'], [{ country: 'ZZ' }, 'country from the list'],
      [{ line1: 'x'.repeat(81) }, 'Shorten'],
    ]) {
      const refused = await attempt(change);
      expect(refused.response.status, JSON.stringify(change)).toBe(400);
      expect(refused.body.code).toBe('shipping_address_invalid');
      expect(refused.body.error).toContain(words);
    }
    expect(await orders(templateId)).toBe(0);
  });

  it('keeps the address on the order as its own copy, cleaned, and shows it to the buyer in My purchases', async () => {
    const { seller, instanceId, templateId } = await setup('keep');
    const bought = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, name: '  Ada   Lovelace ', country: 'us', line2: 'Apt 4' } });
    expect(bought.response.status).toBe(201);
    const row = await env.DB.prepare('SELECT shipping_address_json FROM purchases WHERE template_id = ?').bind(templateId).first();
    expect(JSON.parse(row.shipping_address_json)).toEqual({ ...TEST_SHIPPING_ADDRESS, name: 'Ada Lovelace', country: 'US', line2: 'Apt 4' });
    const mine = await api('/purchases/mine', seller.session());
    expect(mine.body.purchases[0].shippingAddress).toMatchObject({ name: 'Ada Lovelace', line1: '1 Test Street', country: 'US' });
    // The order is its own record: nothing done to any saved address later reaches it (there is only this copy).
    const again = await api('/purchases/mine', seller.session());
    expect(again.body.purchases[0].shippingAddress.line2).toBe('Apt 4');
  });

  it('shows the address on the seller\'s own sale list (#4600) and never on the host\'s commission view', async () => {
    const { seller, instanceId, templateId } = await setup('seller-view');
    expect((await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, name: 'Grace Hopper' } })).response.status).toBe(201);
    const sales = await api(`/purchases?templateId=${templateId}`, seller.session());
    expect(sales.response.status).toBe(200);
    expect(sales.body.purchases[0].shippingAddress).toMatchObject({ name: 'Grace Hopper', line1: '1 Test Street', country: 'US' });
    const hosted = await api(`/purchases?builderId=${seller.builderId}`, seller.session());
    expect(hosted.response.status).toBe(200);
    expect(hosted.body.purchases[0]).not.toHaveProperty('shippingAddress');
  });

  it('refuses a country the seller does not send to, before anything is written, and allows the United States', async () => {
    const { seller, instanceId, templateId } = await setup('domestic', { metadata: { domesticOnly: true } });
    const quote = await api(`/instances/${instanceId}/purchase-quote`, seller.session());
    expect(quote.body).toMatchObject({ requiresShippingAddress: true, shippingPlaces: 'United States only' });
    expect(quote.body.shippingCountries).toContain('US');
    expect(quote.body.shippingCountries).not.toContain('FR');
    const refused = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, country: 'FR', region: '' } });
    expect(refused.response.status).toBe(409);
    expect(refused.body.code).toBe('not_shippable_there');
    expect(await orders(templateId)).toBe(0);
    expect((await buy(instanceId, seller, { shippingAddress: TEST_SHIPPING_ADDRESS })).response.status).toBe(201);
  });

  // #4631: after migration 0248 a product's limits are `shippingZones`; the purchase used to read only the old flag.
  it('refuses a buyer outside the zones a product ships to, and allows one inside them', async () => {
    const { seller, instanceId, templateId } = await setup('zones', { metadata: { shippingZones: ['us', 'ca'] } });
    const quote = await api(`/instances/${instanceId}/purchase-quote`, seller.session());
    expect(quote.body.shippingPlaces).toBe('United States and Canada');
    expect(quote.body.shippingCountries).toEqual(expect.arrayContaining(['US', 'CA']));
    expect(quote.body.shippingCountries).not.toContain('FR');
    const refused = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, country: 'FR', region: '' } });
    expect(refused.response.status).toBe(409);
    expect(refused.body.code).toBe('not_shippable_there');
    expect(refused.body.error).toContain('ships to United States and Canada');
    expect(refused.body.error).toContain('not charged');
    expect(await orders(templateId)).toBe(0);
    expect((await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, country: 'CA', region: 'ON', postalCode: 'M5V 2T6' } })).response.status).toBe(201);
  });

  it('asks nothing of a product that ships everywhere: no country list in the quote, no refusal', async () => {
    const { seller, instanceId } = await setup('worldwide');
    const quote = await api(`/instances/${instanceId}/purchase-quote`, seller.session());
    expect(quote.body.shippingCountries).toBeNull();
    expect((await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, country: 'FR', region: '' } })).response.status).toBe(201);
  });

  it('never asks for an address for an avatar or an animation, or a product marked a digital good', async () => {
    for (const [tag, options] of [['avatar', { category: 'avatar' }], ['animation', { category: 'animation' }], ['digital', { metadata: { digitalGoodDisclaimer: 'art-file' }, withModel: true }]]) {
      const { seller, instanceId, templateId } = await setup(`d-${tag}`, options);
      const quote = await api(`/instances/${instanceId}/purchase-quote`, seller.session());
      expect(quote.body.requiresShippingAddress).toBe(false);
      expect((await buy(instanceId, seller, { shippingAddress: null })).response.status).toBe(201);
      const row = await env.DB.prepare('SELECT shipping_address_json FROM purchases WHERE template_id = ?').bind(templateId).first();
      expect(row.shipping_address_json).toBeNull();
    }
  });

  it('stores the no-card purchase of an avatar or animation as a digital good too (#4739), and a plain one as not', async () => {
    for (const [tag, options, expected] of [['avatar', { category: 'avatar' }, 1], ['animation', { category: 'animation' }, 1], ['plain', {}, 0]]) {
      const { seller, instanceId, templateId } = await setup(`flag-${tag}`, options);
      expect((await buy(instanceId, seller, { shippingAddress: tag === 'plain' ? TEST_SHIPPING_ADDRESS : null })).response.status).toBe(201);
      const row = await env.DB.prepare('SELECT is_digital_good FROM purchases WHERE template_id = ?').bind(templateId).first();
      expect(row.is_digital_good).toBe(expected);
    }
  });
});

describe('the card path carries the address from checkout to the order (#4599)', () => {
  it('puts it in the PaymentIntent metadata and writes it from there at finalize', async () => {
    const seller = await signupSeller('shipaddr-card-seller');
    const buyer = await signupAdmin('shipaddr-card-buyer');
    const landletId = 'shipaddr-card-landlet';
    expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
    expect((await api(`/landlets/${landletId}/claim`, buyer.session({ method: 'POST' }))).response.status).toBe(200);
    const templateId = 'shipaddr-card-template';
    expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: 'Card thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500, sellerId: seller.sellerId,
    }) }))).response.status).toBe(201);
    const instanceId = 'shipaddr-card-instance';
    expect((await api('/instances', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
    // The seller is connected for card payments (the same fixture the quote tests use).
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_shipaddr', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(new Date().toISOString(), seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let created = null;
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('stripe.com')) {
        if (url.endsWith('/payment_intents')) created = String(init?.body || '');
        return new Response(JSON.stringify({ id: 'pi_shipaddr', client_secret: 'cs_shipaddr' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    let metadataAddress;
    try {
      const refused = await buy(instanceId, buyer, { shippingAddress: null });
      expect(refused.response.status).toBe(400);
      expect(created).toBeNull(); // refused before any payment was created
      const started = await buy(instanceId, buyer, { shippingAddress: TEST_SHIPPING_ADDRESS });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      expect(created).not.toBeNull();
      metadataAddress = new URLSearchParams(created).get('metadata[shippingAddress]');
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(JSON.parse(metadataAddress)).toEqual(TEST_SHIPPING_ADDRESS);
    // Finalize writes the order from the PaymentIntent's own metadata, address included.
    const buyerBuilder = (await api('/builders/me', buyer.session())).body.builder;
    await finalizeSucceededPaymentIntent(env, {
      id: 'pi_shipaddr', status: 'succeeded',
      metadata: {
        instanceId, templateId, builderId: buyerBuilder.builderId, sellerId: seller.sellerId, quantity: '1', buyerLabel: '', unitPriceCents: '500', totalCents: '500',
        commissionCents: '10', builderShareCents: '5', platformShareCents: '5', isDigitalGood: 'false', buyerBuilderId: buyerBuilder.builderId,
        isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress: metadataAddress,
      },
    });
    const row = await env.DB.prepare('SELECT shipping_address_json FROM purchases WHERE payment_intent_id = ?').bind('pi_shipaddr').first();
    expect(JSON.parse(row.shipping_address_json)).toEqual(TEST_SHIPPING_ADDRESS);
  });
});

describe('an avatar or an animation sold for card money is a digital good (#4739)', () => {
  it('starts the payment as a digital good without the seller having ticked the disclaimer, so its payout is not held for a shipping step', async () => {
    const seller = await signupSeller('digital-card-seller');
    const buyer = await signupAdmin('digital-card-buyer');
    const landletId = 'digital-card-landlet';
    expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
    expect((await api(`/landlets/${landletId}/claim`, buyer.session({ method: 'POST' }))).response.status).toBe(200);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_digital', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(new Date().toISOString(), seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let created = null;
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('stripe.com')) {
        if (url.endsWith('/payment_intents')) created = String(init?.body || '');
        return new Response(JSON.stringify({ id: 'pi_digital', client_secret: 'cs_digital' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    const flags = {};
    try {
      for (const [tag, category] of [['avatar', 'avatar'], ['animation', 'animation'], ['plain', 'furniture']]) {
        const templateId = `digital-card-template-${tag}`;
        expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
          templateId, name: `Digital ${tag}`, category, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500, sellerId: seller.sellerId,
        }) }))).response.status).toBe(201);
        const instanceId = `digital-card-instance-${tag}`;
        expect((await api('/instances', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
        created = null;
        const started = await buy(instanceId, buyer, { shippingAddress: tag === 'plain' ? TEST_SHIPPING_ADDRESS : null });
        expect(started.response.status, JSON.stringify(started.body)).toBe(200);
        flags[tag] = new URLSearchParams(created).get('metadata[isDigitalGood]');
      }
    } finally {
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    expect(flags).toEqual({ avatar: 'true', animation: 'true', plain: 'false' });
  });
});

// #4674: checkout and Settings > Addresses share one rule (shared/address-rules.js), so a postal code or a missing region that
// one refuses the other refuses too, before any payment.
describe('the checkout address is checked like a kept one (#4674)', () => {
  it('refuses a postal code that does not look right for its country, and a Canadian address with no province', async () => {
    const { seller, instanceId, templateId } = await setup('rules');
    const badPostal = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, postalCode: 'abc' } });
    expect(badPostal.response.status).toBe(400);
    expect(badPostal.body.code).toBe('shipping_address_invalid');
    expect(badPostal.body.error).toMatch(/postal code does not look right.*You were not charged/);
    const noProvince = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, region: '', postalCode: 'V6B 1A1', country: 'CA' } });
    expect(noProvince.response.status).toBe(400);
    expect(noProvince.body.error).toMatch(/state or region/);
    expect(await orders(templateId)).toBe(0);
    const good = await buy(instanceId, seller, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, region: 'BC', postalCode: 'V6B 1A1', country: 'CA' } });
    expect(good.response.status).toBe(201);
  });
});

// #4673 (walk of a seller shipping orders): an address is read only by the order's buyer and the seller it was bought
// from. These pin who can not read it.
describe('who can read an order\'s address (#4599, #4673)', () => {
  it('is not in the host\'s commission view, not on another account\'s lists, and not on a seller-less product\'s Sales list for a stranger', async () => {
    const { seller, instanceId, templateId } = await setup('privacy');
    const bought = await buy(instanceId, seller, { shippingAddress: TEST_SHIPPING_ADDRESS });
    expect(bought.response.status).toBe(201);
    const stranger = await signupBuilder('shipaddr-privacy-stranger');
    // A stranger's own orders do not list it.
    const strangerMine = await api('/purchases/mine', stranger.session());
    expect(JSON.stringify(strangerMine.body)).not.toContain('Test Street');
    // The host's commission view (by builderId) never carries the address.
    const hostView = await api(`/purchases?builderId=${seller.builderId}`, seller.session());
    expect(hostView.response.status).toBe(200);
    expect(JSON.stringify(hostView.body)).not.toContain('Test Street');
    // The product's Sales list is the seller's (or an admin's); a stranger gets no address from it, whatever the
    // product's seller state.
    const sales = await api(`/purchases?templateId=${templateId}`, stranger.session());
    expect(JSON.stringify(sales.body)).not.toContain('Test Street');
  });
});

// #4812 (slice 3b): a zone's stored shipping cost is charged, apart from the goods, only while the server switch is on.
describe('a card purchase charges the destination zone\'s shipping cost only while the switch is on (#4812)', () => {
  it('charges goods alone with the switch off, goods plus shipping with it on, takes no fee on shipping, and keeps shipping apart on the order', async () => {
    const seller = await signupSeller('shipcost-card-seller');
    const buyer = await signupAdmin('shipcost-card-buyer');
    const landletId = 'shipcost-card-landlet';
    expect((await api('/landlets', adminSession({ method: 'POST', body: JSON.stringify({ landletId, name: landletId, areaM2: 1000, status: 'greenbelt' }) }))).response.status).toBe(201);
    expect((await api(`/landlets/${landletId}/claim`, buyer.session({ method: 'POST' }))).response.status).toBe(200);
    const templateId = 'shipcost-card-template';
    expect((await api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
      templateId, name: 'Costed thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000, sellerId: seller.sellerId,
      metadata: { shippingZones: ['us', 'ca'], shippingZoneCosts: { us: 500, ca: 1250 } },
    }) }))).response.status).toBe(201);
    const instanceId = 'shipcost-card-instance';
    expect((await api('/instances', buyer.session({ method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId, x: 1, y: 0 }) }))).response.status).toBe(201);
    await env.DB.prepare("UPDATE sellers SET stripe_account_id = 'acct_shipcost', stripe_onboarding_status = 'complete', stripe_updated_at = ? WHERE seller_id = ?")
      .bind(new Date().toISOString(), seller.sellerId).run();
    const originalFetch = globalThis.fetch;
    env.STRIPE_SECRET_KEY = 'test-stripe-key';
    let created = null;
    globalThis.fetch = async (input, init) => {
      const url = String(typeof input === 'string' ? input : input.url);
      if (url.includes('stripe.com')) {
        if (url.endsWith('/payment_intents')) created = new URLSearchParams(String(init?.body || ''));
        return new Response(JSON.stringify({ id: 'pi_shipcost', client_secret: 'cs_shipcost' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    const charge = async (country) => {
      created = null;
      const started = await buy(instanceId, buyer, { shippingAddress: { ...TEST_SHIPPING_ADDRESS, country, ...(country === 'CA' ? { region: 'BC', postalCode: 'V6B 1A1' } : {}) } });
      expect(started.response.status, JSON.stringify(started.body)).toBe(200);
      lastBody = started.body;
      return created;
    };
    let off; let onUs; let onCa; let lastBody; let offBody; let onUsBody;
    try {
      off = await charge('US');
      offBody = lastBody;
      env.SHIPPING_COSTS_ENABLED = 'true';
      onUs = await charge('US');
      onUsBody = lastBody;
      onCa = await charge('CA');
    } finally {
      delete env.SHIPPING_COSTS_ENABLED;
      globalThis.fetch = originalFetch;
      env.STRIPE_SECRET_KEY = undefined;
    }
    // The sheet is told the real charge and how much of it is shipping (what Pay and the summary show).
    expect(offBody).toMatchObject({ chargeCents: 2000, shippingCents: 0 });
    expect(onUsBody).toMatchObject({ chargeCents: 2500, shippingCents: 500 });
    expect(off.get('amount')).toBe('2000');
    expect(off.get('metadata[shippingCents]')).toBe('0');
    expect(onUs.get('amount')).toBe('2500');
    expect(onUs.get('metadata[shippingCents]')).toBe('500');
    expect(onUs.get('metadata[totalCents]')).toBe('2500'); // the one price, shipping included (#4603)
    expect(onCa.get('amount')).toBe('3250');
    // The platform's 2% is on the full amount charged, shipping included (the owner's answer on #4603).
    expect(off.get('application_fee_amount')).toBe('40');
    expect(onUs.get('application_fee_amount')).toBe('50');
    expect(onCa.get('application_fee_amount')).toBe('65');

    const buyerBuilder = (await api('/builders/me', buyer.session())).body.builder;
    await finalizeSucceededPaymentIntent(env, {
      id: 'pi_shipcost', status: 'succeeded',
      metadata: {
        instanceId, templateId, builderId: buyerBuilder.builderId, sellerId: seller.sellerId, quantity: '1', buyerLabel: '', unitPriceCents: '2000', totalCents: '2500',
        shippingCents: '500', commissionCents: '50', builderShareCents: '25', platformShareCents: '25', isDigitalGood: 'false', buyerBuilderId: buyerBuilder.builderId,
        isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress: JSON.stringify(TEST_SHIPPING_ADDRESS),
      },
    });
    const row = await env.DB.prepare('SELECT total_cents, shipping_cents, commission_cents FROM purchases WHERE payment_intent_id = ?').bind('pi_shipcost').first();
    expect(row).toEqual({ total_cents: 2500, shipping_cents: 500, commission_cents: 50 });
    const mine = await api('/purchases/mine', buyer.session());
    expect(mine.body.purchases.find((p) => p.shippingCents === 500)).toBeTruthy();
  });
});
