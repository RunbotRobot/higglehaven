// #5287 (slice 1): GET /auth/admin-products, the admin dashboard's table of every product listing.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller, signupAdmin } from './test-helpers.js';
import { ADMIN_PRODUCTS_LIMIT, sellerStanding } from './lib/admin-products-table.js';

let admin;
let viewer;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('products-table-admin');
  viewer = await signupBuilder('products-table-viewer');
  await env.DB.prepare('UPDATE users SET is_admin_viewer = 1 WHERE email = ?').bind(viewer.email).run();
});

const addTemplate = (id, { name = id, sellerId = null, price = 100 } = {}) => env.DB.prepare(
  "INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id) VALUES (?, ?, '#aaaaaa', 1, 1, 1, ?, ?)",
).bind(id, name, price, sellerId).run();

describe('sellerStanding', () => {
  it('says why a listing has no seller to show', () => {
    expect(sellerStanding({ seller_id: null })).toEqual({ sellerLabel: 'No seller', sellerState: 'none' });
    expect(sellerStanding({ seller_id: 'seller-x' })).toEqual({ sellerLabel: 'seller-x', sellerState: 'no_row' });
    expect(sellerStanding({ seller_id: 'seller-x', seller_user_id: 'u1' })).toEqual({ sellerLabel: 'seller-x', sellerState: 'no_account' });
    expect(sellerStanding({ seller_id: 'seller-x', seller_user_id: 'u1', seller_username: 'ada' })).toEqual({ sellerLabel: 'ada', sellerState: 'account' });
  });
});

describe('GET /auth/admin-products (#5287)', () => {
  it('refuses a signed-out caller and an ordinary person', async () => {
    expect((await api('/auth/admin-products')).response.status).toBe(401);
    const person = await signupBuilder('products-table-person');
    expect((await api('/auth/admin-products', person.session())).response.status).toBe(403);
  });

  it('lists every listing with its seller, placed copies, landlets and orders; a look-only admin may read it too', async () => {
    const seller = await signupSeller('products-table-seller');
    await addTemplate('apt-owned', { name: 'Owned lamp', sellerId: seller.sellerId, price: 500 });
    await addTemplate('apt-orphan', { name: 'Orphan chair', sellerId: 'seller-gone-1' });
    await addTemplate('apt-none', { name: 'Sellerless brick' });
    await env.DB.prepare("INSERT INTO landlets (landlet_id, name) VALUES ('apt-landlet-a', 'A'), ('apt-landlet-b', 'B')").run();
    for (const [id, landlet] of [['apt-i1', 'apt-landlet-a'], ['apt-i2', 'apt-landlet-a'], ['apt-i3', 'apt-landlet-b']]) {
      await env.DB.prepare('INSERT INTO placed_instances (instance_id, landlet_id, template_id, x_m, y_m) VALUES (?, ?, ?, 1, 1)').bind(id, landlet, 'apt-none').run();
    }
    const result = await api('/auth/admin-products', admin.session());
    expect(result.response.status).toBe(200);
    expect(result.body.limit).toBe(ADMIN_PRODUCTS_LIMIT);
    expect(result.body.totalCount).toBe(result.body.products.length);
    const by = (id) => result.body.products.find((p) => p.templateId === id);
    expect(by('apt-owned')).toMatchObject({ name: 'Owned lamp', priceCents: 500, sellerLabel: 'products-table-seller', sellerState: 'account', copiesPlaced: 0, orders: 0 });
    expect(by('apt-orphan')).toMatchObject({ sellerLabel: 'seller-gone-1', sellerState: 'no_row' });
    expect(by('apt-none')).toMatchObject({ sellerLabel: 'No seller', sellerState: 'none', copiesPlaced: 3, landletsPlacedOn: 2 });
    const asViewer = await api('/auth/admin-products', viewer.session());
    expect(asViewer.response.status).toBe(200);
    expect(asViewer.body.products.length).toBe(result.body.products.length);
    expect(JSON.stringify(result.body)).not.toContain('model_url');
  });
});
