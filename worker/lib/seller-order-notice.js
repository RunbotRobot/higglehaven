// #4980: the seller is told when an order is waiting to ship. writePurchaseRow only ever told the hosting builder
// ("sold ... you earned"), and the seller is a different person wherever the product stands on someone else's lándlet,
// so they had no notice, email or badge that an order existed; a seller who never ships loses the order's money to the
// refund sweep ("No silent loss"). The reversal paths already tell the seller (notifySellerOfSaleChange, #3072).
import { fireNotification } from './notifications.js';
import { purchaseProductName } from './purchase-record.js';
import { isUserSuspended } from './account-moderation.js';

const TAKE_IT_DOWN_ELSEWHERE = 'If you also listed it somewhere else, take it down there.';

// One notice to the seller's builder (sellers.user_id -> builders.user_id, the same resolution notifySellerOfSaleChange
// uses), kind `orders` so a tap opens Orders. Called by the caller only for a physical order (a digital good has nothing
// to ship) and only after the purchase write has committed. It names no amount and no address (the address is read in
// Orders only), and the product by the order's own recorded name, never the live catalog row (#3776).
// When the seller's builder is the hosting builder, they were just told of the sale by a notice that also opens
// Orders, so a second one is not sent. Best-effort: a missing seller or builder, or a failed notification, never
// affects the purchase.
// #4993: a basket line whose seller was suspended or closed between the payment and finalize is refunded whole, not paid
// (transferSellerShares), so a "ready to ship" notice for it would be wrong and would show a stopped seller a live order
// ("Nothing that isn't actively for sale is visible"). `skipIfSellerStopped` is set for a basket line, and (#5141) for one
// product paid by bank, which is refunded the same way when it arrives (worker/lib/bank-seller-stopped.js). One product paid
// by card still pays that seller (the window is seconds), so its notice stays.
export async function notifySellerOfNewOrder(db, { purchaseId, sellerId, quantity, hostBuilderId, skipIfSellerStopped = false }) {
  try {
    if (!sellerId || !purchaseId) return;
    const owner = await db.prepare(`
      SELECT b.builder_id AS builder_id, s.user_id AS user_id FROM sellers s
      JOIN builders b ON b.user_id = s.user_id
      WHERE s.seller_id = ?
    `).bind(sellerId).first();
    if (!owner) return;
    // #5906: a product with a stock of one, or the last of its stock, is off sale here the moment it sells (the stock check is atomic
    // in every way of buying). A reseller who also listed it elsewhere has to take it down there, so the seller is told so, in the notice
    // they get: the shipping notice below, or (when they host it themselves, and the sale notice already stands) one line of its own.
    const left = await db.prepare(`
      SELECT t.stock_quantity AS stock FROM purchases p JOIN catalog_templates t ON t.template_id = p.template_id WHERE p.purchase_id = ?
    `).bind(purchaseId).first();
    const lastOne = left?.stock === 0;
    if (owner.builder_id === hostBuilderId) {
      if (lastOne) {
        const own = (await purchaseProductName(db, { purchase_id: purchaseId })) || 'A product';
        await fireNotification(db, owner.builder_id, `"${own}" is now out of stock here. ${TAKE_IT_DOWN_ELSEWHERE}`, null, 'orders');
      }
      return;
    }
    if (skipIfSellerStopped) {
      const closed = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(sellerId).first();
      if (closed || await isUserSuspended(db, owner.user_id)) return;
    }
    const name = (await purchaseProductName(db, { purchase_id: purchaseId })) || 'A product';
    await fireNotification(db, owner.builder_id,
      `"${name}" (${quantity}x) was bought and is ready to ship. Open Orders to see where it goes.${lastOne ? ` That was the last one, so it is off sale here. ${TAKE_IT_DOWN_ELSEWHERE}` : ''}`, null, 'orders');
  } catch (err) {
    console.error('notifySellerOfNewOrder failed', purchaseId, err);
  }
}
