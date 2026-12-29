// #3843 (part of #3539): the flower is one menu or leaf at a time, and Settings, Notices, Friends,
// My purchases and My lándlets are the panels a person opens from it. Opening one of them while
// another is up closes the other, so two never stand on the world together. Dialogs that are
// opened from inside a panel on purpose (a confirm, a direct message, the friends map) are not in
// this set and still stack over it.
export const BUD_PANEL_IDS = new Set([
  'settings-modal', 'notifications-modal', 'my-purchases-modal', 'friends-modal', 'my-lands-modal',
]);

// True when opening `nextEl` should first close `currentEl`: both are bud panels and they differ.
export function shouldCloseForNewPanel(currentEl, nextEl) {
  return Boolean(currentEl && nextEl && currentEl !== nextEl
    && BUD_PANEL_IDS.has(currentEl.id) && BUD_PANEL_IDS.has(nextEl.id));
}

// #5253 walk (higglehaven6, 2026-12-25): a panel opened from the flower was drawn over a product's card that was still open, and
// the card's words showed through the panel's pale body. "Two never stand on the world together" holds for a card too, so a
// bud panel opening says so on the document and the card closes. (An event, so this module and the modal stay free of the shop.)
export const BUD_PANEL_OPENED = 'bud-panel-opened';
// #5804: a leaf opening says so too, for what must step away when one does (the confirmation after a purchase). A product's card does
// not listen to this one: it stays under the cart's leaf, as it has.
export const BUD_LEAF_OPENED = 'bud-leaf-opened';
export function isBudPanel(el) {
  return Boolean(el && BUD_PANEL_IDS.has(el.id));
}
