// #4648 (Disputes 1/3): the record of a Stripe dispute on a purchase. Written from the reversal webhook events the
// Worker already receives (charge.dispute.funds_withdrawn opens it, funds_reinstated marks it won); data.object is
// Stripe's Dispute. This moves no money and sends nothing to anyone: the clawback and its reversal are the purchase's
// own columns, handled by the code around the call. A failed write here is logged and never stops that code.
import { json } from './http.js';
import { requireAdmin } from './auth.js';

const OPEN = 'open';
const WON = 'won';
const LOST = 'lost';

function isoFromUnixSeconds(seconds) {
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

function textOrNull(value, max = 80) {
  return typeof value === 'string' && value ? value.slice(0, max) : null;
}

export function disputeFeeCents(dispute) {
  const fees = (Array.isArray(dispute?.balance_transactions) ? dispute.balance_transactions : []).map((b) => Number(b?.fee)).filter((n) => Number.isInteger(n) && n > 0);
  return fees.length ? Math.max(...fees) : null;
}

// The row for one dispute event, or null when the event does not name a dispute.
export function disputeRowFromEvent(event) {
  const object = event?.data?.object;
  if (!object || typeof object.id !== 'string' || !object.id) return null;
  const won = event.type === 'charge.dispute.funds_reinstated';
  return {
    disputeId: object.id,
    reason: textOrNull(object.reason),
    amountCents: Number.isInteger(object.amount) ? object.amount : null,
    status: textOrNull(object.status),
    evidenceDueBy: isoFromUnixSeconds(object.evidence_details?.due_by),
    outcome: won ? WON : event.type === 'charge.dispute.closed' ? (object.status === 'lost' ? LOST : object.status === 'won' ? WON : OPEN) : OPEN,
    // #5921: the provider's charge for the dispute, in cents; null when the event carries no balance transactions.
    feeCents: disputeFeeCents(object),
    lastEventAt: Number.isFinite(event.created) ? event.created : null,
  };
}

// One statement: a new dispute is inserted; a known one is updated only by an event no older than the one it holds.
// A won dispute is never reopened by a stale withdrawal (the caller already drops those, this is the second guard).
export async function recordDisputeEvent(db, purchase, event) {
  const row = disputeRowFromEvent(event);
  if (!row) return;
  try {
    await db.prepare(`
      INSERT INTO purchase_disputes (dispute_id, purchase_id, reason, amount_cents, status, evidence_due_by, outcome, last_event_at, fee_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (dispute_id) DO UPDATE SET
        reason = COALESCE(excluded.reason, purchase_disputes.reason),
        amount_cents = COALESCE(excluded.amount_cents, purchase_disputes.amount_cents),
        status = COALESCE(excluded.status, purchase_disputes.status),
        evidence_due_by = COALESCE(excluded.evidence_due_by, purchase_disputes.evidence_due_by),
        outcome = CASE WHEN ? = 1 AND excluded.outcome = 'open' THEN purchase_disputes.outcome ELSE excluded.outcome END,
        fee_cents = COALESCE(excluded.fee_cents, purchase_disputes.fee_cents),
        last_event_at = excluded.last_event_at
      WHERE purchase_disputes.last_event_at IS NULL OR excluded.last_event_at IS NULL
        OR purchase_disputes.last_event_at <= excluded.last_event_at
    `).bind(row.disputeId, purchase.purchase_id, row.reason, row.amountCents, row.status, row.evidenceDueBy, row.outcome, row.lastEventAt, row.feeCents, event.type === 'charge.dispute.closed' ? 1 : 0).run();
  } catch (err) {
    console.error('Could not record a dispute (the purchase was handled regardless):', err);
  }
}

// #4651 (Disputes 3/3): what the seller sees of a dispute on one of their orders. The seller reads the reason (in words),
// the amount, when Stripe stops taking evidence, whether any went, and how it stands; nothing internal (no error text).
export function disputeFromRow(row) {
  return {
    disputeId: row.dispute_id,
    reason: row.reason ?? null,
    amountCents: row.amount_cents ?? null,
    evidenceDueBy: row.evidence_due_by ?? null,
    outcome: row.outcome,
    evidenceSent: !!row.evidence_submitted_at,
    openedAt: row.opened_at,
  };
}

// The newest dispute of each of these purchases, as a Map keyed by purchase id (a purchase can go through more than one
// cycle; the latest is the one that matters). Chunked under D1's bound-parameter limit.
export async function latestDisputesByPurchase(db, purchaseIds) {
  const latest = new Map();
  const ids = [...new Set(purchaseIds)];
  for (let at = 0; at < ids.length; at += 90) {
    const chunk = ids.slice(at, at + 90);
    const { results } = await db.prepare(
      `SELECT * FROM purchase_disputes WHERE purchase_id IN (${chunk.map(() => '?').join(',')}) ORDER BY opened_at ASC, dispute_id ASC`,
    ).bind(...chunk).all();
    for (const row of results) latest.set(row.purchase_id, disputeFromRow(row));
  }
  return latest;
}

// #4651: the admin dashboard's list of disputes, open ones first and the soonest due date first. Full admin only: an
// order's seller, product and evidence are closed to a look-only admin like every other order read (worker/admin-viewer
// test). Built for today's size, as the owner's tools are: the newest 200, and totalCount says when there are more; past
// that this needs paging (#4060's rule). evidenceError is shown here and never to the seller.
export const ADMIN_DISPUTES_LIMIT = 200;

// #5921 leaf 6: what higglehaven is out, or owes, because of card disputes, in cents, over every dispute (one aggregate over the two
// tables, built for today's size like the list). Read from the records, never typed:
//   notTakenBackCents    a seller's share a dispute's opening could not take back at Stripe (the whole share when Stripe refused, the
//                        rest when it took part): the platform bears it unless the seller's later sales make it up. Not counted once the
//                        dispute is won: Stripe returned the whole amount to the platform then
//   waitingPutBackCents  taken from a seller who then won, not yet sent back: money the platform owes them
//   feesWonCents         the provider's fee on disputes that were won; it is generally not returned, and the platform carries it
//   feesLostCents        the provider's fee on disputes that were lost; the platform carries it until leaf 3 charges it to the seller
// owedBySellersCents (#5921 leaf 3) is the part of feesLostCents that a seller owes and has not paid: a receivable, still carried by the platform until collected.
// exposureCents is the sum of the four: what the platform is holding or has absorbed today.
export async function disputeExposure(db) {
  const recoveries = await db.prepare(`
    SELECT COUNT(*) AS n,
      COALESCE(SUM(recovered_cents), 0) AS taken,
      -- A won dispute returned the whole disputed amount to the platform, so what its opening could not take back is no loss.
      COALESCE(SUM(CASE WHEN r.recovery_state IN ('partly', 'not_recovered') AND COALESCE(d.outcome, 'open') != 'won'
        THEN MAX(r.seller_share_cents - r.recovered_cents, 0) ELSE 0 END), 0) AS not_taken,
      COALESCE(SUM(CASE WHEN r.put_back_state = 'waiting' THEN r.recovered_cents ELSE 0 END), 0) AS waiting
    FROM dispute_recoveries r LEFT JOIN purchase_disputes d ON d.dispute_id = r.dispute_id
  `).first();
  const fees = await db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN d.outcome = 'won' THEN d.fee_cents ELSE 0 END), 0) AS won,
           COALESCE(SUM(CASE WHEN d.outcome = 'lost' THEN d.fee_cents ELSE 0 END), 0) AS lost
    FROM purchase_disputes d LEFT JOIN purchases p ON p.purchase_id = d.purchase_id
    WHERE d.fee_cents > 0 AND COALESCE(p.payment_method, 'card') != 'bank'
  `).first(); // a returned bank payment's fee is in the bank returns list
  const debts = await db.prepare("SELECT COALESCE(SUM(fee_cents - collected_cents), 0) AS owed FROM seller_debts WHERE state = 'open'").first();
  const notTakenBackCents = recoveries?.not_taken ?? 0;
  const waitingPutBackCents = recoveries?.waiting ?? 0;
  const feesWonCents = fees?.won ?? 0;
  const feesLostCents = fees?.lost ?? 0;
  return {
    recordedCount: recoveries?.n ?? 0,
    takenBackCents: recoveries?.taken ?? 0,
    notTakenBackCents, waitingPutBackCents, feesWonCents, feesLostCents,
    exposureCents: notTakenBackCents + waitingPutBackCents + feesWonCents + feesLostCents,
    // #5921 leaf 3: of the lost disputes' fees in exposureCents, what sellers owe and have not paid (a debt, not a loss, until it is written off).
    owedBySellersCents: debts?.owed ?? 0,
  };
}

export async function handleAdminPurchaseDisputes(request, db) {
  await requireAdmin(request, db);
  const { results } = await db.prepare(`
    SELECT d.*, p.product_name, p.seller_name, p.shipped_at, p.tracking_number, p.is_digital_good, p.payment_method,
      r.recovery_state AS rec_state, r.seller_share_cents AS rec_share_cents, r.recovered_cents AS rec_recovered_cents,
      r.put_back_state AS rec_put_back_state, r.put_back_cents AS rec_put_back_cents,
      (SELECT SUM(fee_cents) FROM seller_debts s WHERE s.dispute_id = d.dispute_id) AS debt_cents,
      (SELECT SUM(fee_cents - collected_cents) FROM seller_debts s WHERE s.dispute_id = d.dispute_id AND s.state = 'open') AS debt_open_cents
    FROM purchase_disputes d LEFT JOIN purchases p ON p.purchase_id = d.purchase_id
      LEFT JOIN (
        -- One row per dispute: a cart's dispute has a recovery for each line (its own seller), shown here as their sum.
        SELECT dispute_id, COUNT(*) AS lines, SUM(seller_share_cents) AS seller_share_cents, SUM(recovered_cents) AS recovered_cents,
          SUM(put_back_cents) AS put_back_cents,
          CASE WHEN MIN(recovery_state) = MAX(recovery_state) THEN MIN(recovery_state) ELSE 'partly' END AS recovery_state,
          CASE WHEN SUM(put_back_state = 'waiting') > 0 THEN 'waiting' WHEN SUM(put_back_state = 'sent') > 0 THEN 'sent'
               WHEN SUM(put_back_state = 'none') > 0 THEN 'none' END AS put_back_state
        FROM dispute_recoveries GROUP BY dispute_id
      ) r ON r.dispute_id = d.dispute_id
    ORDER BY (d.outcome = 'open' AND COALESCE(p.payment_method, 'card') != 'bank') DESC, d.evidence_due_by IS NULL, d.evidence_due_by ASC, d.opened_at DESC
    LIMIT ?
  `).bind(ADMIN_DISPUTES_LIMIT).all();
  const total = await db.prepare('SELECT COUNT(*) AS count FROM purchase_disputes').first();
  const exposure = await disputeExposure(db);
  return json({
    disputes: results.map((row) => ({
      ...disputeFromRow(row),
      purchaseId: row.purchase_id,
      productName: row.product_name ?? null,
      sellerName: row.seller_name ?? null,
      status: row.status ?? null,
      evidenceError: row.evidence_error ?? null,
      shipped: !!row.shipped_at,
      hasTracking: !!row.tracking_number,
      isDigitalGood: !!row.is_digital_good,
      // #5141: a bank payment returned by the buyer's bank. It is final at once (nothing to answer, no evidence), so it is
      // not among the open ones that come first; its money is in the bank returns list (GET /api/auth/admin-bank-returns).
      paidByBank: row.payment_method === 'bank',
      // #5921 leaf 6: what this dispute took from the seller at Stripe, and what was sent back on a win. Null when nothing was taken
      // for it (the switch was off when it opened, or it is a bank return, whose money is in the bank returns list).
      recovery: row.rec_state ? {
        state: row.rec_state, sellerShareCents: row.rec_share_cents, takenBackCents: row.rec_recovered_cents,
        putBackState: row.rec_put_back_state ?? null, putBackCents: row.rec_put_back_cents,
      } : null,
      // #5921 leaf 3: the provider's fee on a lost dispute, owed by its seller(s): the whole of it, and what is still uncollected. Null when none is recorded.
      sellerDebt: row.debt_cents ? { feeCents: row.debt_cents, owedCents: row.debt_open_cents ?? 0 } : null,
    })),
    exposure,
    totalCount: total.count,
    limit: ADMIN_DISPUTES_LIMIT,
  });
}
