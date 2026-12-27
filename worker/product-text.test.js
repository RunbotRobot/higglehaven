// #5258 leaf 1: a seller's description and detail rows are kept with the product, within the limits of
// shared/product-text.js, and cannot carry what the listing rules refuse.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupSeller } from './test-helpers.js';

let seller;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('prodtext-seller');
});

let n = 0;
function create(metadata) {
  n += 1;
  return api('/catalog', seller.session({ method: 'POST', body: JSON.stringify({
    templateId: `prodtext-t${n}`, name: `Described thing ${n}`, color: '#123456', dimensions: { width: 1, depth: 1, height: 1 },
    priceCents: 0, sellerId: seller.sellerId, metadata,
  }) }));
}

describe('a product keeps what its seller wrote about it (#5258)', () => {
  it('stores a trimmed description and detail rows, and returns them', async () => {
    const made = await create({ description: '  Solid oak.\r\nHand finished.  ', specs: [{ label: ' Material ', value: ' oak ' }, { label: 'Voltage', value: '120 V' }] });
    expect(made.response.status).toBe(201);
    const read = await api(`/catalog/${made.body.template.templateId}`);
    expect(read.body.template.metadata.description).toBe('Solid oak.\nHand finished.');
    expect(read.body.template.metadata.specs).toEqual([{ label: 'Material', value: 'oak' }, { label: 'Voltage', value: '120 V' }]);
  });

  it('an empty description and no rows keep nothing', async () => {
    const made = await create({ description: '   ', specs: [] });
    expect(made.response.status).toBe(201);
    const read = await api(`/catalog/${made.body.template.templateId}`);
    expect(read.body.template.metadata.description).toBeUndefined();
    expect(read.body.template.metadata.specs).toBeUndefined();
  });

  it('refuses a description over 2,000 characters, in a sentence that says the limit and the length', async () => {
    const ok = await create({ description: 'x'.repeat(2000) });
    expect(ok.response.status).toBe(201);
    const over = await create({ description: 'x'.repeat(2001) });
    expect(over.response.status).toBe(400);
    expect(over.body.error).toBe('The description can be at most 2,000 characters. This one is 2,001.');
  });

  it('refuses more than twenty rows, an empty label or value, and a label or value that is too long', async () => {
    const rows = (count) => Array.from({ length: count }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));
    expect((await create({ specs: rows(20) })).response.status).toBe(201);
    expect((await create({ specs: rows(21) })).body.error).toBe('A product can have at most 20 detail rows.');
    expect((await create({ specs: [{ label: ' ', value: 'a' }] })).body.error).toBe('Detail row 1 needs a label.');
    expect((await create({ specs: [{ label: 'a', value: '' }] })).body.error).toBe('Detail row 1 needs a value.');
    expect((await create({ specs: [{ label: 'a'.repeat(41), value: 'b' }] })).body.error).toMatch(/at most 40 characters/);
    expect((await create({ specs: [{ label: 'a', value: 'b'.repeat(121) }] })).body.error).toMatch(/at most 120 characters/);
    expect((await create({ specs: 'oak' })).body.error).toBe('The details must be a list of rows.');
    expect((await create({ description: 5 })).body.error).toBe('The description must be text.');
  });

  it('the listing rules apply to what is written there', async () => {
    const bad = await create({ description: 'A real firearm, boxed.' });
    expect(bad.response.status).toBe(400);
    expect(bad.body.error).toMatch(/prohibited-categories/);
    const badRow = await create({ specs: [{ label: 'Kind', value: 'Counterfeit watch' }] });
    expect(badRow.response.status).toBe(400);
  });

  it('a seller edits the description with a metadata save, and the other settings stay', async () => {
    const made = await create({ description: 'First.', noReturns: true });
    const id = made.body.template.templateId;
    const patched = await api(`/catalog/${id}`, seller.session({ method: 'PATCH', body: JSON.stringify({ metadata: { noReturns: true, description: 'Second.' } }) }));
    expect(patched.response.status).toBe(200);
    const read = await api(`/catalog/${id}`);
    expect(read.body.template.metadata).toEqual({ noReturns: true, description: 'Second.' });
    const refused = await api(`/catalog/${id}`, seller.session({ method: 'PATCH', body: JSON.stringify({ metadata: { description: 'y'.repeat(2001) } }) }));
    expect(refused.response.status).toBe(400);
    expect((await api(`/catalog/${id}`)).body.template.metadata.description).toBe('Second.');
  });
  it('deleting the product removes the description and the detail rows with it (nothing is kept beside the row)', async () => {
    const made = await create({ description: 'Solid oak, hand finished.', specs: [{ label: 'Material', value: 'oak' }] });
    const id = made.body.template.templateId;
    expect((await api(`/catalog/${id}`)).body.template.metadata.description).toBe('Solid oak, hand finished.');
    const deleted = await api(`/catalog/${id}`, seller.session({ method: 'DELETE' }));
    expect(deleted.response.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, delisted: false });
    expect(await env.DB.prepare('SELECT 1 FROM catalog_templates WHERE template_id = ?').bind(id).first()).toBeNull();
    expect((await api(`/catalog/${id}`)).response.status).toBe(404);
    // No other table holds the text: search every text column of every table for the sentence. Except `products`, the shared product
    // row that is permanent by design (nothing deletes one; migrations/0153) and was written with the first listing's metadata: it
    // still carries the description. Tracked as #5894; drop the exclusion when that is settled.
    const tables = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'products')").all()).results;
    for (const { name } of tables) {
      const cols = (await env.DB.prepare(`PRAGMA table_info("${name}")`).all()).results.filter((c) => /TEXT|CHAR|CLOB|^$/i.test(c.type));
      for (const { name: col } of cols) {
        const hit = await env.DB.prepare(`SELECT 1 FROM "${name}" WHERE "${col}" LIKE ? LIMIT 1`).bind('%Solid oak, hand finished.%').first();
        expect(hit, `${name}.${col} still holds the description`).toBeNull();
      }
    }
  });
});

describe('what a seller writes stays on their own listing, not on the shared product (#5894)', () => {
  it('keeps the description and shipping off the product, so a second seller does not start with the first one\'s', async () => {
    const made = await create({
      description: 'First seller wording.', specs: [{ label: 'Material', value: 'oak' }], shippingZones: ['us'], shippingZoneCosts: { us: 1200 },
      noReturns: true,
    });
    expect(made.response.status).toBe(201);
    const templateId = made.body.template.templateId;
    // their own listing keeps all of it
    expect((await api(`/catalog/${templateId}`)).body.template.metadata).toMatchObject({ description: 'First seller wording.', shippingZoneCosts: { us: 1200 } });
    // the shared product holds only what describes the thing
    const product = JSON.parse((await env.DB.prepare('SELECT metadata_json FROM products WHERE product_id = ?').bind(templateId).first()).metadata_json);
    for (const key of ['description', 'specs', 'shippingZones', 'shippingZoneCosts']) expect(product[key], key).toBeUndefined();
    expect(product).toMatchObject({ noReturns: true });
    // a second seller attaching starts without the first one's words and amounts
    const second = await signupSeller('prodtext-seller-two');
    const listed = await api('/catalog/listings', second.session({ method: 'POST', body: JSON.stringify({ productId: templateId, priceCents: 500 }) }));
    expect(listed.response.status).toBe(201);
    const metadata = listed.body.template.metadata;
    for (const key of ['description', 'specs', 'shippingZones', 'shippingZoneCosts']) expect(metadata[key], key).toBeUndefined();
    expect(metadata).toMatchObject({ noReturns: true });
    // and a product still carrying another seller's words from before this change is not copied either
    await env.DB.prepare('UPDATE products SET metadata_json = ? WHERE product_id = ?')
      .bind(JSON.stringify({ description: 'old leaked words', shippingZoneCosts: { us: 999 }, noReturns: true }), templateId).run();
    const third = await signupSeller('prodtext-seller-three');
    const again = await api('/catalog/listings', third.session({ method: 'POST', body: JSON.stringify({ productId: templateId, priceCents: 600 }) }));
    expect(again.body.template.metadata.description).toBeUndefined();
    expect(again.body.template.metadata.shippingZoneCosts).toBeUndefined();
  });
});
