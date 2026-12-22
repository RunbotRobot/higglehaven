// #5494: the payout form's "What will you sell?" is offered already filled from the products the seller has prepared, so the
// answer Stripe's business review asks for is one tap from done. The seller can change or clear it; nothing is sent unless it is typed or kept.
const MAX_NAMES = 3;
const MAX_LENGTH = 300; // the same limit as the field

export function productDescriptionFromNames(names) {
  const seen = new Set();
  const picked = [];
  for (const raw of Array.isArray(names) ? names : []) {
    const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    picked.push(name);
    if (picked.length === MAX_NAMES) break;
  }
  if (picked.length === 0) return '';
  const text = picked.length === 1 ? picked[0]
    : `${picked.slice(0, -1).join(', ')} and ${picked[picked.length - 1]}`;
  return text.slice(0, MAX_LENGTH);
}
