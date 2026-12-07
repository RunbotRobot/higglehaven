// #5135: Stripe refuses a card payment under 50 cents, so a payment that small is told so plainly before any card is touched, with this
// one figure behind both the server's refusal and the sentence a shopper reads (src/errorCopy.js). One constant, so it moves in one place.
export const CARD_MINIMUM_CENTS = 50;
