// #5265: a seller deletes their own product while a builder has it placed. The builder's Build mode lists it under Removed products
// with the real reason (the product was removed; not "account permanently closed", which the same permanent snapshot used to say), and the
// one switch for faded products shows it where it stood. Two separate accounts, as in e2e/build-pending-restoration.test.mjs.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, removedItemsButtonShown, openBuildMoreFold } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL_BUILDER = 'Seller Delete Suite Builder';
const LABEL_SELLER = 'Seller Delete Suite Seller';
const PRODUCT_NAME = 'Suite Seller Deleted Product';

async function apiFetch(pathAndQuery, cookie, options = {}) {
  const response = await fetch(`${BASE_URL}/api${pathAndQuery}`, {
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...options.headers,
    },
  });
  return { response, body: await response.json() };
}

// --- The seller: its own browser/session, lists one product. ---
const { browser: sellerBrowser, page: sellerPage } = await launchPage({ promptAnswer: LABEL_SELLER });
await chooseIdentity(sellerPage, { mode: 'sell', label: LABEL_SELLER, isNew: true });
await sellerPage.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await sellerPage.waitForTimeout(300);
await sellerPage.click('#seller-close-btn');
await sellerPage.waitForTimeout(300);

const sellerMe = await sellerPage.evaluate(async () => (await fetch('/api/sellers/me')).json());
const sellerId = sellerMe.seller.sellerId;
const sellerSession = (await sellerPage.context().cookies()).find((c) => c.name === 'hh_session');
const sellerCookie = `hh_session=${sellerSession.value}`;

const modelForm = new FormData();
modelForm.append('file', new Blob([await fs.readFile(CRATE_MODEL_PATH)], { type: 'model/gltf-binary' }), 'seller-delete-crate.glb');
const modelUpload = await apiFetch('/models', sellerCookie, { method: 'POST', body: modelForm });
if (![200, 201].includes(modelUpload.response.status)) {
  throw new Error(`model upload failed (${modelUpload.response.status}): ${JSON.stringify(modelUpload.body)}`);
}
const templateRes = await apiFetch('/catalog', sellerCookie, {
  method: 'POST',
  body: JSON.stringify({
    name: PRODUCT_NAME, category: 'placeholder', color: '#8899aa',
    dimensions: { width: 1, depth: 1, height: 1 },
    sellerId, modelUrl: modelUpload.body.modelUrl, modelSizeBytes: modelUpload.body.sizeBytes, priceCents: 500,
  }),
});
if (![200, 201].includes(templateRes.response.status)) {
  throw new Error(`catalog template create failed (${templateRes.response.status}): ${JSON.stringify(templateRes.body)}`);
}
const template = templateRes.body.template;

// --- The builder: claims land in Build mode and places the product. ---
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL_BUILDER });
await chooseIdentity(page, { mode: 'build', label: LABEL_BUILDER, isNew: true });
await claimLandlet(page);

async function pageFetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL_BUILDER);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];

const placeRes = await pageFetchJson('/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instanceId: `seller-delete-instance-${crypto.randomUUID()}`, landletId: landlet.landletId, templateId: template.templateId, x: 0, y: 0 }),
});
console.log('product placed on the builder\'s land (should be 201):', placeRes.status);

async function reloadBuildMode() {
  await page.reload();
  await chooseIdentity(page, { mode: 'build', label: LABEL_BUILDER, isNew: true });
  await page.waitForSelector('#undo-redo-panel', { state: 'attached', timeout: 15000 });
  // The button's visibility is decided by an async fetch after sign-in
  // resolves; give it a beat to settle either way.
  await page.waitForTimeout(1500);
}

await reloadBuildMode();
const hiddenBefore = !(await removedItemsButtonShown(page));

// The seller deletes their own product from their own session; nothing about the builder's land is touched by the builder.
const removal = await apiFetch(`/catalog/${template.templateId}`, sellerCookie, { method: 'DELETE' });
console.log('the seller deleted their product (should be 200):', removal.response.status, JSON.stringify(removal.body));

await reloadBuildMode();
const shown = await removedItemsButtonShown(page);
await page.click('#pending-restoration-btn');
await page.waitForSelector('.pending-restoration-row', { timeout: 5000 });
const rowText = await page.locator('.pending-restoration-row').first().textContent();
console.log('the row for the product its seller deleted:', rowText.trim());
// The reason is the real one: the seller removed the product. It is not an account closure, and not a suspension.
const saysSellerRemoved = /This product was removed, so it will not come back/.test(rowText);
const noClosureClaim = !/account has been permanently closed|suspended|couldn.t be put back/.test(rowText);
await page.click('#pending-restoration-close-btn');
await page.waitForSelector('#pending-restoration-modal.visible', { state: 'hidden', timeout: 5000 });

// The one switch shows it where it stood, as an outline carrying its name (the product itself is gone).
await page.click('#toggle-ghosts');
await page.waitForFunction(() => window.__testRemovedGhostIds().length === 1, undefined, { timeout: 5000 });
const ghost = await page.evaluate(() => ({ kinds: window.__testGhostKinds().removed, named: window.__testGhostNames() }));
console.log('the ghost of the deleted product (one outline, named):', ghost.kinds.join(), ghost.named.join());
await page.click('#toggle-ghosts');
await page.waitForFunction(() => window.__testRemovedGhostIds().length === 0, undefined, { timeout: 5000 });

const pass = placeRes.status === 201 && hiddenBefore && removal.response.status === 200 && shown && /1/.test(await page.locator('#pending-restoration-btn').textContent())
  && rowText.includes(PRODUCT_NAME) && saysSellerRemoved && noClosureClaim && ghost.kinds.join() === 'outline' && ghost.named.join() === 'true';
await sellerBrowser.close();
await finish(browser, { pass, label: "A product its seller deleted is a Removed product that says its seller removed it, and shows as a faded outline on the lándlet (#5265)", errors });
