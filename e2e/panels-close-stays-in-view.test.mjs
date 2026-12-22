// #5513 slices 2 and 3 (owner, 2026-12-22): the close X stays in a panel's upper-right corner however far the panel is scrolled, for every
// panel that scrolls and has the Settings panel's shape (slice 1 did Settings). Each panel is shown with tall filler content and
// scrolled to the bottom; its close button must still sit about 10px from the panel's top and right edge. 390x844.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'PanelCloseTester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await page.setViewportSize({ width: 390, height: 844 });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });

const PANELS = ['wordmark', 'moderation-category', 'upload', 'sell-this-too', 'seller', 'notifications', 'my-purchases', 'friends',
  'my-lands', 'sign-posts', 'calendar-events', 'backup-chain', 'pending-restoration', 'feedback',
  // slice 3: the dialogs and cards that cap their height and scroll
  'checkout', 'tab-card', 'auth', 'claim', 'note', 'report-reason', 'notice', 'confirm', 'product-review', 'bundle-name', 'refund-policy'];

const results = [];
for (const name of PANELS) {
  const r = await page.evaluate(async (panelName) => {
    const modal = document.getElementById(`${panelName}-modal`);
    const content = document.getElementById(`${panelName}-modal-content`);
    if (!modal || !content) return { name: panelName, missing: true };
    const filler = document.createElement('div');
    filler.id = 'e2e-filler';
    filler.style.cssText = 'height:3000px;flex:none';
    content.appendChild(filler);
    modal.classList.add('visible');
    modal.hidden = false;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    content.scrollTop = content.scrollHeight;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const close = content.querySelector(':scope > .modal-close-btn').getBoundingClientRect();
    const box = content.getBoundingClientRect();
    const out = { name: panelName, scrolled: Math.round(content.scrollTop), top: Math.round(close.top - box.top), rightGap: Math.round(box.right - close.right), w: Math.round(close.width) };
    modal.classList.remove('visible');
    filler.remove();
    return out;
  }, name);
  results.push(r);
}
console.log(JSON.stringify(results));
let pass = true;
for (const r of results) {
  const ok = !r.missing && r.scrolled > 0 && r.top >= 0 && r.top < 24 && r.rightGap >= 0 && r.rightGap < 24 && r.w === 28;
  if (!ok) { pass = false; console.log(`FAIL check: ${r.name} ${JSON.stringify(r)}`); }
}
await finish(browser, { pass: pass && errors.length === 0, label: '#5513: the close X stays in the corner while every scrolling panel is scrolled', errors });
