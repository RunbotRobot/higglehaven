// #6031: with no image provider set up on the server (every local world here), Build's Add product opens the catalog with no Prompt
// entry: no tabs, the manual catalog as it is, and nothing a person could type that could only be refused. 390x844.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Prompt Entry Hidden';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);

let failed = false;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failed = true; };

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.waitForFunction(() => document.getElementById('catalog-mode-tabs')?.hidden === true, null, { timeout: 10000 }).catch(() => {});
check(await page.locator('#catalog-mode-tabs').isHidden(), 'the Prompt entry is not drawn while the server cannot answer a prompt');
check(await page.locator('#catalog-manual-mode').isVisible(), 'the catalog itself is showing');
check(await page.locator('#catalog-prompt-mode').isHidden(), 'the prompt panel is not');

await finish(browser, { pass: !failed && errors.length === 0, label: 'Build leaves out the Prompt entry while it cannot be answered', errors });
