// Bundles: a builder selects several placed items, saves them as a named
// group, sees it listed under Add Item's "My bundles" section, places it
// again elsewhere (all items land together, preserving their relative
// layout — see relativeItemsForMeshes/placeClipboardItems), and can delete
// it.
import { launchPage, chooseIdentity, claimLandlet, finish, saveBundleAs, fillBundleNameModal, acceptConfirmModal } from './helpers.mjs';

const LABEL = 'Bundle Suite Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

// Place two trees at distinct screen positions so each can be individually
// tapped afterward.
async function placeTreeAt(x, y) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(800);
}
await placeTreeAt(160, 400);
await placeTreeAt(260, 400);

// No bundle section yet — this builder hasn't saved one.
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
const bundleSectionHiddenInitially = await page.locator('#bundle-picker-section').isHidden();
console.log('bundle section hidden before any bundle exists (should be true):', bundleSectionHiddenInitially);
await page.click('#catalog-picker-close-btn');
await page.waitForTimeout(300);

// Placing the second tree auto-selected it (handlePlacementClick's own
// selectOnly for a 'template' placement) — clear that first, on a patch of
// open ground away from both trees, so toggling Multi-Select on doesn't
// carry it into the selection (it would otherwise count as "already
// selected," and the very next tap on it below would toggle it back OFF
// instead of adding it).
await page.mouse.click(60, 550);
await page.waitForTimeout(300);

// A tree's own clickable footprint sits well above the ground point it was
// placed at — the trunk's base is where the placement raycast hit, but the
// foliage (and most of the collision geometry) renders higher up on screen
// once the camera's perspective is applied (see e2e/README.md's own note
// on this from the smoke test). Scan a vertical strip at each tree's X
// rather than reusing the exact placement Y, stopping as soon as the
// selection status text actually changes.
async function selectByScanningY(x, yStart, yEnd, yStep, textBefore) {
  for (let y = yStart; y <= yEnd; y += yStep) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(250);
    const textAfter = await page.textContent('#item-card-name');
    if (textAfter !== textBefore) return textAfter;
  }
  return page.textContent('#item-card-name');
}

// Multi-select both trees by tapping each (a plain tap toggles selection in
// multi-select mode — no drag/swipe needed for two individually-tappable
// items).
await page.click('#toggle-multiselect');
await page.waitForTimeout(300);
let selectionText = await page.textContent('#item-card-name');
selectionText = await selectByScanningY(160, 320, 400, 10, selectionText);
selectionText = await selectByScanningY(260, 320, 400, 10, selectionText);
console.log('selection status before saving (should say 2 products selected):', selectionText);

await saveBundleAs(page, LABEL);
// #2142 (sub-issue of #2138): waitForFunction's signature is (pageFunction,
// arg, options) -- a bare (fn, { timeout }) call puts the options object in
// the `arg` slot instead, so `options` stayed undefined and the real
// applied timeout was always Playwright's actual default (30000ms), never
// the smaller number written here. The explicit `null` arg reaches the
// options slot, and the timeout itself is widened to 60000ms for real
// headroom under CI load, same as e2e/helpers.mjs's own account-menu-modal
// wait.
await page.waitForFunction(
  () => document.getElementById('product-info').textContent.includes('Saved'),
  null,
  { timeout: 60000 },
);
const savedStatus = await page.textContent('#product-info');
console.log('status right after Save bundle (should mention Saved and 2 items):', savedStatus);

// Reopen Add Item — the bundle should now be listed.
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
const bundleSectionVisible = await page.locator('#bundle-picker-section').isVisible();
const bundleTileText = await page.locator('.bundle-tile').first().textContent();
console.log('bundle section visible after saving (should be true):', bundleSectionVisible);
console.log('bundle tile text (should mention the name and 2 items):', bundleTileText);

// Rename it.
await page.click('.bundle-tile-rename');
await fillBundleNameModal(page, 'Renamed Bundle');
await page.waitForTimeout(500);
const bundleTileTextAfterRename = await page.locator('.bundle-tile').first().textContent();
console.log('bundle tile text after rename (should say Renamed Bundle):', bundleTileTextAfterRename);

// Place it elsewhere — both items should land together and end up selected.
await page.locator('.bundle-tile-place').first().click();
await page.waitForTimeout(300);
await page.mouse.click(210, 550);
await page.waitForTimeout(1000);
// #4859: a placed copy of a saved bundle is titled with its saved name (here the renamed one), not the bare word.
await page.waitForFunction(() => document.getElementById('item-card-name').textContent === 'Renamed Bundle', null, { timeout: 15000 }).catch(() => {});
const infoAfterBundlePlacement = await page.textContent('#item-card-name');
console.log('selection after placing the bundle (should say Renamed Bundle, #4335/#4859):', infoAfterBundlePlacement);

// #2766: the bundle's newly-placed instances should default to grouped
// (Ungroup enabled right away, and both instances share one non-null
// persisted groupId), unlike an ordinary multi-item paste -- same
// verification shape e2e/group-ungroup.test.mjs's own #2764 coverage uses.
const ungroupEnabledAfterBundlePlacement = await page.locator('#ungroup-item').isEnabled();
console.log('Ungroup enabled right after placing the bundle (should be true):', ungroupEnabledAfterBundlePlacement);
const placedPositions = await page.evaluate(() => window.__testProductScreenPositions());
const placedBundleIds = placedPositions.slice(-2).map((p) => p.instanceId);
const bundleGroupFetch = await page.evaluate(async (ids) => {
  const [resA, resB] = await Promise.all(ids.map((id) => fetch(`/api/instances/${id}`)));
  const [bodyA, bodyB] = await Promise.all([resA.json(), resB.json()]);
  return { groupIdA: bodyA.instance?.groupId, groupIdB: bodyB.instance?.groupId };
}, placedBundleIds);
console.log('placed bundle instances\' persisted groupId (should be equal, non-null):', bundleGroupFetch);

// Delete it (#3278: confirmed in the in-app modal) and the section goes
// back to hidden once nothing's left.
await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.click('.bundle-tile-delete');
await acceptConfirmModal(page);
await page.waitForTimeout(500);
const bundleSectionHiddenAfterDelete = await page.locator('#bundle-picker-section').isHidden();
console.log('bundle section hidden after deleting the only bundle (should be true):', bundleSectionHiddenAfterDelete);

const pass = bundleSectionHiddenInitially &&
  selectionText.includes('2 products selected') &&
  savedStatus.includes('Saved') && savedStatus.includes('2 product') &&
  bundleSectionVisible && bundleTileText.includes(LABEL) && bundleTileText.includes('2 products') &&
  ungroupEnabledAfterBundlePlacement &&
  !!bundleGroupFetch.groupIdA && bundleGroupFetch.groupIdA === bundleGroupFetch.groupIdB &&
  bundleTileTextAfterRename.includes('Renamed Bundle') &&
  infoAfterBundlePlacement === 'Renamed Bundle' &&
  bundleSectionHiddenAfterDelete &&
  errors.length === 0;
await finish(browser, { pass, label: 'save/place/delete a Bundle', errors });
