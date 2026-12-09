// #5187: the short code that follows the name on a card statement ("HIGGLEHAVN* K7M2Q9XA") and names the order.
// Stripe builds a card descriptor as prefix, "* ", suffix in 22 characters; the platform's prefix is 10 letters, so up to
// 10 are free. The suffix needs at least one letter and none of < > \ ' " *. The alphabet leaves out 0/O, 1/I/L.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const ALPHABET = `${LETTERS}23456789`;
export const ORDER_CODE_LENGTH = 8;

export function isValidOrderCode(code) {
  return typeof code === 'string' && code.length === ORDER_CODE_LENGTH && /[A-Z]/.test(code)
    && [...code].every((ch) => ALPHABET.includes(ch));
}

// A code from a seed. The same seed gives the same code, so a retried request (same idempotency key) sends Stripe the
// same parameters; the seed is hashed, so the code reveals nothing about it. The first character is always a letter.
export async function orderCodeFor(seed) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(seed))));
  let code = LETTERS[bytes[0] % LETTERS.length];
  for (let i = 1; i < ORDER_CODE_LENGTH; i += 1) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
}

export function randomOrderCode() {
  return orderCodeFor(crypto.randomUUID());
}

// Stores the code the payment carried on every purchase it made. Idempotent; a payment without a valid code is left alone.
export async function stampOrderCode(db, paymentIntent) {
  const code = paymentIntent?.metadata?.orderCode;
  if (!paymentIntent?.id || !isValidOrderCode(code)) return;
  await db.prepare('UPDATE purchases SET order_code = ? WHERE payment_intent_id = ? AND order_code IS NULL').bind(code, paymentIntent.id).run();
}
