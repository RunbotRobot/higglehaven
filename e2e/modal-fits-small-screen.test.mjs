// #4815: at 320x568 with the browser's text size doubled, the note dialog is taller than the screen. Its card must
// stay inside the screen and scroll within itself (its Close button and its last button both reachable), not sit
// half above and half below it with nothing to scroll.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish } from './helpers.mjs';

const LABEL = 'Small Screen Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 320, height: 568 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(500);
// The browser's text size, doubled: every size in the app is in rem, so it follows the root.
await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
await page.evaluate(() => {
  window.__openTextNoteModal({
    title: 'Add an event to this calendar', label: 'Event details', schedule: true, submitLabel: 'Post event',
    others: [{ postId: 'a', label: 'Fern', text: 'A long line of text from another person on this calendar' }],
    onReport: async () => {}, onSubmit: async () => {},
  });
});
await page.waitForSelector('#note-modal.visible', { timeout: 5000 });
await page.waitForTimeout(500);
const fit = await page.evaluate(() => {
  const card = document.getElementById('note-modal-content');
  const r = card.getBoundingClientRect();
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight, scrolls: card.scrollHeight > card.clientHeight };
});
console.log('card against the screen:', fit);
// The last button can be scrolled to and pressed.
await page.locator('#note-modal-save-btn').scrollIntoViewIfNeeded();
const saveBox = await page.locator('#note-modal-save-btn').boundingBox();
const closeBox = await page.locator('#note-modal-close-btn').boundingBox();
await page.locator('#note-modal-content').evaluate((el) => { el.scrollTop = 0; });
const closeAtTop = await page.locator('#note-modal-close-btn').boundingBox();
console.log({ saveBox, closeBox, closeAtTop });
// A leaf (Help) grows from the head and stays inside the screen: its right edge, with the Close button, is on it.
await page.click('#note-modal-cancel-btn');
await openAccountMenu(page);
await page.click('.bud-petal[id$="-help"]');
await page.waitForSelector('.bud-leaf', { timeout: 8000 });
await page.waitForTimeout(800);
const leaf = await page.evaluate(() => {
  const l = document.querySelector('.bud-leaf').getBoundingClientRect();
  const c = document.querySelector('.bud-leaf-close').getBoundingClientRect();
  return { right: Math.round(l.right), closeRight: Math.round(c.right), vw: innerWidth };
});
console.log('leaf against the screen:', leaf);
const pass = leaf.right <= leaf.vw && leaf.closeRight <= leaf.vw && fit.top >= 0 && fit.bottom <= fit.height && fit.scrolls
  && saveBox.y >= 0 && saveBox.y + saveBox.height <= fit.height
  && closeAtTop.y >= 0
  && errors.length === 0;
await finish(browser, { pass, label: '#4815: a dialog taller than a small, large-text screen stays on it and scrolls', errors });
