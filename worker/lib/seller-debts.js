// #5921 leaf 3, slice 1: what a seller owes for a card dispute they lost (migration 0324). RECORD ONLY: nothing here moves money.
//
// The provider debits its fee (about $15) from the platform when a dispute opens and, outside a few countries, does not return it, won or lost.
// The owner's decision: "a lost dispute's $15 goes to the seller". So when a dispute closes LOST, each seller whose sale it reached (a dispute_recoveries
// row, which exists only if the dispute cost was on the seller when it opened) owes the fee, or their part of it when a cart held several sellers' lines.
// A dispute that is won costs the seller nothing and records no debt. Collecting it is the next slice; until it exists the debt only shows in the admin
// disputes list, and the platform carries the fee, as its exposure already says.
import { disputeCostToSellerEnabled } from './dispute-recovery.js';
import { notifySellerOfSaleChange } from './purchase-lifecycle.js';
import { formatCents } from '../../shared/money.js';

// #5921 leaf 3, slice 3 (No silent loss): the seller is told when a debt is made, and again each time some of it is taken. Plain words about what
// the person sees; a tap opens Orders (the sibling dispute notices). Both are best-effort like theirs: a failure to notify never undoes the debt.
export function sellerDebtOpenedNotice(feeCents) {
  return (name) => `A dispute over a sale of "${name}" was decided against you. The card companies charged higglehaven ${formatCents(feeCents)} for it, and that is yours to cover. It will be taken from what you were sent for your earlier sales, up to that amount and no more. Open Orders to see it.`;
}

export function sellerDebtCollectedNotice({ takenCents, feeCents, leftCents }) {
  return (name) => leftCents > 0
    ? `${formatCents(takenCents)} of the ${formatCents(feeCents)} dispute fee for a sale of "${name}" was taken from what you were sent for earlier sales. ${formatCents(leftCents)} is still owed and will be taken from your next sales. Open Orders to see it.`
    : `${formatCents(takenCents)} was taken from what you were sent for earlier sales, which pays the ${formatCents(feeCents)} dispute fee for a sale of "${name}" in full. Nothing more is owed. Open Orders to see it.`;
}

// Tells the seller about one of their debts. `message` is a function of the product's name, as notifySellerOfSaleChange takes.
export async function notifySellerOfDebt(db, debt, message) {
  // Best effort, like the notice it wraps (#5921, from the second read of #5973): the order lookup is inside the try too, so a database error
  // there can never stop the debt being recorded or the collector's write, which both call this after their own write has landed.
  try {
    const order = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(debt.purchase_id).first();
    if (!order) return;
    await notifySellerOfSaleChange(db, { ...order, seller_id: debt.seller_id }, message);
  } catch (err) {
    console.error('notifySellerOfDebt failed', debt.purchase_id, err);
  }
}

// Pure: split `feeCents` among sellers in proportion to their shares of the dispute, to the cent, the remainder going to the biggest share (ties: the
// first). `shares` is [{ sellerId, shareCents }]; a seller with nothing at stake owes nothing, and with nobody at stake nobody owes. The parts always sum
// to the fee, so no seller is charged more, and the platform is never left holding a rounding cent of a fee it decided to pass on.
export function splitFee(feeCents, shares) {
  const owing = shares.filter((s) => s.shareCents > 0);
  if (!(feeCents > 0) || owing.length === 0) return [];
  const total = owing.reduce((sum, s) => sum + s.shareCents, 0);
  const parts = owing.map((s) => ({ sellerId: s.sellerId, feeCents: Math.floor((feeCents * s.shareCents) / total) }));
  let top = 0;
  owing.forEach((s, i) => { if (s.shareCents > owing[top].shareCents) top = i; });
  parts[top].feeCents += feeCents - parts.reduce((sum, p) => sum + p.feeCents, 0);
  return parts.filter((p) => p.feeCents > 0);
}

// Called when a dispute closes lost. Reads the fee the dispute record holds (purchase_disputes.fee_cents, from the provider's own balance
// transaction) and the recovery rows, writes one debt per seller, and returns what it wrote. Safe to call again: a debt that exists is left alone, so a
// failure is NOT swallowed: it throws, the webhook answers with an error and Stripe redelivers the event, which writes whatever is still missing (the
// second read of #5968: a debt lost to one transient database failure would stay on the platform for good). Two limits, said plainly:
//   - It needs the switch on at the CLOSE (not only at the opening): turning DISPUTE_COST_TO_SELLER_ENABLED off while a dispute is open drops its debt.
//     That is the cautious direction, a new obligation on a seller is only made while the owner has it on.
//   - It needs a fee on the dispute record: an event that carried no balance transaction records no debt and nothing records it later.
export async function recordSellerDebtsForLostDispute(env, db, disputeId) {
  const written = [];
  if (!disputeCostToSellerEnabled(env) || typeof disputeId !== 'string' || !disputeId) return written;
  const dispute = await db.prepare('SELECT fee_cents, outcome FROM purchase_disputes WHERE dispute_id = ?').bind(disputeId).first();
  if (!dispute || dispute.outcome !== 'lost' || !(dispute.fee_cents > 0)) return written;
  const { results: rows } = await db.prepare(
    'SELECT purchase_id, seller_id, seller_share_cents FROM dispute_recoveries WHERE dispute_id = ? AND seller_id IS NOT NULL ORDER BY created_at, purchase_id',
  ).bind(disputeId).all();
  // One entry per seller: their shares over the dispute's lines added up, and the first of their lines as the debt's order.
  const bySeller = new Map();
  for (const row of rows) {
    const have = bySeller.get(row.seller_id) || { sellerId: row.seller_id, shareCents: 0, purchaseId: row.purchase_id };
    have.shareCents += Math.max(Number(row.seller_share_cents) || 0, 0);
    bySeller.set(row.seller_id, have);
  }
  for (const part of splitFee(dispute.fee_cents, [...bySeller.values()])) {
    const result = await db.prepare(`
      INSERT INTO seller_debts (dispute_id, seller_id, purchase_id, fee_cents) VALUES (?, ?, ?, ?)
      ON CONFLICT (dispute_id, seller_id) DO NOTHING
    `).bind(disputeId, part.sellerId, bySeller.get(part.sellerId).purchaseId, part.feeCents).run();
    if (result.meta.changes === 1) {
      written.push({ sellerId: part.sellerId, feeCents: part.feeCents });
      await notifySellerOfDebt(db, { purchase_id: bySeller.get(part.sellerId).purchaseId, seller_id: part.sellerId }, sellerDebtOpenedNotice(part.feeCents));
    }
  }
  return written;
}
