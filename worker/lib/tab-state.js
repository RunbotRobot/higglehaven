// #5135 tab, leaf 2 (design on the issue): the rules of the tab as pure functions, nothing wired to a route, a table or Stripe yet.
//
// A shopper may buy a digital good under the card minimum; they get it at once and the amount goes on a tab. The tab is charged to their
// saved card when it reaches the minimum or with their next purchase, and sellers are paid only from that collected money. The three
// conditions the owner was given hold in this file's shapes:
//   1. nothing here opens a tab without the shopper having agreed (the caller passes `agreed`);
//   2. a sale is never `paid` before its charge succeeds (there is no state in which a line is paid while the tab is open);
//   3. an OPEN tab never holds the minimum or more (it holds 1 to CARD_MINIMUM_CENTS - 1), so what any one person can owe is under 50 cents.
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';

// The most an open tab can hold. A purchase that would take it to the minimum or beyond is not tabbed: it is a normal card payment of
// the whole figure (tab plus this product), which Stripe accepts because it is at least the minimum.
export const TAB_CAP_CENTS = CARD_MINIMUM_CENTS - 1;
// How long a tab may sit unsettled before it is written off (design: 30 days; one constant, the owner can move it).
export const TAB_WRITE_OFF_DAYS = 30;

export const TAB_STATES = Object.freeze({
  OPEN: 'open',
  CHARGING: 'charging',
  SETTLED: 'settled',
  FAILED: 'failed',
  WRITTEN_OFF: 'written_off',
});

// open -> charging -> settled | failed; failed -> charging (the shopper pays what is owed) ; open | failed -> written_off. settled and
// written_off are final. A tab that is `charging` is never written off under the shopper (the charge decides).
const ALLOWED = {
  open: ['charging', 'written_off'],
  charging: ['settled', 'failed'],
  failed: ['charging', 'written_off'],
  settled: [],
  written_off: [],
};

export function canTransition(from, to) {
  return Array.isArray(ALLOWED[from]) && ALLOWED[from].includes(to);
}

export function transition(from, to) {
  if (!canTransition(from, to)) throw new Error(`A tab cannot go from ${from} to ${to}`);
  return to;
}

// What to do with a tabbed purchase of `priceCents` when the shopper already owes `tabCents` on an open tab (0 when none).
// `priceCents` is what the product would add to the tab: its price plus the sales tax it is sold with, when it carries any (the caller adds it).
//  - { action: 'add', tabCents }  the product goes on the tab, which stays under the minimum;
//  - { action: 'charge', chargeCents }  the tab plus this product reaches the minimum, so it is one card payment now;
//  - { action: 'refuse', reason }  the shopper may not tab (no agreement, a failed tab to clear first, or not a tabbable amount).
export function planTabbedPurchase({ tabCents = 0, tabState = null, priceCents, agreed }) {
  if (!Number.isInteger(priceCents) || priceCents <= 0) return { action: 'refuse', reason: 'not_tabbable' };
  if (priceCents >= CARD_MINIMUM_CENTS && tabCents === 0) return { action: 'refuse', reason: 'not_tabbable' }; // a card can take this one alone
  if (agreed !== true) return { action: 'refuse', reason: 'not_agreed' };
  if (tabState === TAB_STATES.CHARGING) return { action: 'refuse', reason: 'tab_charging' };
  if (!Number.isInteger(tabCents) || tabCents < 0 || tabCents > TAB_CAP_CENTS) return { action: 'refuse', reason: 'invalid_tab' };
  const total = tabCents + priceCents;
  // A failed tab (its card refused) is the way out of itself: a purchase that brings it to the card minimum collects it again, on the card the shopper has
  // saved now. Anything smaller is refused, so a failed tab never takes new lines and is written off after TAB_WRITE_OFF_DAYS if nothing reaches the minimum.
  if (tabState === TAB_STATES.FAILED && total < CARD_MINIMUM_CENTS) return { action: 'refuse', reason: 'tab_failed' };
  if (total < CARD_MINIMUM_CENTS) return { action: 'add', tabCents: total };
  return { action: 'charge', chargeCents: total };
}

// Whether an unsettled tab has waited long enough to be written off. `firstLineAt` is the time its first line was added.
export function isWriteOffDue(firstLineAt, now = new Date()) {
  const start = new Date(firstLineAt).getTime();
  if (!Number.isFinite(start)) return false;
  return now.getTime() - start >= TAB_WRITE_OFF_DAYS * 86400000;
}

// A tab's state is also what a seller may be told: nothing on it is a sale until it settles.
export function isPaidOut(tabState) {
  return tabState === TAB_STATES.SETTLED;
}

// A normal purchase (50 cents or more) made while a tab is open or failed carries the amount owed on that same payment, as its own line,
// so it is collected before anything new is added (design: "the card is charged at their next purchase").
export function owedWithNextPurchase(tabState, tabCents) {
  return (tabState === TAB_STATES.OPEN || tabState === TAB_STATES.FAILED) && Number.isInteger(tabCents) && tabCents > 0 ? tabCents : 0;
}

// #5135: whether a shopper can buy on a tab at all. Off unless the variable is the string "true" (the saved card and the Buy path are not built
// yet); the seller's switch in Sell is shown only while this is on, so nobody is offered a choice that does nothing. Turning it on is the owner's yes.
export function tabPurchasesEnabled(env) {
  // Off while sales tax is on: a tab order carries no tax line yet, so with both on a Washington buyer would be under-collected. Carrying the tax on a tab
  // order is what lets the two be on together (#5135).
  // The server side of that is built (a line keeps its tax, the Buy works it out); the page's half is not (asking for the ZIP on a tab Buy,
  // saying the tax). Until it is, the two stay apart on every deployed Worker. TAB_SALES_TAX_READY is set by the unit tests alone, to drive the
  // built half through its real routes; it is not in wrangler.jsonc and goes away, with this whole condition, when the page's half merges.
  return env.TAB_PURCHASES_ENABLED === 'true' && (env.SALES_TAX_ENABLED !== 'true' || env.TAB_SALES_TAX_READY === 'true');
}
