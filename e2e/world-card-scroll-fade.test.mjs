// #5023: a card shortened to fit scrolls inside, and its cut edge shows it: the bottom fades while there is more below, the top once
// scrolled, each going when that end is reached; a card that does not scroll has no fade; the scrolling card is reachable by keyboard.
// Build's item card, docked while zoomed in on an item at doubled text, is the card that has to be shortened.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Card Fade Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const card = () => page.evaluate(() => {
  const el = document.getElementById('item-card');
  return { shown: !el.hidden, capped: el.dataset.capped, top: el.hasAttribute('data-fade-top'), bottom: el.hasAttribute('data-fade-bottom'),
    tabindex: el.getAttribute('tabindex'), scrollTop: el.scrollTop, scrollable: el.scrollHeight > el.clientHeight + 2,
    fadeShown: [...el.querySelectorAll(':scope > .scroll-fade-edge')].filter((m) => getComputedStyle(m).display !== 'none').map((m) => m.dataset.edge) };
});

await page.click('#add-item-btn');
await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
await page.waitForTimeout(300);
await page.mouse.click(195, 400);
await page.waitForTimeout(1000);

const roomy = await card();
console.log('tall screen:', JSON.stringify(roomy));
check(roomy.shown && roomy.capped === 'false' && !roomy.top && !roomy.bottom, 'a card that fits shows no fade');

// Zoomed in on an item that fills the view the card docks as a short strip (#4242), and at doubled text the strip is shorter
// than the card, so the card is shortened and scrolls.
await page.evaluate(() => { window.__testSetCardFillsViewShare(0.2); document.documentElement.style.fontSize = '200%'; });
await page.mouse.move(195, 430);
await page.mouse.wheel(0, -600);
await page.waitForTimeout(800);
await page.setViewportSize({ width: 390, height: 360 });
await page.waitForTimeout(1200);
const short = await card();
console.log('short screen:', JSON.stringify(short));
if (short.shown && short.capped === 'true') {
  check(short.scrollable, 'a shortened card scrolls');
  check(short.bottom && !short.top, 'at rest the bottom fades and the top does not');
  check(short.tabindex === '0', 'the scrolling card can take focus');
  check(short.fadeShown.join() === 'bottom', 'only the bottom fade is drawn at rest');
  await page.screenshot({ path: process.env.CARD_FADE_SHOT || '/tmp/card-fade-rest.png' });
  await page.evaluate(() => { const el = document.getElementById('item-card'); el.scrollTop = 40; });
  await page.waitForTimeout(200);
  const mid = await card();
  check(mid.top && mid.bottom, 'part-way both edges fade');
  await page.evaluate(() => { const el = document.getElementById('item-card'); el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  const end = await card();
  check(end.top && !end.bottom, 'at the end the bottom fade is gone');
} else {
  check(false, 'the docked card at doubled text should have been shortened');
}

// #5023 item 3: a leaf that scrolls (Help, short screen, doubled text) fades the same way and takes no room doing it.
await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
await page.setViewportSize({ width: 390, height: 420 });
await page.click('#account-menu-toggle');
await page.waitForTimeout(600);
await page.click('#bud-petal-row-help');
await page.waitForSelector('#bud-leaf-help', { timeout: 5000 });
await page.waitForTimeout(800);
const leaf = () => page.evaluate(() => {
  const el = document.querySelector('.bud-leaf');
  return { scrollable: el.scrollHeight > el.clientHeight + 2, top: el.hasAttribute('data-fade-top'), bottom: el.hasAttribute('data-fade-bottom'),
    edges: [...el.querySelectorAll(':scope > .scroll-fade-edge')].filter((m) => getComputedStyle(m).display !== 'none').map((m) => `${m.dataset.edge}:${m.getBoundingClientRect().height}`) };
});
const leafRest = await leaf();
console.log('leaf at rest:', JSON.stringify(leafRest));
check(leafRest.scrollable && leafRest.bottom && !leafRest.top, 'a leaf that scrolls fades its bottom at rest');
check(leafRest.edges.join() === 'bottom:0', 'the fade takes no height');
await page.evaluate(() => { const el = document.querySelector('.bud-leaf'); el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(200);
const leafEnd = await leaf();
check(leafEnd.top && !leafEnd.bottom, 'at the end of the leaf only the top fades');

// A modal panel that scrolls (Friends, short screen, doubled text) fades its cut edge too.
await page.keyboard.press('Escape');
await page.setViewportSize({ width: 390, height: 240 });
await page.waitForTimeout(600);
await openAccountMenu(page);
await page.click('#friends-btn');
await page.waitForSelector('#friends-modal.visible', { timeout: 10000 });
await page.waitForTimeout(800);
const panel = await page.evaluate(() => {
  const el = document.getElementById('friends-modal-content');
  return { scrollable: el.scrollHeight > el.clientHeight + 2, bottom: el.hasAttribute('data-fade-bottom'), top: el.hasAttribute('data-fade-top') };
});
console.log('friends panel:', JSON.stringify(panel));
check(panel.scrollable && panel.bottom && !panel.top, 'a modal panel that scrolls fades its bottom at rest');

await finish(browser, { pass, label: 'A card that scrolls fades its cut edge (#5023)', errors });
