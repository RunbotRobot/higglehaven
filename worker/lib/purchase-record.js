// #3776: an order is its own record. What a purchase says it bought is the
// product_name / product_kind / seller_name copied onto the row when the
// purchase was made (migration 0230), never the live catalog row, so a seller
// deleting or renaming the product, or leaving, cannot change an old order.
//
// What an order with nothing surviving reads as. It has no bracketed
// placeholder: the order still shows its own date and price beside this.
export const ORPHANED_PRODUCT_NAME = 'A product the seller has since deleted';
export const ORPHANED_SELLER_NAME = 'A seller who has since left';

// The recorded name for a purchase, or null when none survives. Takes the
// purchase row if the caller already has product_name on it, else reads it.
export async function purchaseProductName(db, purchase) {
  if (purchase && typeof purchase.product_name === 'string' && purchase.product_name) return purchase.product_name;
  if (!purchase?.purchase_id) return null;
  const row = await db.prepare('SELECT product_name FROM purchases WHERE purchase_id = ?').bind(purchase.purchase_id).first();
  if (row?.product_name) return row.product_name;
  // An order made before the record existed and not yet backfilled: the live
  // row is still the best source.
  const live = await db.prepare('SELECT name FROM catalog_templates WHERE template_id = ?').bind(purchase.template_id).first();
  return live?.name || null;
}

// #4340: what a real-money refund actually sends back to the buyer. The owner's 2026-09-10 ruling on #651
// (see purchase-lifecycle.js) keeps 1% back so a refund can never reverse a cashed-out commission in full, so
// the figure shown to the seller has to be this one, from one definition, not the order's total.
export const REFUND_PAYOUT_RATE = 0.99;
// #4603: an order's total includes its shipping (one price, commission on all of it), so the refund is 99% of that one amount.
export function refundAmountCents(totalCents) {
  return Math.round(totalCents * REFUND_PAYOUT_RATE);
}

// #5258: the product's description and detail rows as they were when it was bought, copied onto the order with it (migration 0312).
// Said only when the order has them: an order made before, or of a product with neither, answers nothing. Never read from the live product.
export function orderProductText(row) {
  const out = {};
  if (typeof row.product_description === 'string' && row.product_description) out.description = row.product_description;
  if (typeof row.product_specs_json === 'string' && row.product_specs_json) {
    try {
      const specs = JSON.parse(row.product_specs_json);
      if (Array.isArray(specs) && specs.length > 0) out.specs = specs;
    } catch { /* a value that is not JSON is not said */ }
  }
  return out;
}
