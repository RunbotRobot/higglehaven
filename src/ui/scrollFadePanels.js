// #5023 item 3: the panels that open as a modal box and scroll inside (not bud leaves, which src/ui/bud.js watches) fade their
// cut edge the same way a card and a leaf do. They are static boxes in index.html, so one pass at start-up covers them; none of
// them has its whole content cleared by code (their lists render into inner elements), so the two fade children stay put.
import { watchScrollFade } from './scrollFade.js';

const PANEL_IDS = [
  'my-purchases-modal-content',
  'notifications-modal-content',
  'friends-modal-content',
  'sign-posts-modal-content',
  'upload-modal-content',
  'refund-policy-modal-content',
  'feedback-modal-content',
  'auth-modal-content',
  'wordmark-modal-content',
  'sell-this-too-modal-content',
];

export function watchScrollingPanels() {
  for (const id of PANEL_IDS) {
    const el = document.getElementById(id);
    if (el) watchScrollFade(el);
  }
}
