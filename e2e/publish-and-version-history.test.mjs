// Wires the already-existing backend draft/version/publish system (see
// docs/API.md's "Landlet drafts"/"Landlet versions") into the frontend for
// the first time: Publish + Version History live in the Settings modal's
// Build tab. Covers the actual point of the split — Shop mode reads the
// frozen published snapshot, not the builder's own further live edits —
// plus Set Live (repoint without touching the editor) and Restore to
// Editor (replace the live draft with an older snapshot).
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish, acceptConfirmModal, openEarlierVersions } from './helpers.mjs';

const LABEL = 'Publish Suite Tester';

const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });

await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

async function placeCatalogItem(name, x, y) {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: name }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(1000);
}

async function fetchJson(path) {
  return page.evaluate(async (p) => (await fetch(p)).json(), path);
}

await placeCatalogItem('Tree', 210, 400);

// Publish: creates and activates a version snapshot of the current draft.
await openAccountMenu(page);
await page.click('#settings-btn');
await page.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await page.click('.settings-tab-btn[data-section="build"]');
await page.waitForTimeout(500);
await page.click('.version-action-btn:has-text("Publish")');
await page.waitForFunction(
  () => document.getElementById('build-publish-status')?.textContent.includes('Published'),
  null,
  { timeout: 20000 },
);
await page.waitForFunction(() => document.querySelectorAll('.version-row').length >= 1, null, { timeout: 20000 });
const historyAfterFirstPublish = await page.locator('.version-row').count();
const firstRowText = await page.locator('.version-row').first().locator('.version-row-info').textContent();
const setLiveDisabledOnLiveRow = await page.locator('.version-row').first().locator('button', { hasText: 'Set live' }).isDisabled();
console.log('version rows after first publish (should be 1):', historyAfterFirstPublish);
console.log('first row text (should mention 1 item and "live"):', firstRowText);
console.log('Set Live disabled on the already-live row (should be true):', setLiveDisabledOnLiveRow);

await page.click('#settings-close-btn');
await page.waitForTimeout(300);

// Place a SECOND item live, without republishing — the whole point of the
// draft/publish split is that this should NOT be visible to shoppers yet.
await placeCatalogItem('Brick', 250, 420);

const { landlets } = await fetchJson('/api/landlets?limit=100');
const myLandlet = landlets.find((l) => l.ownerBuilderId && l.activeVersionId);
const { instances: liveInstances } = await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`);
const { version: publishedVersion } = await fetchJson(`/api/landlets/${myLandlet.landletId}/versions/${myLandlet.activeVersionId}`);
console.log('live draft instance count after 2nd placement (should be 2):', liveInstances.length);
console.log('published snapshot instance count (should still be 1, frozen at publish time):', publishedVersion.instances.length);
const publishedSnapshotUnaffected = publishedVersion.instances.length === 1 && publishedVersion.instances[0].templateId === 'placeholder-tree';

// Publish again — now both items become "live," and the first version
// should show as no longer live with Set Live re-enabled on it.
await openAccountMenu(page);
await page.click('#settings-btn');
await page.click('.settings-tab-btn[data-section="build"]');
await page.waitForTimeout(500);
// #2200 -> #2499: this used to be a flat `waitForFunction` margin on the
// rendered `.version-row` count, repeatedly bumped (most recently to
// 60000ms by df35352) as fleet-wide CI load outpaced each guess -- the same
// recurring shape #1388/#1896/#2048/#2360/#2420 already hit elsewhere in
// this suite. The real chain behind that DOM update (publishBtn's own
// click handler, src/main.js): two sequential writes (`saveLandletVersion`
// POST, `activateLandletVersion` POST), then an unawaited
// `renderVersionHistory()` that fires a GET to this same
// `/landlets/:id/versions` path (this time without a body) to rebuild the
// row list. Waiting on that GET response directly -- the actual async
// operation the row count depends on -- lets this one wait carry the long,
// contention-sensitive margin, while the DOM update that follows it (a
// handful of synchronous appendVersionRow calls) only needs a short one.
const [versionsResponse] = await Promise.all([
  page.waitForResponse(
    (response) => response.url().includes(`/landlets/${myLandlet.landletId}/versions`) && response.request().method() === 'GET',
    { timeout: 60000 },
  ),
  page.click('.version-action-btn:has-text("Publish")'),
]);
if (!versionsResponse.ok()) {
  throw new Error(`publish-and-version-history: version-history refetch failed (${versionsResponse.status()})`);
}
await page.waitForFunction(() => document.querySelectorAll('.version-row').length >= 2, null, { timeout: 5000 });
const rowCountAfterSecondPublish = await page.locator('.version-row').count();
console.log('version rows after second publish (should be 2):', rowCountAfterSecondPublish);

const { landlets: landletsAfterSecondPublish } = await fetchJson('/api/landlets?limit=100');
const activeVersionIdAfterSecondPublish = landletsAfterSecondPublish.find((l) => l.landletId === myLandlet.landletId).activeVersionId;

// Set Live on the OLDER (Tree-only) version — should repoint activeVersionId
// without touching the live draft (still 2 items).
await openEarlierVersions(page); // #4019: only the newest version is on the first screen
const olderRow = page.locator('.version-row').last(); // oldest listed last (newest-first)
const olderRowSetLiveEnabled = await olderRow.locator('button', { hasText: 'Set live' }).isEnabled();
await olderRow.locator('button', { hasText: 'Set live' }).click();
// #2200: same CI-load timing-margin shape as the version-row wait above --
// bumped alongside it rather than leaving this sibling call on the tighter
// post-#2144 default.
await page.waitForFunction(
  () => document.getElementById('build-publish-status')?.textContent.includes('now see'),
  null,
  { timeout: 30000 },
);
const { landlets: landletsAfterSetLive } = await fetchJson('/api/landlets?limit=100');
const landletAfterSetLive = landletsAfterSetLive.find((l) => l.landletId === myLandlet.landletId);
const { instances: liveInstancesAfterSetLive } = await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`);
console.log('older version Set Live was enabled (should be true):', olderRowSetLiveEnabled);
console.log('activeVersionId changed after Set Live (should differ from right after the 2nd publish):', landletAfterSetLive.activeVersionId !== activeVersionIdAfterSecondPublish ? 'changed' : 'unchanged');
console.log('live draft still has 2 items after Set Live (editor untouched, should be 2):', liveInstancesAfterSetLive.length);

// Restore to editor on that same older (Tree-only) version — this SHOULD
// replace the live draft, unlike Set Live.
await page.click('.settings-tab-btn[data-section="build"]'); // re-render after the reload-triggering click below is safer against a stale row
await page.waitForFunction(() => document.querySelectorAll('.version-row').length >= 2, null, { timeout: 20000 });
await openEarlierVersions(page); // #4019: the tab was rebuilt, so the Earlier versions row is closed again
const treeOnlyRow = page.locator('.version-row').filter({ hasText: '1 product' }).last();
await treeOnlyRow.locator('button', { hasText: 'Restore to editor' }).click();
await acceptConfirmModal(page); // #3278: in-app confirm modal
await page.waitForFunction(() => !document.getElementById('claim-modal')?.classList.contains('visible'), null, { timeout: 25000 }).catch(() => {});
await page.waitForLoadState('networkidle', { timeout: 15000 });
await page.waitForTimeout(1500);

// A restore reloads the page with Build as the start mode (see
// START_MODE_KEY) — the session cookie persists across the reload, so
// bootstrap() silently re-resolves the same builder profile via
// ensureBuilderIdentity/GET /api/builders/me with no login prompt at all
// (unlike the old dev-mode picker, which needed re-choosing every reload).
await page.waitForSelector('#account-menu-toggle', { timeout: 10000 });
await page.waitForTimeout(1500);

const { instances: instancesAfterRestore } = await fetchJson(`/api/instances?landletId=${myLandlet.landletId}`);
console.log('live draft instance count after Restore to editor (should be back to 1):', instancesAfterRestore.length);
const restoredCorrectly = instancesAfterRestore.length === 1 && instancesAfterRestore[0].templateId === 'placeholder-tree';

const { versions: versionsAfterRestore } = await fetchJson(`/api/landlets/${myLandlet.landletId}/versions?limit=20`);
console.log('versions after the restore (should be >= 4: the two published, the one kept before restoring, the restored layout):', versionsAfterRestore.length);
// #4675: what stood in the editor (two items) is kept as a version of its own before it is replaced.
const keptBefore = versionsAfterRestore.find((v) => /^Before restoring/.test(v.name));
console.log('the layout that was replaced is kept:', keptBefore ? `${keptBefore.name} (${keptBefore.instanceCount})` : 'missing');

const pass = historyAfterFirstPublish === 1 &&
  firstRowText.includes('1 product') && firstRowText.includes('live') &&
  setLiveDisabledOnLiveRow &&
  publishedSnapshotUnaffected &&
  rowCountAfterSecondPublish === 2 &&
  olderRowSetLiveEnabled &&
  landletAfterSetLive.activeVersionId !== activeVersionIdAfterSecondPublish &&
  liveInstancesAfterSetLive.length === 2 &&
  restoredCorrectly &&
  versionsAfterRestore.length >= 4 &&
  keptBefore && keptBefore.instanceCount === 2 &&
  errors.length === 0;
await finish(browser, { pass, label: 'Publish + Version History (Set Live vs Restore to editor)', errors });
