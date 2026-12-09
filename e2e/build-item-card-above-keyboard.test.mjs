// #5183: Build's selected-product card holds typed fields (the Angles block in its More). With a phone keyboard up over one of them,
// the card must sit inside the part of the page that shows (src/ui/worldCard.js places it by the visual viewport), not under the keyboard.
// The keyboard is simulated the way e2e/assistant-panel-clear-of-controls.test.mjs does: a stand-in visualViewport whose height the test sets.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Card Keyboard Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(160, 380);
await page.waitForTimeout(800);
if (!(await page.isVisible('#item-card-angles'))) await page.click('#item-card-more-btn');
await page.waitForSelector('#item-card-angles:not([hidden])', { timeout: 5000 });

const measure = () => page.evaluate(() => {
  const r = document.getElementById('item-card').getBoundingClientRect();
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), innerHeight: window.innerHeight };
});
const before = await measure();
console.log('card with no keyboard:', JSON.stringify(before));

// The keyboard comes up: the visual viewport shrinks to the top 420 px, and the Turn field has focus.
const VISIBLE = 420;
await page.evaluate((visible) => {
  const vv = new EventTarget();
  vv.height = visible; vv.offsetTop = 0; vv.width = window.innerWidth; vv.scale = 1;
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  document.getElementById('angle-turn').focus();
  vv.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new Event('resize'));
}, VISIBLE);
await page.waitForTimeout(800);
const after = await measure();
console.log('card with the keyboard up:', JSON.stringify(after));

let pass = true;
const above = after.bottom <= VISIBLE + 1;
console.log('the card ends above the keyboard (should be true):', above);
if (!above) pass = false;
const onScreen = after.top >= 0;
console.log('the card starts on screen (should be true):', onScreen);
if (!onScreen) pass = false;
await finish(browser, { pass, label: "Build's item card with typed fields sits above a phone keyboard (#5183)", errors });
