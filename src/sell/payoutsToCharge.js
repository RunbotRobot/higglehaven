// #5160 (owner, 2026-12-08, revised that evening): a seller may add and price products at any time. A priced product whose payout
// account is not complete is saved and "not on sale yet"; this is that said beside the price field, on the step that holds it, with
// the way to Payouts. It shows only for a price above 0 (0 stays free, with "Enter 0 for a free product" untouched) and only when the
// server says this seller has no payouts to charge with (GET /api/sellers/me/payouts `payoutsNeededToCharge`, which already leaves out
// an admin and a switched-off rule). If that cannot be read the note stays away; the server decides what is on sale, not this.
import { fetchSellerPayouts } from '../api.js';

// #5160 (revised): saving a price is never refused; the product is saved and stays "not on sale yet" until payouts are complete, then goes
// on sale by itself. Said beside the price, with the way to Payouts, so nobody believes it is on sale when it is not.
export const PAYOUTS_NOT_ON_SALE_NOTE = 'Until your payouts are finished, this product is saved but not on sale yet. It goes on sale by itself once they are complete.';

const CACHE_MS = 30000;
let cached = null; // { at, needed }

async function sellerNeedsPayoutsToCharge() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.needed;
  try {
    const summary = await fetchSellerPayouts();
    cached = { at: Date.now(), needed: summary?.payoutsNeededToCharge === true };
    return cached.needed;
  } catch {
    return false;
  }
}

// Forget what was read, so the next price typed asks again (a seller who has just finished set-up).
export function forgetPayoutsToChargeAnswer() {
  cached = null;
}

function priceAboveZero(raw) {
  const cleaned = String(raw ?? '').trim().replace(/[$,]/g, '');
  if (cleaned === '') return false;
  const dollars = Number(cleaned);
  return Number.isFinite(dollars) && dollars > 0;
}

// Adds the note after `anchor` (hidden until it applies) and keeps it in step with `input`. `refresh()` re-reads it, for a
// field whose value is set by code (the price panel opening).
export function attachPayoutsToChargeNote(input, anchor, onChange = null) {
  const note = document.createElement('div');
  note.className = 'field-hint payouts-to-charge-note';
  note.setAttribute('role', 'status');
  note.hidden = true;
  const text = document.createElement('span');
  text.textContent = PAYOUTS_NOT_ON_SALE_NOTE;
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'payouts-to-charge-link';
  link.textContent = 'Set up payouts';
  link.addEventListener('click', () => {
    import('./payoutsLeaf.js').then((m) => m.openPayoutsLeaf()).catch((err) => console.warn('Could not open Payouts:', err));
  });
  note.append(text, ' ', link);
  anchor.after(note);

  let token = 0;
  async function refresh() {
    const mine = ++token;
    if (!priceAboveZero(input.value)) { note.hidden = true; onChange?.(); return; }
    const needed = await sellerNeedsPayoutsToCharge();
    if (mine !== token) return; // a newer keystroke is already deciding
    note.hidden = !(needed && priceAboveZero(input.value));
    onChange?.(); // a card that sizes to its content (the seller's product card) needs to know it grew
  }
  input.addEventListener('input', refresh);
  input.addEventListener('blur', refresh);
  return { refresh, note };
}
