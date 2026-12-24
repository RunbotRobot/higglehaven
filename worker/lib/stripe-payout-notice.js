// #4499 (No silent loss): a payout that stops is money waiting, so the person
// is told. Fired when the stored Stripe status moves from `complete` to
// anything else; a repeat of the same event finds the stored status already
// changed and says nothing. Best-effort, like every other notice: it never
// affects the status write that came before it. Plain words, no Stripe
// requirement names (those are on Sell > Payouts).
import { fireNotification } from './notifications.js';
import { payoutsRequiredToCharge } from './payouts-to-charge.js';
import { sellerOnSaleAsHeld } from './held-sales.js'; // #5272
import { heldMaxDays } from './held-sales-state.js';

export const PAYOUT_SETUP_NOTICE = 'Stripe needs more information before it can pay you out. Open Payouts to finish.';
// #5160: for a seller whose priced products go off sale with it, the same notice says so ("No silent loss": nothing leaves sale without being told).
export const PAYOUT_SETUP_NOTICE_PRICED = 'Stripe needs more information before it can pay you out. Your priced products are not on sale until then. Open Payouts to finish.';

// The seller's products a payout account puts on or takes off sale: priced, still listed, not removed for a policy violation.
async function pricedProductCount(db, sellerId) {
  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM catalog_templates WHERE seller_id = ? AND price_cents > 0 AND delisted_at IS NULL AND flagged_hidden_at IS NULL',
  ).bind(sellerId).first();
  return row?.n ?? 0;
}

// `rows` are the sellers/builders rows (with their table) that held this
// Stripe account, read BEFORE the status write. `previousStatus` is what they
// stored then. One notice per owning builder, even when the same account sits
// on both a seller and a builder row.
export async function notifyPayoutSetupNeedsAttention(db, accountId, owners, newStatus, env = null) {
  if (newStatus === 'complete') return;
  // #4498: a seller's notice opens the Payouts leaf on a tap ('payouts'); a builder-only account's own
  // payout account (higgle redemptions) has no such leaf, so its notice has no door.
  const kinds = new Map();
  try {
    for (const { table, row } of owners) {
      if (row.stripe_onboarding_status !== 'complete') continue;
      if (table === 'builders') {
        if (!kinds.has(row.builder_id)) kinds.set(row.builder_id, null);
      } else {
        const owner = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(row.user_id).first();
        if (owner) kinds.set(owner.builder_id, { kind: 'payouts', sellerId: row.seller_id });
      }
    }
    for (const [builderId, entry] of kinds) {
      const kind = entry === null ? null : entry.kind;
      // #5160: a seller whose priced products are not on sale without payouts is told that too (only while the rule is on).
      // #5272: with held sales on, a seller whose set-up needs more information is still sold from (their share is held), so the notice
      // must not say their products are off sale; it does when something has taken them off sale (Stripe stopped the account, a cap, ...).
      const priced = entry?.sellerId && env && payoutsRequiredToCharge(env) && await pricedProductCount(db, entry.sellerId) > 0
        && !(await sellerOnSaleAsHeld(env, db, { seller_id: entry.sellerId, stripe_onboarding_status: newStatus }, heldMaxDays(env)));
      await fireNotification(db, builderId, priced ? PAYOUT_SETUP_NOTICE_PRICED : PAYOUT_SETUP_NOTICE, null, kind);
    }
  } catch (err) {
    console.error('notifyPayoutSetupNeedsAttention failed', accountId, err);
  }
}

// #5160: the other direction. When a seller's payout account becomes complete, the priced products that were waiting for it are on sale
// with no further step, and the seller is told once, with the count. Fired from the same two places as the notice above, from the rows
// read BEFORE the status write: only a seller whose stored status was not `complete` and who has a priced product hears it, and a repeat of
// the same event finds the status already moved and says nothing. Only while the rule is on (with it off, nothing was ever waiting).
// Best-effort, like every other notice.
export async function notifyProductsNowOnSale(db, env, accountId, owners, newStatus) {
  if (newStatus !== 'complete' || !payoutsRequiredToCharge(env)) return;
  try {
    for (const { table, row } of owners) {
      if (table !== 'sellers' || row.stripe_onboarding_status === 'complete') continue;
      // #5272: with held sales on, a seller who was being sold from while setting up had nothing waiting to go on sale; what they hear
      // instead is the late Transfer's own notice, if anything was held. `row` is the row read before the status write.
      if (await sellerOnSaleAsHeld(env, db, row, heldMaxDays(env))) continue;
      const count = await pricedProductCount(db, row.seller_id);
      if (count === 0) continue;
      const owner = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(row.user_id).first();
      if (!owner) continue;
      const message = count === 1 ? 'Your payouts are set up. 1 product is now on sale.' : `Your payouts are set up. ${count} products are now on sale.`;
      await fireNotification(db, owner.builder_id, message, null, 'products');
    }
  } catch (err) {
    console.error('notifyProductsNowOnSale failed', accountId, err);
  }
}
