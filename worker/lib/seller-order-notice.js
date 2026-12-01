// #4980: the seller is told when an order is waiting to ship. writePurchaseRow only ever told the hosting builder
// ("sold ... you earned"), and the seller is a different person wherever the product stands on someone else's lándlet,
// so they had no notice, email or badge that an order existed; a seller who never ships loses the order's money to the
// refund sweep ("No silent loss"). The reversal paths already tell the seller (notifySellerOfSaleChange, #3072).
import { fireNotification } from './notifications.js';
import { purchaseProductName } from './purchase-record.js';

// One notice to the seller's builder (sellers.user_id -> builders.user_id, the same resolution notifySellerOfSaleChange
// uses), kind `orders` so a tap opens Orders. Called by the caller only for a physical order (a digital good has nothing
// to ship) and only after the purchase write has committed. It names no amount and no address (the address is read in
// Orders only), and the product by the order's own recorded name, never the live catalog row (#3776).
// When the seller's builder is the hosting builder, they were just told of the sale by a notice that also opens
// Orders, so a second one is not sent. Best-effort: a missing seller or builder, or a failed notification, never
// affects the purchase.
export async function notifySellerOfNewOrder(db, { purchaseId, sellerId, quantity, hostBuilderId }) {
  try {
    if (!sellerId || !purchaseId) return;
    const owner = await db.prepare(`
      SELECT b.builder_id AS builder_id FROM sellers s
      JOIN builders b ON b.user_id = s.user_id
      WHERE s.seller_id = ?
    `).bind(sellerId).first();
    if (!owner || owner.builder_id === hostBuilderId) return;
    const name = (await purchaseProductName(db, { purchase_id: purchaseId })) || 'A product';
    await fireNotification(db, owner.builder_id,
      `"${name}" (${quantity}x) was bought and is ready to ship. Open Orders to see where it goes.`, null, 'orders');
  } catch (err) {
    console.error('notifySellerOfNewOrder failed', purchaseId, err);
  }
}
