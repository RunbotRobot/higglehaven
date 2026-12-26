// #5142 (part of #5126): the line under a price field in Sell that says what the seller receives from one sale at the price
// as typed. The figure is the server's (GET /api/seller-receives, the checkout's own function), never worked out here.
//
// It is drawn only while the payment switch is on, which the server says in its answer: with the switch off the first ask
// is answered `{ shown: false }`, remembered for the life of the page, and nothing is asked again. A request that fails
// says nothing and is not remembered.
import { sellerReceivesLine } from '../../shared/payment-copy.js';

const WAIT_MS = 350; // after the last keystroke
let notShown = false;

// The field's text as whole cents, or null while it does not read as an amount above zero (a blank, a stray character, a
// fraction of a cent, or 0 for a free product: nothing is received and nothing is said).
export function typedPriceCents(typed) {
  const cleaned = String(typed ?? '').trim().replace(/[$,]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  const cents = Math.round(Number(cleaned) * 100);
  return cents > 0 ? cents : null;
}

async function askServer(priceCents) {
  const { fetchSellerReceives } = await import('../api.js');
  return fetchSellerReceives(priceCents);
}

// Keeps `lineEl` saying what `inputEl`'s price would bring. Returns the function that refreshes it now (for a field that is
// filled in by the page, not typed). `fetchQuote` and `waitMs` are for tests; `off` says the line is not this function's to draw (#5812).
export function attachSellerReceivesLine(inputEl, lineEl, { fetchQuote = askServer, waitMs = WAIT_MS, off = () => false } = {}) {
  let timer = null;
  let latest = 0;
  const hide = () => { lineEl.textContent = ''; lineEl.hidden = true; };
  const refresh = () => {
    if (off()) return; // #5812: the two-price model draws its own line under the fields; this one is for the model it replaces
    clearTimeout(timer);
    latest += 1; // anything still on its way is for an older price
    const cents = typedPriceCents(inputEl.value);
    if (notShown || cents === null) { hide(); return; }
    const mine = latest;
    timer = setTimeout(async () => {
      let quote = null;
      try { quote = await fetchQuote(cents); } catch { quote = null; }
      if (quote && quote.shown === false) notShown = true;
      if (mine !== latest) return;
      if (!quote || quote.shown !== true) { hide(); return; }
      lineEl.textContent = sellerReceivesLine(quote);
      lineEl.hidden = false;
    }, waitMs);
  };
  inputEl.addEventListener('input', refresh);
  return refresh;
}

// For tests only: forget that the server said the line is not shown.
export function forgetSellerReceivesSwitch() { notShown = false; }
