// #5142 (part of #5126): what a seller's card says about stock held for bank payments on their way.
//
// The counts are the server's (GET /api/seller-stock-holds), asked when a card opens on a product that has a stock number and
// kept for a short while. With the payment switch off and nothing held the server answers `shown: false`, which is
// remembered for the life of the page, and nothing is asked again. A request that fails says nothing and is not remembered.
import { stockHeldForBankLine, stockHeldForBankHint } from '../../shared/payment-copy.js';

const FRESH_MS = 30_000;
let notShown = false;
let held = new Map(); // templateId -> quantity
let stocks = new Map(); // #5542: templateId -> the stock the server had when it counted the holds (same age as `held`)
let askedAt = -Infinity;
let asking = null;

async function askServer() {
  const { fetchSellerStockHolds } = await import('../api.js');
  return fetchSellerStockHolds();
}

// What is known now, without asking: 0 for a product nothing is held for.
export function heldForBank(templateId) {
  return held.get(templateId) ?? 0;
}

// #5542: the stock to draw beside heldForBank(templateId): the server's, taken with the holds, when it has one for this product, else the page's own.
export function stockWithHolds(templateId, pageStock) {
  return held.has(templateId) && stocks.has(templateId) ? stocks.get(templateId) : pageStock;
}

// Brings the counts up to date if they are older than FRESH_MS. Resolves to true when what is known may have changed.
// `fetchHolds` and `now` are for tests.
export async function refreshStockHolds({ fetchHolds = askServer, now = Date.now() } = {}) {
  if (notShown) return false;
  if (asking) return asking;
  if (now - askedAt < FRESH_MS) return false;
  asking = (async () => {
    try {
      const answer = await fetchHolds();
      if (answer?.shown === false) { notShown = true; held = new Map(); stocks = new Map(); return true; }
      if (!Array.isArray(answer?.holds)) return false;
      const rows = answer.holds.filter((row) => row?.templateId && row.quantity > 0);
      held = new Map(rows.map((row) => [row.templateId, row.quantity]));
      stocks = new Map(rows.filter((row) => Number.isInteger(row.stockQuantity)).map((row) => [row.templateId, row.stockQuantity]));
      askedAt = now;
      return true;
    } catch {
      return false;
    } finally {
      asking = null;
    }
  })();
  return asking;
}

// The card's stock line. null stock is no limit; 0 is sold out (a sold-out product stays listed for the seller), unless what
// took it to 0 is held for a bank payment that has not arrived.
export function stockLineText(stockQuantity, heldQuantity = 0) {
  if (stockQuantity == null) return 'No limit on stock';
  if (heldQuantity > 0) return stockHeldForBankLine(stockQuantity, heldQuantity);
  return stockQuantity === 0 ? 'Sold out' : `${stockQuantity} in stock`;
}

// The line under the stock field while it is open.
export function stockHintText(stockQuantity, heldQuantity = 0) {
  const blank = 'Leave it blank for no limit.';
  return stockQuantity != null && heldQuantity > 0 ? `${blank} ${stockHeldForBankHint(heldQuantity)}` : blank;
}

// For tests only.
export function forgetStockHolds() { notShown = false; held = new Map(); stocks = new Map(); askedAt = -Infinity; asking = null; }
