// #5120: an admin buying from a seller who has not finished payouts takes the no-card path (worker/lib/purchase-creation.js,
// resolvePurchaseTarget, #653): the order is recorded, nothing is charged and no payment sheet opens. Only an admin can reach
// it, but when the owner tested their own 50-cent product it read exactly like a real purchase (confetti, "Yours now"), so
// the Buy confirmation and My purchases say in one plain sentence that it is a test.
// #5493: what is true of the seller, by the quote's `payoutsState`: no payout account at all, one Stripe still needs a step for, or one
// Stripe is checking. The tail is the same: it is a test, no card, nothing charged.
const TEST_TAIL = 'so this is a test purchase: no card is asked for and nothing is charged.';
export function testPurchaseSentence(payoutsState) {
  if (payoutsState === 'needs_step') return `This seller's payouts are not finished yet (one more step is waiting), ${TEST_TAIL}`;
  if (payoutsState === 'checking') return `This seller's payouts are still being checked, ${TEST_TAIL}`;
  return `This seller has not set up payouts, ${TEST_TAIL}`;
}
export const TEST_PURCHASE_SENTENCE = testPurchaseSentence('none');
export const TEST_PURCHASE_NOTE = 'Test purchase: no card was asked for and nothing was charged.';

// An order for money that never went through a payment. The server says which (`testPurchase` on each row of
// GET /api/purchases/mine: a price above 0 and no payment on record). #5534: this used to be worked out here from a
// `paymentIntentId` the route never sent, so every paid order, a real card payment included, was called a test.
export function isTestPurchase(purchase) {
  return purchase?.testPurchase === true;
}

// #5814: an order bought on a tab that has not been collected yet (`onTab` on the row). It is the shopper's and its seller has been
// paid; the shopper's card is charged for it when the tab is collected.
export const ON_TAB_NOTE = 'On your tab: your card has not been charged for this yet.';
export function isOnTab(purchase) {
  return purchase?.onTab === true;
}
