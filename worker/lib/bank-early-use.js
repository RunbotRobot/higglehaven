// #5141 (part of #5126): an avatar or animation is the buyer's to use while their bank payment is on its way
// (migration 0289, design on the issue, 2026-12-17).
//
// Of everything sold, only an avatar and an animation are handed over by the app itself (a row in what the buyer owns). A
// bank payment is on its way for up to four business days and its order is made only when it arrives, so without this a
// shopper who paid by bank could not wear what they bought for days. Only the OWNERSHIP is granted early, recorded against
// the payment in `bank_early_grants`. No order exists, nobody is paid and nothing counts toward anyone's earnings until the
// payment arrives: every reader of an order is left as it was.
//
//   on its way   each avatar or animation the payment pays for is added to what the buyer owns, if the cap allows and
//                they do not own it already;
//   arrived      the order is written as usual and backs the ownership like any purchase; the early record is closed;
//   failed       the product leaves what they own (and comes off if they are wearing it), by the statements a refund uses;
//   arrived but with no order behind it (a line refunded at once because its seller was stopped): the same as failed.
//
// The cap: the open early grants of one account may add up to $25 until a bank payment of theirs has cleared, $100 after.
// "Cleared" is a bank payment that arrived and has an order still standing: one refunded at once (its seller was stopped), or
// refunded or returned since, has not shown that this account's bank payments end well.
// A payment that would go over is not early at all: its product arrives with the payment, as before, and nothing is refused.
// The sum is checked inside the grant's own write (one batch for the whole payment), so two payments started at the same
// moment cannot both pass it.
// And no early grant for an account whose most recent bank payment to end did not go through: a failed debit costs the
// platform a fee whether or not anything was handed over, and early use must not be a reason to start one.
// A grant row is kept when it ends, so the same payment tried again after a failure is not granted twice.
//
// Every step is one batch keyed on the payment and the product, and may be repeated.
export const EARLY_USE_CAP_BEFORE_FIRST_CLEARED_CENTS = 2500;
export const EARLY_USE_CAP_CENTS = 10000;

const TABLES = {
  avatar: { owned: 'owned_avatars', backing: 'owned_avatar_purchases', equipped: 'equipped_avatar_template_id' },
  animation: { owned: 'owned_animations', backing: 'owned_animation_purchases', equipped: 'equipped_animation_template_id' },
};

// The avatars and animations a payment pays for, as [{ templateId, kind, amountCents }], one entry per product.
async function wearablesPaidFor(db, paymentIntent) {
  const meta = paymentIntent.metadata;
  if (meta.basketOrderId) {
    const { results } = await db.prepare(`
      SELECT template_id AS templateId, MAX(is_avatar_category) AS isAvatar, MAX(is_animation_category) AS isAnimation, SUM(total_cents) AS amountCents
      FROM basket_order_lines
      WHERE basket_order_id = ? AND template_id IS NOT NULL AND (is_avatar_category = 1 OR is_animation_category = 1)
      GROUP BY template_id
    `).bind(meta.basketOrderId).all();
    return results.map((row) => ({ templateId: row.templateId, kind: row.isAvatar ? 'avatar' : 'animation', amountCents: Math.max(0, row.amountCents || 0) }));
  }
  const kind = meta.isAvatarCategory === 'true' ? 'avatar' : meta.isAnimationCategory === 'true' ? 'animation' : null;
  if (!kind || !meta.templateId) return [];
  return [{ templateId: meta.templateId, kind, amountCents: Number.isInteger(paymentIntent.amount) && paymentIntent.amount >= 0 ? paymentIntent.amount : 0 }];
}

// The most this account's open early grants may add up to, for a payment other than `paymentIntentId`: null when it gets
// no early use at all (see the cap, above).
async function earlyUseCapFor(db, userId, paymentIntentId) {
  const lastEnded = await db.prepare(
    "SELECT status FROM bank_payments WHERE user_id = ? AND status IN ('succeeded', 'failed') AND payment_intent_id != ? ORDER BY updated_at DESC, payment_intent_id DESC LIMIT 1",
  ).bind(userId, paymentIntentId).first();
  if (lastEnded?.status === 'failed') return null;
  const cleared = await db.prepare(`
    SELECT 1 AS found FROM bank_payments b
    WHERE b.user_id = ? AND b.status = 'succeeded' AND b.payment_intent_id != ?
      AND EXISTS (SELECT 1 FROM purchases p WHERE p.payment_intent_id = b.payment_intent_id AND p.refunded_at IS NULL)
    LIMIT 1
  `).bind(userId, paymentIntentId).first();
  return cleared ? EARLY_USE_CAP_CENTS : EARLY_USE_CAP_BEFORE_FIRST_CLEARED_CENTS;
}

// When a bank payment is on its way: grants its avatars and animations, all or none (one batch, and every product's row
// carries the same test: what this account's other payments have open, plus this whole payment, is inside the cap).
// `buyer` is { userId, builderId } as the payment's own record has them. A payment that already has a grant row (this call
// repeated, or the payment tried again after it failed) is left alone.
export async function grantEarlyUse(db, paymentIntent, buyer) {
  if (!buyer?.userId || !buyer?.builderId) return;
  const wearables = await wearablesPaidFor(db, paymentIntent);
  if (wearables.length === 0) return;
  if (await db.prepare('SELECT 1 AS found FROM bank_early_grants WHERE payment_intent_id = ? LIMIT 1').bind(paymentIntent.id).first()) return;
  const totalCents = wearables.reduce((sum, item) => sum + item.amountCents, 0);
  const capCents = await earlyUseCapFor(db, buyer.userId, paymentIntent.id);
  if (capCents === null || totalCents > capCents) return;
  const statements = [];
  for (const { templateId, kind, amountCents } of wearables) {
    const { owned } = TABLES[kind];
    statements.push(
      // The record first, and only for a product that exists, a buyer who exists, and one who does not own it already (so
      // what ends this grant can never take away something they owned before it).
      db.prepare(`
        INSERT INTO bank_early_grants (payment_intent_id, template_id, builder_id, user_id, kind, amount_cents)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM catalog_templates WHERE template_id = ?)
          AND EXISTS (SELECT 1 FROM builders WHERE builder_id = ?)
          AND NOT EXISTS (SELECT 1 FROM ${owned} WHERE builder_id = ? AND template_id = ?)
          AND (SELECT COALESCE(SUM(amount_cents), 0) FROM bank_early_grants WHERE user_id = ? AND ended_at IS NULL AND payment_intent_id != ?) + ? <= ?
        ON CONFLICT (payment_intent_id, template_id) DO NOTHING
      `).bind(paymentIntent.id, templateId, buyer.builderId, buyer.userId, kind, amountCents, templateId, buyer.builderId, buyer.builderId, templateId,
        buyer.userId, paymentIntent.id, totalCents, capCents),
      db.prepare(`
        INSERT OR IGNORE INTO ${owned} (builder_id, template_id, purchase_id)
        SELECT ?, ?, NULL
        WHERE EXISTS (SELECT 1 FROM bank_early_grants WHERE payment_intent_id = ? AND template_id = ? AND applied = 0)
      `).bind(buyer.builderId, templateId, paymentIntent.id, templateId),
      db.prepare('UPDATE bank_early_grants SET applied = 1 WHERE payment_intent_id = ? AND template_id = ? AND applied = 0').bind(paymentIntent.id, templateId),
    );
  }
  await db.batch(statements);
}

// When a bank payment ends, either way: closes its open grants. A product an order now backs (the payment arrived and the
// order granted it like any purchase) stays owned. One nothing backs (the payment failed, or arrived with no order behind
// that product) leaves what the buyer owns and comes off if worn. Returns how many products were taken away.
export async function endEarlyUse(db, paymentIntentId) {
  const { results } = await db.prepare(
    'SELECT template_id, builder_id, kind FROM bank_early_grants WHERE payment_intent_id = ? AND ended_at IS NULL AND applied = 1',
  ).bind(paymentIntentId).all();
  let withdrawn = 0;
  for (const grant of results) {
    const { owned, backing, equipped } = TABLES[grant.kind];
    const unbacked = `NOT EXISTS (SELECT 1 FROM ${backing} WHERE builder_id = ? AND template_id = ?)`;
    const [, removed] = await db.batch([
      // Closed first and only once: a second call finds no open grant, so it can never take the product from someone who
      // has since bought it properly and been refunded, or anything else.
      db.prepare("UPDATE bank_early_grants SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE payment_intent_id = ? AND template_id = ? AND ended_at IS NULL")
        .bind(paymentIntentId, grant.template_id),
      db.prepare(`DELETE FROM ${owned} WHERE builder_id = ? AND template_id = ? AND ${unbacked}`)
        .bind(grant.builder_id, grant.template_id, grant.builder_id, grant.template_id),
      db.prepare(`UPDATE builders SET ${equipped} = NULL WHERE builder_id = ? AND ${equipped} = ? AND ${unbacked}`)
        .bind(grant.builder_id, grant.template_id, grant.builder_id, grant.template_id),
    ]);
    if ((removed.meta?.changes ?? 0) > 0) withdrawn += 1;
  }
  return withdrawn;
}

// Whether this payment has handed its buyer something they can use now.
export async function hasOpenEarlyUse(db, paymentIntentId) {
  return !!(await db.prepare('SELECT 1 AS found FROM bank_early_grants WHERE payment_intent_id = ? AND ended_at IS NULL AND applied = 1 LIMIT 1').bind(paymentIntentId).first());
}
