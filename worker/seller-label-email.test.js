// #5501: a storefront name is public, so it is never shaped like an email address.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe('storefront name is not an email address (#5501)', () => {
  it('refuses the shape of an address on a rename, and still allows an @ in a shop name', async () => {
    const seller = await signupSeller('seller-label-email');
    const rename = (label) => api(`/sellers/${seller.sellerId}`, seller.session({ method: 'PATCH', body: JSON.stringify({ label }) }));
    for (const bad of ['someone@example.com', 'Shop someone@example.co.uk']) {
      const refused = await rename(bad);
      expect(refused.response.status, bad).toBe(400);
      expect(refused.body.error).toMatch(/cannot be an email address/);
    }
    expect((await rename('Bob@Home Wares')).response.status).toBe(200);
    expect((await rename('Bobs Lamps')).response.status).toBe(200);
  });
});
