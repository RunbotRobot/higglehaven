// #5160 (owner, 2026-12-08): charging needs payouts, giving away does not. A seller whose payout account is not complete
// cannot save a product with a price above 0, new or changed from free (a free product moves no money, so it is never
// refused here). The refusal carries a code the client turns into one plain sentence on the price step, so a stale page
// cannot get round it; nothing is ever saved as priced-but-not-on-sale. An admin is exempt, as on the purchase path (the
// no-card test purchase), so the fleet and the owner can still prepare test products.
//
// On unless PAYOUTS_REQUIRED_TO_CHARGE is the string 'false' (the vitest bindings and e2e/run-all.mjs pin it off for the
// many fixtures that seed priced products for sellers with no payout account; the tests of this rule turn it on).
import { HttpError, ERROR_CODES } from './http.js';

export function payoutsRequiredToCharge(env) {
  return env?.PAYOUTS_REQUIRED_TO_CHARGE !== 'false';
}

// `previousPriceCents` is the price the product has now (null for a new one); an unchanged price is not a new charge, so
// editing a priced product's name or size is never blocked by this.
export async function assertSellerCanCharge(db, env, sellerId, priceCents, previousPriceCents = null) {
  if (!payoutsRequiredToCharge(env)) return;
  if (!sellerId || !(priceCents > 0) || priceCents === previousPriceCents) return;
  const seller = await db.prepare(
    `SELECT sellers.stripe_onboarding_status, users.is_admin
       FROM sellers LEFT JOIN users ON users.user_id = sellers.user_id
      WHERE sellers.seller_id = ?`,
  ).bind(sellerId).first();
  if (!seller) return; // a seller that no longer exists is not this rule's case (assertReferenceExists answers it)
  if (seller.is_admin) return;
  if (seller.stripe_onboarding_status === 'complete') return;
  throw new HttpError('Set up payouts before charging for a product.', 403, { code: ERROR_CODES.PAYOUTS_REQUIRED_TO_CHARGE });
}
