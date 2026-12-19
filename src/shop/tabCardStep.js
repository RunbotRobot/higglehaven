// #5135: saving a card for a tab (a purchase too small for a card goes on a running tab). The sequence the page runs, kept free of
// DOM, Stripe.js and network imports (they are passed in) so each outcome can be unit-tested:
//   1. the shopper has agreed in plain words (shared/tab-copy.js) -- without it nothing is asked of the server;
//   2. POST /api/tab/card-setup { agreed: true } makes the SetupIntent (nothing about the card goes through our server);
//   3. Stripe.js confirms it with the card the shopper typed into Stripe's own field;
//   4. POST /api/tab/card-confirm { setupIntentId } records the brand and last four the server read back from Stripe.
// Mirrors the sign-up card step (src/account/auth.js) on purpose: one way to save a card, one set of refusal sentences.
import { describeCardRefusal } from '../account/cardVerifyCopy.js';
import { TAB_NOT_AGREED, TAB_SAVE_FAILED } from '../../shared/tab-copy.js';

// api: { setup(): Promise<{ clientSecret, publishableKey, simulated }>, confirm(setupIntentId|null): Promise<{ card, simulated? }> }
// stripe: the Stripe.js instance made with the publishable key `setup()` returned, or null when setup says simulated.
//   Because the key is only known after setup(), `getStripe(publishableKey)` is passed instead and called once.
// cardElement: Stripe's mounted card field.
// Answers one of:
//   { outcome: 'not_agreed', message }        nothing was asked of the server
//   { outcome: 'saved', card }                card: { brand, last4 }
//   { outcome: 'simulated' }                  no Stripe on this deployment: nothing to collect, the server answered simulated
//   { outcome: 'refused', message }           Stripe refused the card; the sentence says why and that nothing was charged
//   { outcome: 'failed', message }            anything else (the connection, the server): said in our words, not the library's
export async function saveTabCard({ agreed, api, getStripe, cardElement }) {
  if (agreed !== true) return { outcome: 'not_agreed', message: TAB_NOT_AGREED };
  // Our own routes answer with sentences already in plain words (src/api.js maps the server's refusals), so an error from them is
  // shown as it is; anything thrown by Stripe.js is never shown, only said in our words.
  const failedWith = (err) => ({ outcome: 'failed', message: typeof err?.message === 'string' && err.message ? err.message : TAB_SAVE_FAILED });
  let setup;
  try {
    setup = await api.setup();
    if (setup?.simulated) {
      await api.confirm(null);
      return { outcome: 'simulated' };
    }
  } catch (err) {
    return failedWith(err);
  }
  let result;
  try {
    const stripe = await getStripe(setup.publishableKey);
    result = await stripe.confirmCardSetup(setup.clientSecret, { payment_method: { card: cardElement } });
  } catch {
    return { outcome: 'failed', message: TAB_SAVE_FAILED };
  }
  if (result?.error) return { outcome: 'refused', message: describeCardRefusal(result.error) };
  try {
    const confirmed = await api.confirm(result.setupIntent.id);
    if (!confirmed?.card) return { outcome: 'failed', message: TAB_SAVE_FAILED };
    return { outcome: 'saved', card: { brand: confirmed.card.brand, last4: confirmed.card.last4 } };
  } catch (err) {
    return failedWith(err);
  }
}
