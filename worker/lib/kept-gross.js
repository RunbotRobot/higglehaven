// What an order still counts for once refunds are taken off, as SQL over `purchases`, in one place so every figure that totals orders
// counts the same way (the seller's yearly gross, #4997; the admin Users table, #5571).
//
// A refund reaches a purchase in two ways, and they are recorded differently. A refund made in Stripe's own dashboard, or part of one, is
// kept in `refunded_amount_cents` and leaves `refunded_at` empty until the whole order is gone. A refund made through the app (the seller's
// Refund button, a rule that cancels an order) sets `refunded_at` and `refund_gross_cents` (the gross it took) and does NOT touch
// `refunded_amount_cents`. A figure that reads only one of the two counts refunded orders as sold.

// What a purchase still counts toward its seller's gross. A purchase never refunded, or repaid by the platform (the seller was paid and
// keeps it), counts its total less any partial refund; a refunded one counts what the refund did not take: under rule (c) of #4982 a
// basket line refunded while its sibling stays leaves the seller the shipping that sibling still needs. A refund made before
// refund_gross_cents existed took the whole total, as it always read.
export function keptGrossSql(alias) {
  const p = alias ? `${alias}.` : '';
  return `CASE WHEN ${p}refunded_at IS NULL OR ${p}platform_refund_cents IS NOT NULL THEN ${p}total_cents - ${p}refunded_amount_cents
    ELSE ${p}total_cents - COALESCE(${p}refund_gross_cents, ${p}total_cents) END`;
}

// What a purchase still counts toward its buyer's spending: the same, except that an order the platform repaid is money back for the
// buyer whoever bore it, so it comes off here though the seller keeps it above.
export function keptSpendingSql(alias) {
  const p = alias ? `${alias}.` : '';
  return `CASE WHEN ${p}refunded_at IS NULL THEN ${p}total_cents - ${p}refunded_amount_cents
    ELSE ${p}total_cents - COALESCE(${p}refund_gross_cents, ${p}total_cents) END`;
}
