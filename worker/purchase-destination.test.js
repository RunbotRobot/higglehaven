// #5117 (Washington sales tax 9/9, part of #1402): an order keeps the country and state it was sent to after its address is cleared
// (migration 0279), filled by a trigger from the order's own address copy. Own file (own D1 and worker isolate).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupAdmin } from './test-helpers.js';
import { finalizeSucceededPaymentIntent } from './lib/purchase-creation.js';

let ctx;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('pdest-admin');
  const host = await signupAdmin('pdest-host');
  await api('/landlets', admin.session({ method: 'POST', body: JSON.stringify({ landletId: 'pdest-landlet', name: 'pdest', areaM2: 1000, status: 'greenbelt' }) }));
  await api('/landlets/pdest-landlet/claim', host.session({ method: 'POST' }));
  expect((await api('/catalog', { method: 'POST', body: JSON.stringify({ templateId: 'pdest-template', name: 'Thing', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 }, priceCents: 2000 }) })).response.status).toBe(201);
  expect((await api('/instances', host.session({ method: 'POST', body: JSON.stringify({ instanceId: 'pdest-instance', landletId: 'pdest-landlet', templateId: 'pdest-template', x: 0, y: 0 }) }))).response.status).toBe(201);
  ctx = { instanceId: 'pdest-instance', templateId: 'pdest-template', builderId: host.builderId };
});

const metadata = (shippingAddress) => ({
  instanceId: ctx.instanceId, templateId: ctx.templateId, builderId: ctx.builderId, sellerId: '', quantity: '1', buyerLabel: 'someone',
  unitPriceCents: '2000', totalCents: '2000', shippingCents: '0', commissionCents: '40', builderShareCents: '20', builderShareUnits: '20000000', platformShareCents: '20',
  isDigitalGood: 'false', buyerBuilderId: '', isAvatarCategory: 'false', isAnimationCategory: 'false', shippingAddress,
});
const destinationOf = (purchaseId) => env.DB.prepare('SELECT destination_country, destination_region, shipping_address_json FROM purchases WHERE purchase_id = ?').bind(purchaseId).first();
async function order(id, shippingAddress) {
  const response = await finalizeSucceededPaymentIntent(env, { id, metadata: metadata(shippingAddress) });
  expect([200, 201], id).toContain(response.status);
  return (await response.json()).purchase.purchaseId;
}
const ADDRESS = { name: 'Test Buyer', line1: '1 Test Street', line2: '', city: 'Seattle', region: 'WA', postalCode: '98101', country: 'US' };

describe('where an order was sent (#5117)', () => {
  it('keeps the country and the state as typed, trimmed, and nothing else of the address', async () => {
    const id = await order('pi_pdest_1', JSON.stringify({ ...ADDRESS, region: '  Washington ', country: 'US' }));
    expect(await destinationOf(id)).toMatchObject({ destination_country: 'US', destination_region: 'Washington' });
    const columns = (await env.DB.prepare("SELECT name FROM pragma_table_info('purchases') WHERE name LIKE 'destination%'").all()).results.map((r) => r.name);
    expect(columns).toEqual(['destination_country', 'destination_region']); // no street, city or ZIP column
  });

  it('survives the address being cleared after delivery', async () => {
    const id = await order('pi_pdest_2', JSON.stringify({ ...ADDRESS, region: 'OR' }));
    await env.DB.prepare("UPDATE purchases SET shipping_address_json = NULL, shipping_address_cleared_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE purchase_id = ?").bind(id).run();
    expect(await destinationOf(id)).toMatchObject({ shipping_address_json: null, destination_country: 'US', destination_region: 'OR' });
  });

  it('leaves both empty for an order with no address (a digital good), and for a field the address lacks', async () => {
    expect(await destinationOf(await order('pi_pdest_3', ''))).toMatchObject({ destination_country: null, destination_region: null });
    expect(await destinationOf(await order('pi_pdest_4', JSON.stringify({ country: 'CA', region: '   ' })))).toMatchObject({ destination_country: 'CA', destination_region: null });
  });

  it('can never stop a paid order: a malformed address is stored as it came, with no destination', async () => {
    for (const [n, bad] of [['5', '{not json'], ['6', '"just a string"'], ['7', '[1,2]'], ['8', '{"region": 12, "country": {"x":1}}']]) {
      const id = await order(`pi_pdest_${n}`, bad);
      const row = await destinationOf(id);
      expect(row, bad).toBeTruthy(); // the order exists whatever the address said
      expect(row, bad).toMatchObject({ destination_country: null, destination_region: null }); // and a value that is not text is never stored as one
    }
  });

  it('is the same statement the migration used on orders already made (a re-run changes nothing for a cleared order)', async () => {
    const id = await order('pi_pdest_9', JSON.stringify({ ...ADDRESS, region: 'TX' }));
    await env.DB.prepare('UPDATE purchases SET destination_country = NULL, destination_region = NULL WHERE purchase_id = ?').bind(id).run();
    await env.DB.prepare(`
      UPDATE purchases
      SET destination_country = CASE WHEN json_type(shipping_address_json, '$.country') = 'text' THEN NULLIF(trim(json_extract(shipping_address_json, '$.country')), '') END,
          destination_region = CASE WHEN json_type(shipping_address_json, '$.region') = 'text' THEN NULLIF(trim(json_extract(shipping_address_json, '$.region')), '') END
      WHERE shipping_address_json IS NOT NULL AND json_valid(shipping_address_json)
    `).run();
    expect(await destinationOf(id)).toMatchObject({ destination_country: 'US', destination_region: 'TX' });
  });
});
