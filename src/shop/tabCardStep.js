// #5135: saving a card for a tab (a purchase too small for a card goes on a running tab). The sequence the page runs, kept free of
// DOM, Stripe.js and network imports (they are passed in) so each outcome can be unit-tested, in two halves because Stripe's card field
// can only be made once the server has made the SetupIntent (it is the answer that carries the publishable key), and the same Stripe.js
// instance must make the field and confirm the SetupIntent:
//   beginTabCard:  the shopper has agreed in plain words (shared/tab-copy.js) -- without it nothing is asked of the server;
//                  POST /api/tab/card-setup { agreed: true } makes the SetupIntent (nothing about the card goes through our server).
//                  The page then makes a Stripe instance with the key, mounts Stripe's own card field from it and waits for Save.
//   finishTabCard: that same instance confirms the SetupIntent with the card the shopper typed;
//                  POST /api/tab/card-confirm { setupIntentId } records the brand and last four the server read back from Stripe.
// Mirrors the sign-up card step (src/account/auth.js) on purpose: one way to save a card, one set of refusal sentences.
import { describeCardRefusal } from '../account/cardVerifyCopy.js';
import { TAB_NOT_AGREED, TAB_SAVE_FAILED } from '../../shared/tab-copy.js';

// Our own routes answer with sentences already in plain words (src/api.js maps the server's refusals), so an error from them is shown
// as it is; anything thrown by Stripe.js is never shown, only said in our words.
const failedWith = (err) => ({ outcome: 'failed', message: typeof err?.message === 'string' && err.message ? err.message : TAB_SAVE_FAILED });

// api.setup(): Promise<{ clientSecret, publishableKey, simulated }>
// Answers one of:
//   { outcome: 'not_agreed', message }   nothing was asked of the server
//   { outcome: 'ready', setup }          the SetupIntent exists: make the Stripe instance and the card field from setup.publishableKey
//   { outcome: 'simulated', setup }      no Stripe on this deployment: there is no card to collect; finishTabCard records that
//   { outcome: 'failed', message }       our own route said no, or the connection failed
export async function beginTabCard({ agreed, api }) {
  if (agreed !== true) return { outcome: 'not_agreed', message: TAB_NOT_AGREED };
  try {
    const setup = await api.setup();
    return setup?.simulated ? { outcome: 'simulated', setup } : { outcome: 'ready', setup };
  } catch (err) {
    return failedWith(err);
  }
}

// api.confirm(setupIntentId|null): Promise<{ card, simulated? }>
// stripe: the Stripe.js instance that made cardElement (null when setup was simulated); cardElement: Stripe's mounted card field.
// Answers one of:
//   { outcome: 'saved', card }          card: { brand, last4 }
//   { outcome: 'simulated' }            the server recorded that there was nothing to collect
//   { outcome: 'refused', message }     Stripe refused the card; the sentence says why and that nothing was charged
//   { outcome: 'failed', message }      anything else (the connection, the server): said in our words, not the library's
export async function finishTabCard({ setup, stripe, cardElement, api }) {
  if (setup?.simulated) {
    try {
      await api.confirm(null);
      return { outcome: 'simulated' };
    } catch (err) {
      return failedWith(err);
    }
  }
  let result;
  try {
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
