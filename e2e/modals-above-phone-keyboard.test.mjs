// #5183: with a phone keyboard up, only the top of the page is visible (src/ui/visibleArea.js publishes it as --visible-height). The
// centred modals (sign-in, the card-or-ID step, the shipping address form, and the report, bundle name, review, sign note, moderation category,
// message, feedback and restoration ones) used to centre in the whole screen, so their lower half and
// their buttons sat under the keyboard. Each overlay now takes the visible height, so the panel centres above the keyboard and scrolls
// inside it. This is the guard: at a keyboard-sized height, every one of them ends above it.
import { launchPage, finish } from './helpers.mjs';

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

const { browser, page, errors } = await launchPage({ viewport: { width: 390, height: 844 } });
await page.goto(BASE_URL, { waitUntil: 'load' });
await page.waitForTimeout(1500);

const VISIBLE = 420; // a phone with the keyboard up over a form
const results = await page.evaluate((visible) => {
  const out = {};
  const root = document.documentElement;
  for (const [overlay, panel] of [['auth-modal', 'auth-modal-content'], ['verify-modal', 'verify-modal-content'], ['shipping-address-modal', 'shipping-address-form'],
    ['report-reason-modal', 'report-reason-modal-content'], ['bundle-name-modal', 'bundle-name-modal-content'], ['product-review-modal', 'product-review-modal-content'],
    ['note-modal', 'note-modal-content'], ['moderation-category-modal', 'moderation-category-modal-content'], ['dm-modal', 'dm-modal-content'],
    ['feedback-modal', 'feedback-modal-content'], ['pending-restoration-modal', 'pending-restoration-modal-content']]) {
    const overlayEl = document.getElementById(overlay);
    const panelEl = document.getElementById(panel);
    // Geometry only: show the overlay and measure it, with and without the keyboard.
    overlayEl.classList.add('visible');
    const free = panelEl.getBoundingClientRect();
    root.style.setProperty('--visible-height', `${visible}px`);
    const overlayRect = overlayEl.getBoundingClientRect();
    const rect = panelEl.getBoundingClientRect();
    out[overlay] = {
      freeBottom: Math.round(free.bottom),
      overlayHeight: Math.round(overlayRect.height),
      panelTop: Math.round(rect.top),
      panelBottom: Math.round(rect.bottom),
      scrolls: panelEl.scrollHeight > panelEl.clientHeight + 1,
    };
    root.style.removeProperty('--visible-height');
    overlayEl.classList.remove('visible');
  }
  return out;
}, VISIBLE);
console.log(JSON.stringify(results, null, 1));

let pass = true;
for (const [name, r] of Object.entries(results)) {
  const ok = r.overlayHeight === VISIBLE && r.panelTop >= 0 && r.panelBottom <= VISIBLE;
  console.log(`${name}: overlay is the visible height and the panel ends above the keyboard (should be true):`, ok);
  if (!ok) pass = false;
}
await finish(browser, { pass, label: 'Every centred modal with a form fits above a phone keyboard (#5183)', errors });
