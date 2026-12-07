// #5027 (slice 4): a product whose seller set how it stands (metadata.orientation) is placed from the catalog with that
// rotation, saved with the item, and a later change to the product leaves the placed item alone. Phone width.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const LABEL = 'Placement Orientation Tester';
const PRODUCT = 'Placement Orientation Product';
const NINETY = Math.PI / 2;

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

async function pageFetchJson(p, options) {
  return page.evaluate(async ([u, o]) => {
    const res = await fetch(u, o);
    return { status: res.status, body: await res.json() };
  }, [p, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: sellerMe } = await pageFetchJson('/api/sellers/me');
const created = await pageFetchJson('/api/catalog', json({
  name: PRODUCT, category: 'placeholder', color: '#8855cc',
  dimensions: { width: 1, depth: 1, height: 1 },
  sellerId: sellerMe.seller.sellerId, priceCents: 500,
  metadata: { orientation: { rotationX: NINETY } },
}));
check(created.status === 201, `the product with a stored orientation is created (${created.status})`);
const templateId = created.body.template?.templateId;

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: false });
await page.waitForTimeout(1500);

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: PRODUCT }).first().click();
await page.waitForTimeout(300);
await page.mouse.click(195, 420);
await page.waitForTimeout(1500);

const placed = await page.evaluate(() => window.__testSelectedItemState());
check(!!placed, 'the placed item is selected');
const instanceRotation = async () => {
  const { body } = await pageFetchJson(`/api/instances?landletId=${encodeURIComponent((await currentLandletId()))}`);
  const mine = (body.instances || []).filter((i) => i.templateId === templateId);
  return mine[0] || null;
};
async function currentLandletId() {
  const { body: builders } = await pageFetchJson('/api/builders');
  const me = builders.builders.find((b) => b.label === LABEL);
  const { body: lands } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${me.builderId}&limit=100`);
  return lands.landlets[0].landletId;
}
await page.waitForTimeout(1500); // the save is debounced
const stored = await instanceRotation();
check(!!stored, 'the placed item was saved');
check(stored && near(stored.rotationX, NINETY), `the saved item carries the product's stored rotation (rotationX ${stored?.rotationX})`);

// The seller changes how the product stands afterwards: the placed item keeps what it was placed with.
const patched = await pageFetchJson(`/api/catalog/${encodeURIComponent(templateId)}`, json({ metadata: { orientation: { rotationX: 0, rotationY: 1 } } }, 'PATCH'));
check(patched.status === 200, `the product's orientation is changed (${patched.status})`);
const after = await instanceRotation();
check(after && near(after.rotationX, NINETY) && near(after.rotationY, 0), `the item already placed keeps its rotation after the product changes (rotationX ${after?.rotationX}, rotationY ${after?.rotationY})`);

await finish(browser, { pass, label: 'Placement writes the product\'s orientation into the item, once (#5027)', errors });
