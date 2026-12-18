// #5272 leaf 1 (design on the issue): the rules of a held sale as pure functions, nothing wired to a route or Stripe yet.
//
// A seller who has not finished payout set-up may still sell; higglehaven holds their share until they do. Held shares are capped
// so that what the platform can be exposed to for one person is a stated figure ("where the platform fronts money, the most it can
// lose per person is capped and stated before anything is built"). Everything here is behind HELD_SALES_ENABLED, off.
export const HELD_CAP_CENTS = 30000; // $300 held per seller
export const HELD_CAP_SALES = 10; // and at most 10 held sales per seller
// The longest a hold may last, in days. null: no automatic end (built, empty; the owner sets it).
export const HELD_MAX_DAYS = null;
// Notices go at the first held sale and at these ages (days) of the oldest held sale.
export const HELD_REMINDER_DAYS = Object.freeze([0, 7, 30, 60]);

export const HELD_STATES = Object.freeze({ HELD: 'held', TRANSFERRED: 'transferred', VOIDED: 'voided' });
const ALLOWED = { held: ['transferred', 'voided'], transferred: [], voided: [] };

export function heldSalesEnabled(env) {
  return env?.HELD_SALES_ENABLED === 'true';
}

export function canTransition(from, to) {
  return Array.isArray(ALLOWED[from]) && ALLOWED[from].includes(to);
}

export function transition(from, to) {
  if (!canTransition(from, to)) throw new Error(`A held share cannot go from ${from} to ${to}`);
  return to;
}

// Whether a seller with `heldCents` over `heldCount` held sales can take one more of `shareCents`. A sale that would pass either cap is
// refused (their priced products read "Set up payouts to sell more"). A seller with nothing held can always take one sale, even one
// whose share alone is over the dollar cap, so a single large product is not unsellable; it is then the whole of their exposure.
export function canHoldAnother({ heldCents, heldCount, shareCents }) {
  if (!Number.isInteger(heldCents) || !Number.isInteger(heldCount) || !Number.isInteger(shareCents) || shareCents < 0) return false;
  if (heldCount >= HELD_CAP_SALES) return false;
  if (heldCount === 0) return true;
  return heldCents + shareCents <= HELD_CAP_CENTS;
}

// The reminder due for a seller whose oldest held sale is `ageDays` old and who has had `lastSentDays` (the largest threshold already
// sent, or null for none): the highest threshold reached that has not been sent, or null.
export function reminderDue(ageDays, lastSentDays) {
  let due = null;
  for (const d of HELD_REMINDER_DAYS) if (ageDays >= d && (lastSentDays === null || d > lastSentDays)) due = d;
  return due;
}

// Whether the oldest held sale has passed the longest hold (never, while HELD_MAX_DAYS is empty).
export function holdExpired(ageDays, maxDays = HELD_MAX_DAYS) {
  return maxDays !== null && ageDays > maxDays;
}
