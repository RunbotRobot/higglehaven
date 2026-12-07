// #5120: an admin buying from a seller who has not finished payouts takes the no-card path (worker/lib/purchase-creation.js,
// resolvePurchaseTarget, #653): the order is recorded, nothing is charged and no payment sheet opens. Only an admin can reach
// it, but when the owner tested their own 50-cent product it read exactly like a real purchase (confetti, "Yours now"), so
// the Buy confirmation and My purchases say in one plain sentence that it is a test.
export const TEST_PURCHASE_SENTENCE = 'This seller has not set up payouts, so this is a test purchase: no card is asked for and nothing is charged.';
export const TEST_PURCHASE_NOTE = 'Test purchase: no card was asked for and nothing was charged.';

// An order for money that never went through a card: it has a price and no payment on record. (A free product has no price,
// and every card payment, a basket line included, carries its payment id.)
export function isTestPurchase(purchase) {
  return (Number(purchase?.totalCents) || 0) > 0 && !purchase?.paymentIntentId;
}
