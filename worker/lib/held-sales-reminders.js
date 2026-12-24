// #5272: the reminders to a seller with sales held for them. One notice when the first sale is held and again as the oldest one reaches 7, 30
// and 60 days (HELD_REMINDER_DAYS), in the seller's own words: what is waiting and what to do. It is sent only while the seller's payout account
// is not complete (once it is, the late Transfer pays them and says so) and never blocks anything. Behind HELD_SALES_ENABLED, off.
import { HELD_STATES, HELD_REMINDER_DAYS, heldSalesEnabled, reminderDue, heldMaxDays, holdExpired, heldAgeDays } from './held-sales-state.js';
import { fireNotification } from './notifications.js';
import { formatCents } from '../../shared/money.js';

const DAY_MS = 86400000;
const BATCH = 50;

export function heldReminderMessage(heldCents, heldCount, dueDays) {
  const sales = heldCount === 1 ? '1 sale' : `${heldCount} sales`;
  const amount = formatCents(heldCents);
  return dueDays === 0
    ? `${amount} from ${sales} is waiting for you. Set up payouts to receive it.`
    : `${amount} from ${sales} is still waiting for you. Set up payouts to receive it.`;
}

// #5272: the one notice to a seller whose oldest held sale has passed the longest hold. Their priced products are "not on sale yet" again
// from that moment (heldStoppedSql), and this says so, with the limit and what lifts it.
export function heldStoppedMessage(heldCents, heldCount, maxDays) {
  const sales = heldCount === 1 ? '1 sale' : `${heldCount} sales`;
  const days = maxDays === 1 ? '1 day' : `${maxDays} days`;
  return `Your priced products are not on sale. ${formatCents(heldCents)} from ${sales} has waited more than ${days}. Set up payouts to receive it and sell again.`;
}

// The cron. Returns how many reminders were sent, and how many sellers were told that the longest hold has passed.
export async function sweepHeldReminders(env, now = Date.now()) {
  if (!heldSalesEnabled(env)) return { sent: 0, stoppedTold: 0 };
  const db = env.DB;
  const maxDays = heldMaxDays(env);
  const { results } = await db.prepare(`
    SELECT h.seller_id, s.user_id, MIN(h.created_at) AS oldest, COUNT(*) AS n, COALESCE(SUM(h.amount_cents), 0) AS cents, r.last_days, r.stopped_told_at
    FROM held_seller_shares h JOIN sellers s ON s.seller_id = h.seller_id LEFT JOIN held_share_reminders r ON r.seller_id = h.seller_id
    WHERE h.state = '${HELD_STATES.HELD}' AND COALESCE(s.stripe_onboarding_status, '') != 'complete'
    GROUP BY h.seller_id LIMIT ${BATCH}
  `).all();
  let sent = 0;
  let stoppedTold = 0;
  for (const row of results) {
    try {
      const ageDays = Math.max(0, Math.floor((now - Date.parse(row.oldest)) / DAY_MS));
      const lastSent = row.last_days === null || row.last_days === undefined ? null : row.last_days;
      const due = reminderDue(ageDays, lastSent);
      const expired = !row.stopped_told_at && holdExpired(heldAgeDays(row.oldest, now), maxDays);
      if (!expired && (due === null || !HELD_REMINDER_DAYS.includes(due))) continue;
      const owner = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(row.user_id).first();
      if (!owner) continue;
      if (expired) {
        // Marked first, like the reminders below, and it stands in for the reminder due in the same run: one notice, the one that matters.
        const told = await db.prepare(`
          INSERT INTO held_share_reminders (seller_id, last_days, stopped_told_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          ON CONFLICT(seller_id) DO UPDATE SET stopped_told_at = excluded.stopped_told_at, last_days = MAX(held_share_reminders.last_days, excluded.last_days)
          WHERE held_share_reminders.stopped_told_at IS NULL
        `).bind(row.seller_id, due ?? lastSent ?? 0).run();
        if (told.meta.changes > 0) {
          await fireNotification(db, owner.builder_id, heldStoppedMessage(row.cents, row.n, maxDays), null, 'products');
          stoppedTold += 1;
        }
        continue;
      }
      // The mark goes first: a reminder sent twice is worse than one missed, and the next threshold still comes.
      const marked = await db.prepare(`
        INSERT INTO held_share_reminders (seller_id, last_days) VALUES (?, ?)
        ON CONFLICT(seller_id) DO UPDATE SET last_days = excluded.last_days, sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE held_share_reminders.last_days < excluded.last_days
      `).bind(row.seller_id, due).run();
      if (!(marked.meta.changes > 0)) continue;
      await fireNotification(db, owner.builder_id, heldReminderMessage(row.cents, row.n, due), null, 'products');
      sent += 1;
    } catch (error) {
      console.error('held share reminder not sent', row.seller_id, error);
    }
  }
  // A seller with nothing held any more starts again from the first reminder if another sale is ever held.
  await db.prepare(`DELETE FROM held_share_reminders WHERE seller_id NOT IN (SELECT seller_id FROM held_seller_shares WHERE state = '${HELD_STATES.HELD}')`).run();
  return { sent, stoppedTold };
}
