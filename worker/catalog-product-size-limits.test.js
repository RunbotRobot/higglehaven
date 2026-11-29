// #4702: a product's sides are positive, finite and inside shared/model-limits.js on create and on resize, with the
// limit in the refusal; nothing is written when one is out of bounds.
import { applyD1Migrations, env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, glbFile, signupSeller } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

async function uploadModel(marker) {
  const form = new FormData();
  form.set('file', glbFile({ json: `{"productSizeLimits":"${marker}"}` }));
  const uploaded = await SELF.fetch('https://higglehaven.test/api/models', { method: 'POST', body: form });
  expect(uploaded.status).toBe(201);
  return uploaded.json();
}

function create(seller, templateId, upload, dimensions) {
  return api('/catalog', seller.session({
    method: 'POST',
    body: JSON.stringify({
      templateId, sellerId: seller.sellerId, name: `Size ${templateId}`, color: '#123456', dimensions,
      priceCents: 500, modelUrl: upload.modelUrl, modelSizeBytes: upload.sizeBytes,
    }),
  }));
}

describe('product size limits (#4702)', () => {
  it('refuses a size over the largest side or under the smallest on create, naming the limit, and stores nothing', async () => {
    const seller = await signupSeller('psl-create-seller');
    const upload = await uploadModel('create');
    const tooBig = await create(seller, 'psl-too-big', upload, { width: 1e9, depth: 1, height: 1 });
    expect(tooBig.response.status).toBe(400);
    expect(tooBig.body.error).toBe('The width can be at most 1,000 m.');
    const tooSmall = await create(seller, 'psl-too-small', upload, { width: 1, depth: 1, height: 1e-7 });
    expect(tooSmall.response.status).toBe(400);
    expect(tooSmall.body.error).toBe('The height must be at least 1 mm.');
    const stored = await env.DB.prepare("SELECT COUNT(*) AS n FROM catalog_templates WHERE template_id IN ('psl-too-big','psl-too-small')").first();
    expect(stored.n).toBe(0);
  });

  it('accepts a 100 m product and refuses resizing it past the limit', async () => {
    const seller = await signupSeller('psl-resize-seller');
    const upload = await uploadModel('resize');
    const made = await create(seller, 'psl-wall', upload, { width: 100, depth: 0.2, height: 100 });
    expect(made.response.status).toBe(201);
    const resized = await api('/catalog/psl-wall', seller.session({ method: 'PATCH', body: JSON.stringify({ dimensions: { width: 5000, depth: 0.2, height: 100 } }) }));
    expect(resized.response.status).toBe(400);
    expect(resized.body.error).toBe('The width can be at most 1,000 m.');
    const stored = await env.DB.prepare("SELECT width_m FROM catalog_templates WHERE template_id = 'psl-wall'").first();
    expect(stored.width_m).toBe(100);
  });
});
