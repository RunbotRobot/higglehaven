// #4599 (shipping, 2/8): paying for a shipped product asks where it goes before anything is sent. The form names what is
// missing where the person is typing, Cancel leaves the cart as it was and buys nothing, and a filled-in form carries the
// address through to the order, which keeps its own copy (My Purchases shows "Ships to"). A digital good never asks.
// #5784: the card's one way to buy is Add to cart, and paying is the cart's own button. The seller has no payments set up
// and the buyer is an admin, so this is the admin's test purchase, which the cart now takes: the cart's line says it is a
// test and nothing is charged (#5120), the button says "Buy as a test", and the address is asked before the order is made.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, chooseIdentity, claimLandlet, finish, emailForLabel, grantAdmin, openCartFromCard, readPurchaseConfirmation } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');
const LABEL = 'Ship Address Tester';
const VIEWPORT = { width: 390, height: 844 };

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: VIEWPORT });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await page.waitForTimeout(300);
await page.click('#seller-close-btn');
await page.waitForTimeout(300);

async function pageFetchJson(pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  }, [pathAndQuery, options]);
}
const json = (body, method = 'POST') => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const { body: sellerMeBody } = await pageFetchJson('/api/sellers/me');
const modelForm = new FormData();
modelForm.append('file', new Blob([await fs.readFile(CRATE_MODEL_PATH)], { type: 'model/gltf-binary' }), 'ship-address-crate.glb');
const modelUploadRes = await fetch(`${BASE_URL}/api/models`, { method: 'POST', body: modelForm });
const modelUpload = await modelUploadRes.json();
if (modelUploadRes.status !== 200 && modelUploadRes.status !== 201) throw new Error(`model upload failed (${modelUploadRes.status})`);
const sessionCookie = (await page.context().cookies()).find((c) => c.name === 'hh_session');
async function createTemplate(fields) {
  const res = await fetch(`${BASE_URL}/api/catalog`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie ? `hh_session=${sessionCookie.value}` : '' },
    body: JSON.stringify({
      category: 'placeholder', color: '#8899aa',
      dimensions: { width: 1.2, depth: 1.2, height: 1.2 },
      sellerId: sellerMeBody.seller.sellerId, modelUrl: modelUpload.modelUrl, modelSizeBytes: modelUpload.sizeBytes,
      ...fields,
    }),
  });
  const body = await res.json();
  if (res.status !== 200 && res.status !== 201) throw new Error(`catalog template create failed (${res.status}): ${JSON.stringify(body)}`);
  return body.template.templateId;
}
const shippedTemplate = await createTemplate({ name: 'Shipped Crate', priceCents: 500 });

const { body: buildersBody } = await pageFetchJson('/api/builders');
const builder = buildersBody.builders.find((b) => b.label === LABEL);
const { body: landletsBody } = await pageFetchJson(`/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`);
const landlet = landletsBody.landlets[0];
const SHIPPED_ID = 'ship-address-crate-instance';
const placed = (await pageFetchJson('/api/instances/batch', json({
  instances: [{ instanceId: SHIPPED_ID, landletId: landlet.landletId, templateId: shippedTemplate, x: 0, y: 0 }],
}))).status;
console.log('placed the shipped product:', placed);
await grantAdmin(emailForLabel(LABEL));

await page.reload();
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 30000 });
await page.waitForTimeout(1000);
await page.keyboard.down('KeyD');
await page.waitForTimeout(150);
await page.keyboard.up('KeyD');
await page.waitForTimeout(100);

// E2E_SHOT_DIR=<dir> saves a still at each stage (for a PR description).
const shot = async (name) => {
  if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: path.join(process.env.E2E_SHOT_DIR, `ship-address-${name}.png`) });
};

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const modalOpen = () => page.locator('#shipping-address-modal.visible').count();

await page.evaluate(([px, py]) => {
  window.__testTeleportShopAvatar(px, py - 2, 0);
  window.__testForceShopProximityCheck();
}, [landlet.center.x, landlet.center.y]);
await page.waitForFunction(() => window.__testShopLoadedInstanceCount() >= 1, null, { timeout: 30000 });
await page.waitForTimeout(800);
await page.evaluate((id) => window.__testTapShopProductByInstanceId(id), SHIPPED_ID);
await page.waitForFunction(() => !document.getElementById('product-card').hidden, null, { timeout: 8000 });
check(await page.evaluate(() => document.getElementById('product-card-buy-btn') === null), 'the card has no Buy button (#5784)');
const press = async (selector) => { try { await page.locator(selector).first().click({ timeout: 4000 }); } catch { await page.locator(selector).first().dispatchEvent('click'); } };
// From the open card to the cart's pay button, ready and not yet pressed.
const toCart = () => openCartFromCard(page, press);
const pressPay = () => press('#bud-leaf-basket .basket-pay-button');
const cartRows = () => page.locator('#bud-leaf-basket .basket-row').count();

// The cart says this is a test purchase, and its button says so too; paying asks for the address first.
const cart = await toCart();
const testNote = await page.evaluate(() => document.querySelector('#bud-leaf-basket .basket-line-test')?.textContent.trim() ?? '');
check(/test purchase.*nothing is charged/.test(testNote), `the cart's line says this is a test purchase and nothing is charged (${testNote})`);
check(cart.pay === 'Buy as a test', `the cart's button says it is a test (${cart.pay})`);
await shot('cart-test-line');
await pressPay();
await page.waitForSelector('#shipping-address-modal.visible', { timeout: 10000 });
check((await page.locator('#confirm-modal.visible').count()) === 0 && (await page.locator('#checkout-modal.visible').count()) === 0, 'the address is asked before anything else, and no payment sheet opens');
// #4979 walk: the title never runs under the Close button (at doubled text it wraps to a second line).
const titleClear = await page.evaluate(() => {
  document.documentElement.style.fontSize = '32px'; // doubled text, as a browser's own setting scales it
  const title = document.getElementById('shipping-address-modal-title');
  const close = document.getElementById('shipping-address-cancel-btn').getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(title);
  const textRight = Math.max(...[...range.getClientRects()].map((r) => r.right));
  document.documentElement.style.fontSize = '';
  return textRight <= close.left;
});
check(titleClear, 'the form title ends before the Close button');

// An empty form says what is missing and stays open.
await page.click('#shipping-address-continue-btn');
await page.waitForTimeout(200);
check((await modalOpen()) === 1, 'an incomplete form stays open');
await shot('empty-refused');
check(/name/i.test(await page.textContent('#shipping-address-error')), 'it says the first thing missing');

// A postal code that does not look right for the country is said here, before Continue goes anywhere (#4674).
await page.fill('#shipping-address-name', 'Ship Tester');
await page.fill('#shipping-address-line1', '12 Orchard Lane');
await page.fill('#shipping-address-city', 'Portland');
await page.fill('#shipping-address-region', 'OR');
await page.fill('#shipping-address-postal', 'abc');
await page.click('#shipping-address-continue-btn');
await page.waitForTimeout(200);
check((await modalOpen()) === 1 && /postal code does not look right/i.test(await page.textContent('#shipping-address-error')), 'a postal code that does not look right is refused on the form, saying what a good one looks like');

// Cancel buys nothing and leaves the cart as it was.
await page.click('#shipping-address-cancel-btn');
await page.waitForFunction(() => !document.getElementById('shipping-address-modal').classList.contains('visible'), null, { timeout: 5000 });
check((await cartRows()) === 1, 'cancelling leaves the product in the cart');
check((await pageFetchJson('/api/purchases/mine')).body?.purchases?.length === 0, 'cancelling buys nothing');

// Fill it in: the order is made.
await page.waitForSelector('#bud-leaf-basket .basket-pay-button:not([disabled])', { timeout: 8000 });
await pressPay();
await page.waitForSelector('#shipping-address-modal.visible', { timeout: 10000 });
await page.fill('#shipping-address-name', 'Ship Tester');
await page.fill('#shipping-address-line1', '12 Orchard Lane');
await page.fill('#shipping-address-city', 'Portland');
await page.fill('#shipping-address-region', 'OR');
await page.fill('#shipping-address-postal', '97201');
await shot('filled');
await page.click('#shipping-address-continue-btn');
// The no-card path ends in a celebration, not a notice; the order is the thing to wait for.
await page.waitForFunction(async () => (await (await fetch('/api/purchases/mine')).json()).purchases?.length === 1, null, { timeout: 15000 });

const mine = (await pageFetchJson('/api/purchases/mine')).body?.purchases || [];
check(mine.length === 1, 'one order was made');
// #5804: the cart and the product's card close by themselves and ONE confirmation says what was bought, what was charged and what comes
// next for something shipped. It is not a window over the world, and it stays until its Close is pressed.
const confirmation = await readPurchaseConfirmation(page, { close: false });
check(/^Purchase complete .+ is yours\. Nothing was charged\. The seller has your address\. It is listed in My purchases\.$/.test(confirmation.text), `one confirmation says what was bought, that nothing was charged, and what comes next (${confirmation.text})`);
check(confirmation.cartOpen === false && confirmation.cardOpen === false, 'the cart and the product\'s card closed by themselves');
check(confirmation.noticeOpen === false && !confirmation.wearOffered, 'no second window follows, and nothing offers to wear a thing that is shipped');
check(confirmation.held === false && confirmation.link === '', 'with no delivery link to keep, the world behind it can still be touched');
await shot('confirmation');
await page.waitForTimeout(2500);
check(await page.evaluate(() => !document.getElementById('purchase-confirmation').hidden), 'the confirmation stays until it is closed');
await press('#purchase-confirmation-close-btn');
check(await page.evaluate(() => document.getElementById('purchase-confirmation').hidden), 'its Close closes it');
check(mine[0]?.testPurchase === true, 'the order is marked as one that took no payment (My purchases says it is a test purchase, #5120, #5534)');
check(mine[0]?.shippingAddress?.line1 === '12 Orchard Lane' && mine[0]?.shippingAddress?.country === 'US', 'the order keeps the address it was bought with');

check((await pageFetchJson('/api/basket')).body?.lines?.length === 0, 'the product left the cart when the order was made');

// #4674: the address typed at checkout was kept on the account (the box is ticked when none is kept yet), and the next
// payment offers it: the form opens filled in with a chooser of kept addresses.
const kept = (await pageFetchJson('/api/addresses')).body?.addresses || [];
check(kept.length === 1 && kept[0].line1 === '12 Orchard Lane', 'the address typed at checkout is kept on the account');
if (await page.locator('#bud-leaf-basket .bud-leaf-close').isVisible().catch(() => false)) await press('#bud-leaf-basket .bud-leaf-close');
await page.waitForTimeout(600);
await page.keyboard.press('Escape');
await page.waitForTimeout(600);
await page.evaluate((id) => window.__testTapShopProductByInstanceId(id), SHIPPED_ID);
await page.waitForFunction(() => !document.getElementById('product-card').hidden, null, { timeout: 8000 });
await toCart();
await pressPay();
await page.waitForSelector('#shipping-address-modal.visible', { timeout: 10000 });
await page.waitForSelector('#shipping-address-saved-label:not([hidden])', { timeout: 8000 });
check((await page.inputValue('#shipping-address-name')) === 'Ship Tester', 'the next payment opens with the kept address filled in');
check((await page.inputValue('#shipping-address-line1')) === '12 Orchard Lane', 'including the street');
await shot('kept-address');
await page.click('#shipping-address-cancel-btn');

await finish(browser, { pass, label: '#4599: paying for a shipped product asks for an address, and the order keeps it', errors });
