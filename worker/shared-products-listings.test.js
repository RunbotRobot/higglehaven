// #2747 (sub-issue of #2745's shared-products redesign): POST /api/catalog/
// listings -- lets a seller attach their own listing to a product someone
// else originally uploaded, using the `products` table + catalog_templates.
// product_id groundwork #2746 shipped. See worker/shared-products-schema.
// test.js for the schema itself.
import {
  applyD1Migrations, env,
} from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function createProduct(overrides = {}) {
  const productId = overrides.productId ?? `listings-fixture-product-${crypto.randomUUID()}`;
  const modelUrl = overrides.modelUrl ?? '/uploads/models/shared-lamp.glb';
  // #2946: POST /api/catalog/listings now calls assertUploadedModelExists
  // on the product's own model_url before attaching a new listing to it
  // -- same real-R2-object requirement the sibling single-item create
  // already has (worker/worker-api.test.js's own `env.MODELS.put` is the
  // precedent for seeding this directly rather than going through the
  // real upload endpoint for every fixture call).
  if (modelUrl?.startsWith('/uploads/') && !overrides.skipModelSeed) {
    await env.MODELS.put(decodeURIComponent(modelUrl.slice('/uploads/'.length)), new Uint8Array([1]));
  }
  await env.DB.prepare(`
    INSERT INTO products (product_id, name, category, subcategory, color, width_m, depth_m, height_m, model_url, original_seller_id, flagged_hidden_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    productId,
    overrides.name ?? 'Shared Lamp',
    overrides.category ?? 'lighting',
    overrides.subcategory ?? 'table lamp',
    overrides.color ?? '#ddeeff',
    overrides.width ?? 0.3, overrides.depth ?? 0.3, overrides.height ?? 1.1,
    modelUrl,
    overrides.originalSellerId ?? null,
    overrides.flaggedHiddenAt ?? null,
  ).run();
  return productId;
}

describe('POST /api/catalog/listings (#2747)', () => {
  it('requires a session', async () => {
    const productId = await createProduct();
    const anon = await api('/catalog/listings', {
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 500 }),
    });
    expect(anon.response.status).toBe(401);
  });

  it('requires productId', async () => {
    const seller = await signupSeller('listings-missing-product-id');
    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ priceCents: 500 }),
    }));
    expect(result.response.status).toBe(400);
  });

  it('requires priceCents', async () => {
    const seller = await signupSeller('listings-missing-price');
    const productId = await createProduct();
    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId }),
    }));
    expect(result.response.status).toBe(400);
  });

  it('404s when productId does not reference an existing product', async () => {
    const seller = await signupSeller('listings-no-such-product');
    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId: 'no-such-product', priceCents: 500 }),
    }));
    expect(result.response.status).toBe(404);
  });

  it('refuses to attach a new listing to a product an admin has already hidden', async () => {
    const seller = await signupSeller('listings-hidden-product');
    const productId = await createProduct({ flaggedHiddenAt: '2026-10-25T00:00:00.000Z' });
    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 500 }),
    }));
    expect(result.response.status).toBe(400);
    expect(result.body.error).toMatch(/temporarily unavailable pending review/);
  });

  // #2946: the product's model_url is its own permanent reference that
  // selectModelUrlReferencesChunked (worker/lib/models.js) now also
  // checks, but this endpoint itself still needs its own guard against
  // attaching a brand-new, purchasable listing to a model that's already
  // gone from R2 (e.g. every catalog_templates listing that used to
  // reference it was deleted, the cleanup cron swept it, and now this
  // productId -- still valid, since products rows are never deleted --
  // gets reused for a fresh listing attach).
  it('refuses to attach a new listing when the product\'s model no longer exists in R2', async () => {
    const seller = await signupSeller('listings-missing-model');
    const productId = await createProduct({ modelUrl: '/uploads/models/never-uploaded.glb', skipModelSeed: true });
    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 500 }),
    }));
    expect(result.response.status).toBe(400);
    expect(result.body.error).toMatch(/does not reference an existing uploaded model/);

    const rows = await env.DB.prepare('SELECT COUNT(*) AS count FROM catalog_templates WHERE product_id = ?')
      .bind(productId).all();
    expect(rows.results[0].count).toBe(0);
  });

  it('creates a listing with every shared field copied from the product, and the caller as its seller', async () => {
    const seller = await signupSeller('listings-happy-path');
    const productId = await createProduct({
      name: 'Shared Lamp Deluxe', category: 'lighting', subcategory: 'floor lamp',
      color: '#112233', width: 0.4, depth: 0.4, height: 1.6, modelUrl: '/uploads/models/deluxe-lamp.glb',
    });

    const result = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 2500, stockQuantity: 10 }),
    }));

    expect(result.response.status).toBe(201);
    const { template } = result.body;
    expect(template.templateId).toBeTruthy();
    expect(template.templateId).not.toBe(productId); // a fresh listing id, not reusing the product's own id
    expect(template).toMatchObject({
      name: 'Shared Lamp Deluxe',
      category: 'lighting',
      subcategory: 'floor lamp',
      color: '#112233',
      dimensions: { width: 0.4, depth: 0.4, height: 1.6 },
      modelUrl: '/uploads/models/deluxe-lamp.glb',
      sellerId: seller.sellerId,
      priceCents: 2500,
      stockQuantity: 10,
    });

    // The listing is visible through the ordinary GET /api/catalog/:templateId
    // path too, with no special-casing needed -- confirms templateFromRow's
    // explicit-object shape really does carry every copied field through.
    const fetched = await api(`/catalog/${template.templateId}`);
    expect(fetched.response.status).toBe(200);
    expect(fetched.body.template).toEqual(template);
  });

  it('lets two different sellers each attach their own listing to the same product', async () => {
    const sellerA = await signupSeller('listings-multi-seller-a');
    const sellerB = await signupSeller('listings-multi-seller-b');
    const productId = await createProduct({ name: 'Popular Chair' });

    const listingA = await api('/catalog/listings', sellerA.session({
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 1000 }),
    }));
    const listingB = await api('/catalog/listings', sellerB.session({
      method: 'POST',
      body: JSON.stringify({ productId, priceCents: 1200 }),
    }));

    expect(listingA.response.status).toBe(201);
    expect(listingB.response.status).toBe(201);
    expect(listingA.body.template.templateId).not.toBe(listingB.body.template.templateId);
    expect(listingA.body.template.sellerId).toBe(sellerA.sellerId);
    expect(listingB.body.template.sellerId).toBe(sellerB.sellerId);
    expect(listingA.body.template.priceCents).toBe(1000);
    expect(listingB.body.template.priceCents).toBe(1200);

    const rows = await env.DB.prepare('SELECT template_id, product_id FROM catalog_templates WHERE product_id = ? ORDER BY template_id')
      .bind(productId).all();
    expect(rows.results).toHaveLength(2);
    expect(rows.results.every((row) => row.product_id === productId)).toBe(true);
  });

  // #2789: this endpoint is always session-seller-authenticated, unlike the
  // sibling single-item POST /api/catalog's deliberately-unlimited
  // unauthenticated-fixture path -- so it had no excuse to go without the
  // same per-seller checkRateLimit every other authenticated mutation in
  // this file already has (catalog-patch/catalog-delete/catalog-thumbnail).
  it('rate-limits repeated listing attachments from the same seller', async () => {
    const seller = await signupSeller('listings-rate-limit');
    for (let i = 0; i < 20; i++) {
      const productId = await createProduct({ name: `Rate Limit Product ${i}` });
      const attempt = await api('/catalog/listings', seller.session({
        method: 'POST',
        body: JSON.stringify({ productId, priceCents: 500 }),
      }));
      expect(attempt.response.status).not.toBe(429);
    }
    const extraProductId = await createProduct({ name: 'One Too Many' });
    const limited = await api('/catalog/listings', seller.session({
      method: 'POST',
      body: JSON.stringify({ productId: extraProductId, priceCents: 500 }),
    }));
    expect(limited.response.status).toBe(429);
  });
});

// #5894: an attached physical listing states its own shipping while shipping costs are on, and nothing of another seller's comes with it.
describe('Sell this too: the listing states its own shipping (#5894)', () => {
  const attach = (seller, productId, extra = {}) => api('/catalog/listings', seller.session({ method: 'POST', body: JSON.stringify({ productId, priceCents: 500, ...extra }) }));
  const on = () => { env.SHIPPING_COSTS_ENABLED = 'true'; };
  const off = () => { env.SHIPPING_COSTS_ENABLED = 'false'; };

  it('refuses a physical listing that states no amount while shipping costs are on, and names the places', async () => {
    const seller = await signupSeller('attach-ship-missing');
    const productId = await createProduct();
    on();
    try {
      const result = await attach(seller, productId);
      expect(result.response.status).toBe(400);
      expect(result.body.error).toMatch(/^Say what shipping costs to .+ \(enter 0 for free shipping\)\.$/);
    } finally { off(); }
  });

  it('stores the stated zones and amounts on the listing, an explicit 0 included, and the product row stays free of them', async () => {
    const seller = await signupSeller('attach-ship-stated');
    const productId = await createProduct();
    on();
    try {
      const zonesProbe = await attach(seller, productId);
      const names = zonesProbe.body.error.match(/costs to (.*) \(enter/)[1].split(', ');
      expect(names.length).toBeGreaterThan(0);
      const { SHIPPING_ZONES } = await import('../shared/shipping-zones.js');
      const costs = Object.fromEntries(SHIPPING_ZONES.map((zone, index) => [zone.id, index * 100])); // the first is a stated 0
      const result = await attach(seller, productId, { shipping: { shippingZoneCosts: costs, notAKey: 'ignored' } });
      expect(result.response.status, JSON.stringify(result.body)).toBe(201);
      expect(result.body.template.metadata.shippingZoneCosts).toEqual(costs);
      expect(result.body.template.metadata.notAKey).toBeUndefined();
      const product = await env.DB.prepare('SELECT metadata_json FROM products WHERE product_id = ?').bind(productId).first();
      expect(JSON.parse(product.metadata_json || '{}').shippingZoneCosts).toBeUndefined();
    } finally { off(); }
  });

  it('refuses a bad amount with the shipping rules\' own sentence', async () => {
    const seller = await signupSeller('attach-ship-bad');
    const productId = await createProduct();
    on();
    try {
      const result = await attach(seller, productId, { shipping: { shippingZoneCosts: { us: -5 } } });
      expect(result.response.status).toBe(400);
    } finally { off(); }
  });

  it('asks for nothing while shipping costs are off, and for a digital good never', async () => {
    const seller = await signupSeller('attach-ship-off');
    const productId = await createProduct();
    expect((await attach(seller, productId)).response.status).toBe(201);
    const avatarSeller = await signupSeller('attach-ship-avatar');
    const avatarId = await createProduct({ category: 'avatar' });
    on();
    try {
      expect((await attach(avatarSeller, avatarId)).response.status).toBe(201);
    } finally { off(); }
  });
});
