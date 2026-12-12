// #5116 (Washington sales tax 8/9, part of #1402): the one ZIP a purchase with no address on file is asked for. Pure logic, no DOM, so it
// is unit-tested; the prompt itself is src/shop/taxZipPrompt.js. Shared by the one-product Buy and the cart ("One model, not a hybrid").
//
// `start(taxZip)` makes the purchase request (`taxZip` is undefined the first time). When the server refuses it before any card with
// `tax_zip_needed` or `tax_zip_invalid` (nothing was charged), `ask(code, previous)` asks the person for a ZIP and the same request is made
// again with it. `ask` answers the typed text, or null when they cancel, which stops the purchase: this then resolves to null. Any other
// refusal is thrown as it is.
import { normalizeTaxZip } from '../../shared/sales-tax-zip.js';

export const TAX_ZIP_CODES = ['tax_zip_needed', 'tax_zip_invalid'];

export async function withTaxZip(start, ask) {
  let taxZip;
  for (;;) {
    try {
      return await start(taxZip);
    } catch (err) {
      if (!TAX_ZIP_CODES.includes(err?.code)) throw err;
      const typed = await ask(err.code, taxZip);
      if (typed === null || typed === undefined) return null;
      taxZip = normalizeTaxZip(typed) || String(typed).trim(); // a typed value that is not a ZIP goes as typed, and the server says so
    }
  }
}
