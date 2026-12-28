// #5921 leaf 6: the site emails the operator when a card dispute opens, so the 7 to 21 days to answer one are not found by looking at the
// admin Disputes panel. The mechanism and the daily cap are those of #5320 (worker/lib/operator-alerts.js); its own switch, kind 'dispute_opened'.
// What it says: the product, the seller's shop name, the amount, when evidence is due, and a link. Nothing about the buyer: never an email address, a card
// or a name. One email per dispute (the dispute's id is its once-only key), however many lines of a cart it reaches or times Stripe redelivers it.
// Sent after the order is marked, so a redelivered event that finds it already marked sends nothing; a failure here never reaches the webhook.
import { appBaseUrl, sendEmail } from '../index.js';
import { renderEmail } from './email-layout.js';
import { claimOperatorAlertSlot, operatorAlertRecipients, operatorAlertSwitchedOn } from './operator-alerts.js';
import { utcDayText } from '../../shared/date-text.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

export function disputeAlertMessage({ productName, sellerName, amountCents, evidenceDueBy }, siteUrl) {
  const due = utcDayText(evidenceDueBy);
  return {
    subject: `higglehaven: a card dispute was opened over ${productName || 'a sale'}`,
    ...renderEmail({
      heading: 'A card dispute was opened',
      paragraphs: [
        `Product: ${productName || 'a sale'}${sellerName ? `, sold by ${sellerName}` : ''}.${Number.isInteger(amountCents) && amountCents > 0 ? ` Amount: ${money(amountCents)}.` : ''}`,
        due
          ? `Evidence is due ${due}. It is sent for you from the order's record once the order has shipped.`
          : 'Evidence is due within the provider\'s window; it is sent for you from the order\'s record once the order has shipped.',
        'The Disputes panel of the admin dashboard has the rest.',
      ],
      action: { label: 'Open the Disputes panel', url: `${siteUrl}/admin/dashboard` },
    }),
  };
}

// Resolves to true when an email was handed to the sender. Never throws.
export async function operatorDisputeAlert(env, db, purchase, dispute) {
  try {
    if (!env.RESEND_API_KEY) return false;
    const disputeId = typeof dispute?.id === 'string' ? dispute.id : '';
    if (!disputeId) return false;
    if (!(await operatorAlertSwitchedOn(db, 'dispute_opened'))) return false;
    const to = await operatorAlertRecipients(db);
    if (to.length === 0) return false;
    // A slot under the daily cap that no earlier email for this dispute holds; over the cap the Disputes panel still lists it.
    if (!(await claimOperatorAlertSlot(db, `dispute:${disputeId}`))) return false;
    const message = disputeAlertMessage({
      productName: purchase.product_name,
      sellerName: purchase.seller_name,
      amountCents: Number.isInteger(dispute.amount) ? dispute.amount : null,
      evidenceDueBy: Number.isFinite(dispute.evidence_details?.due_by) ? new Date(dispute.evidence_details.due_by * 1000).toISOString() : null,
    }, appBaseUrl(env));
    const results = await Promise.all(to.map((address) => sendEmail(env, { to: address, ...message })));
    return results.some(Boolean);
  } catch (error) {
    console.error('operatorDisputeAlert failed', error);
    return false;
  }
}
