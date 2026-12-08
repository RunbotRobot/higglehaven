// #5160 (owner, 2026-12-08): charging needs payouts, giving away does not. The server refuses a price above 0 from a seller
// whose payout account is not complete (code payouts_required_to_charge); this is the same sentence asked beside the price
// field, on the step that holds it, with the way to Payouts, so the seller learns it before saving rather than after. It shows
// only for a price above 0 (0 stays free, with "Enter 0 for a free product" untouched) and only when the server says this
// seller needs payouts to charge (GET /api/sellers/me/payouts `payoutsNeededToCharge`, which already leaves out an admin and
// a switched-off rule). If that cannot be read the note stays away: the server's own refusal is the backstop, not this.
import { fetchSellerPayouts } from '../api.js';
import { PLAYER_ERROR_COPY } from '../errorCopy.js';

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
  text.textContent = PLAYER_ERROR_COPY.payouts_required_to_charge;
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
