// #5286 slice 1: a product's photos. Only the product's own seller adds, removes or reorders them; at most eight; the
// type is checked by its real signature; anyone who can see the product can list them; deleting the product takes them.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, glbFile, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

function dataUrl(type, bytes) {
  return `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`;
}
let counter = 0;
function jpeg() {
  counter += 1;
  return dataUrl('image/jpeg', [0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, counter]);
}

async function makeProduct(seller, templateId) {
  const form = new FormData();
  form.set('file', glbFile({ json: `{"productPhotos":"${templateId}"}` }));
  const uploaded = await (await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form })).json();
  const made = await api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({
      templateId, sellerId: seller.sellerId, name: `Photos ${templateId}`, color: '#123456',
      dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 0, modelUrl: uploaded.modelUrl, modelSizeBytes: uploaded.sizeBytes,
    }),
  }));
  expect(made.response.status).toBe(201);
}

const add = (seller, id, imageDataUrl) => api(`/catalog/${id}/photos`, seller.session({ method: 'POST', body: JSON.stringify({ imageDataUrl }) }));

describe('product photos (#5286)', () => {
  it('lets the seller add, list in order, reorder and remove photos, and anyone list them', async () => {
    const seller = await signupSeller('pp-owner');
    await makeProduct(seller, 'pp-a');
    const first = await add(seller, 'pp-a', jpeg());
    const second = await add(seller, 'pp-a', jpeg());
    expect(first.response.status).toBe(201);
    expect(first.body.photo.imageUrl).toMatch(/^\/uploads\/photos\/[0-9a-f]{64}\.jpg$/);
    expect([first.body.photo.position, second.body.photo.position]).toEqual([0, 1]);
    const stored = await SELF.fetch(`https://higglehaven.test${first.body.photo.imageUrl}`);
    expect(stored.status).toBe(200);
    expect(stored.headers.get('content-type')).toBe('image/jpeg');

    const listed = await api('/catalog/pp-a/photos');
    expect(listed.body.photos.map((p) => p.photoId)).toEqual([first.body.photo.photoId, second.body.photo.photoId]);

    const reordered = await api('/catalog/pp-a/photos', seller.session({ method: 'PUT', body: JSON.stringify({ order: [second.body.photo.photoId, first.body.photo.photoId] }) }));
    expect(reordered.response.status).toBe(200);
    expect((await api('/catalog/pp-a/photos')).body.photos[0].photoId).toBe(second.body.photo.photoId);

    const bad = await api('/catalog/pp-a/photos', seller.session({ method: 'PUT', body: JSON.stringify({ order: [second.body.photo.photoId] }) }));
    expect(bad.response.status).toBe(400);

    const removed = await api(`/catalog/pp-a/photos/${first.body.photo.photoId}`, seller.session({ method: 'DELETE' }));
    expect(removed.response.status).toBe(200);
    expect((await api('/catalog/pp-a/photos')).body.photos).toHaveLength(1);
  });

  it('refuses anyone but the product\'s seller, and a signed-out request', async () => {
    const seller = await signupSeller('pp-own2');
    const other = await signupSeller('pp-other');
    await makeProduct(seller, 'pp-b');
    expect((await add(other, 'pp-b', jpeg())).response.status).toBe(403);
    expect((await api('/catalog/pp-b/photos', { method: 'POST', body: JSON.stringify({ imageDataUrl: jpeg() }) })).response.status).toBeGreaterThanOrEqual(401);
    const mine = await add(seller, 'pp-b', jpeg());
    expect((await api(`/catalog/pp-b/photos/${mine.body.photo.photoId}`, other.session({ method: 'DELETE' }))).response.status).toBe(403);
    expect((await api('/catalog/pp-b/photos', other.session({ method: 'PUT', body: JSON.stringify({ order: [mine.body.photo.photoId] }) }))).response.status).toBe(403);
  });

  it('checks the real image signature, the size and the type', async () => {
    const seller = await signupSeller('pp-checks');
    await makeProduct(seller, 'pp-c');
    expect((await add(seller, 'pp-c', dataUrl('image/jpeg', [0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).response.status).toBe(400);
    expect((await add(seller, 'pp-c', 'data:image/gif;base64,R0lGODlh')).response.status).toBe(400);
    expect((await add(seller, 'pp-c', 'not a data url')).response.status).toBe(400);
    const big = `data:image/jpeg;base64,${btoa('\xff\xd8\xff' + 'a'.repeat(601 * 1024))}`;
    expect((await add(seller, 'pp-c', big)).response.status).toBe(413);
    const png = dataUrl('image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect((await add(seller, 'pp-c', png)).response.status).toBe(201);
    expect((await api('/catalog/pp-c/photos')).body.photos).toHaveLength(1);
  });

  it('allows at most eight photos and says so', async () => {
    const seller = await signupSeller('pp-cap');
    await makeProduct(seller, 'pp-d');
    for (let i = 0; i < 8; i++) expect((await add(seller, 'pp-d', jpeg())).response.status).toBe(201);
    const ninth = await add(seller, 'pp-d', jpeg());
    expect(ninth.response.status).toBe(409);
    expect(ninth.body.error).toBe('A product can have at most 8 photos. Remove one to add another.');
  });

  it('answers 404 for a product that does not exist and removes photos with a deleted product', async () => {
    const seller = await signupSeller('pp-del');
    expect((await api('/catalog/pp-nope/photos')).response.status).toBe(404);
    await makeProduct(seller, 'pp-e');
    await add(seller, 'pp-e', jpeg());
    const gone = await api('/catalog/pp-e', seller.session({ method: 'DELETE' }));
    expect(gone.response.status).toBe(200);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM product_photos WHERE template_id = 'pp-e'").first();
    expect(left.n).toBe(0);
  });

  it('hides the photo list of a delisted product and of a suspended or closed seller, and brings it back when the suspension lifts (#5286)', async () => {
    const seller = await signupSeller('pp-hidden');
    await makeProduct(seller, 'pp-f');
    await add(seller, 'pp-f', jpeg());
    expect((await api('/catalog/pp-f/photos')).body.photos).toHaveLength(1);

    const user = await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(seller.email).first();
    await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES ('pp-susp', ?, ?, 'test', '2999-01-01T00:00:00.000Z')").bind(user.user_id, user.user_id).run();
    expect((await api('/catalog/pp-f/photos')).response.status).toBe(404);
    await env.DB.prepare("UPDATE account_suspensions SET lifted_at = '2026-01-01T00:00:00.000Z' WHERE suspension_id = 'pp-susp'").run();
    expect((await api('/catalog/pp-f/photos')).body.photos).toHaveLength(1);

    await env.DB.prepare("UPDATE catalog_templates SET delisted_at = '2026-01-01T00:00:00.000Z' WHERE template_id = 'pp-f'").run();
    expect((await api('/catalog/pp-f/photos')).response.status).toBe(404);
    await env.DB.prepare("UPDATE catalog_templates SET delisted_at = NULL WHERE template_id = 'pp-f'").run();
    expect((await api('/catalog/pp-f/photos')).body.photos).toHaveLength(1);

    await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(seller.sellerId, user.user_id).run();
    expect((await api('/catalog/pp-f/photos')).response.status).toBe(404);
    await env.DB.prepare('DELETE FROM closed_sellers WHERE seller_id = ?').bind(seller.sellerId).run();
    expect((await api('/catalog/pp-f/photos')).body.photos).toHaveLength(1);
  });
});
