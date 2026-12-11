// #5111 (Washington sales tax 3/9, part of #1402): the one ZIP code the checkout asks for when `taxStatusForSale` says
// 'address_needed' (a sale whose delivery address, saved address and card billing code are all unknown: in practice a digital
// good bought with nothing on file). Shared so the Buy sheet and the cart check the typed ZIP the same way the server does, and
// so the words are in one place. Nothing here reads a switch or the network; the wiring is in #5113 (single purchase) and #5114
// (the cart), behind SALES_TAX_ENABLED.
//
// What a person types is a United States ZIP: five digits, or ZIP+4 with a dash, a space or none. It is stored as typed
// digits in the canonical form ("98101" or "98101-1234"), and anything else is refused with a sentence that says what to type.

// The canonical ZIP for what was typed, or null when it is not a ZIP.
export function normalizeTaxZip(text) {
  const raw = String(text ?? '').trim();
  const match = /^(\d{5})(?:[\s-]?(\d{4}))?$/.exec(raw);
  if (!match) return null;
  return match[2] ? `${match[1]}-${match[2]}` : match[1];
}

// Asked once, beside the field: what it is for in the buyer's words (no internals: "sales tax" is the only term).
export const TAX_ZIP_REQUEST_MESSAGE = 'Enter your ZIP code so we can work out sales tax.';
// Shown on the field when what was typed is not a ZIP, or the field is empty and Pay was tapped.
export const TAX_ZIP_INVALID_MESSAGE = 'Enter a five-digit ZIP code, like 98101.';
