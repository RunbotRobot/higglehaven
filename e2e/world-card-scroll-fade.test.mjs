// #5023: a card shortened to fit scrolls inside, and its cut edge shows it: the bottom fades while there is more below, the top once
// scrolled, each going when that end is reached; a card that does not scroll has no fade; the scrolling card is reachable by keyboard.
// Build's item card, docked while zoomed in on an item at doubled text, is the card that has to be shortened.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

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

await finish(browser, { pass, label: 'A card that scrolls fades its cut edge (#5023)', errors });
