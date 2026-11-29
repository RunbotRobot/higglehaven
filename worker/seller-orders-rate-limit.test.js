// #4751: a seller's two reads of their own orders (the Orders leaf, ?mine=seller, and a product's Sales panel,
// ?templateId=) carry each buyer's shipping address, so they are rate-limited like the buyer's own list
// (purchases-mine), on one bucket per seller.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('seller order reads are rate-limited (#4751)', () => {
  it('answers 429 on both reads once the seller bucket is full, and not before', async () => {
    const seller = await signupSeller('orders-rate-limit');
    const templateId = `orders-rate-${crypto.randomUUID()}`;
    const created = await api('/catalog', seller.session({
      method: 'POST',
      body: JSON.stringify({ templateId, name: 'Rate Crate', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 500 }),
    }));
    expect(created.response.status).toBe(201);
    await env.DB.prepare('UPDATE catalog_templates SET seller_id = ? WHERE template_id = ?').bind(seller.sellerId, templateId).run();

    expect((await api('/purchases?mine=seller', seller.session())).response.status).toBe(200);
    expect((await api(`/purchases?templateId=${templateId}`, seller.session())).response.status).toBe(200);

    const bucketKey = `purchases-seller:${seller.sellerId}`;
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 120 }, () => env.DB
      .prepare('INSERT INTO rate_limit_events (bucket_key, created_at) VALUES (?, ?)').bind(bucketKey, now)));

    expect((await api('/purchases?mine=seller', seller.session())).response.status).toBe(429);
    expect((await api(`/purchases?templateId=${templateId}`, seller.session())).response.status).toBe(429);
  });
});
