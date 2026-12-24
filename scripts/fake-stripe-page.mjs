// #5543 (from the #5143 walk, higglehaven3): the page side of the fake Stripe (scripts/fake-stripe-lib.mjs, served by
// scripts/local-fake-stripe.mjs). Two pieces, both free of Playwright so they can be used from any walk script and unit-tested:
//
//   signStripeEvent(...)     an event as Stripe would deliver it, signed with the local throwaway webhook secret, for POST /api/auth/stripe-webhook
//   STRIPE_JS_STUB           the function a walk adds to the page (page.addInitScript) in place of Stripe.js: it mounts a card look-alike and asks
//                            `window.__walkStripe(op, clientSecret)` for every answer; the walk script exposes that function (stripeJsAnswers below)
//   stripeJsAnswers(...)     the node-side answers, read from the fake over its control port, so the page, the Worker and the webhooks agree
//
// A walk's script, in outline:  const plan = { asked: [], webhooks: [], cardIntents: [] };  await page.exposeFunction('__walkStripe', stripeJsAnswers({ plan }));
// await page.addInitScript(STRIPE_JS_STUB);  ... then the page is driven like the live site and the control port settles what the bank or card did.

export const WALK_WEBHOOK_SECRET = 'whsec_walk_local_not_a_secret'; // the throwaway value the local .dev.vars holds (see the header of local-fake-stripe.mjs)

const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

// -> { payload, header }: the raw body and the `Stripe-Signature` header (`t=<seconds>,v1=<hmac>`) for one event.
// `now` and `id` are for tests; `extra` is merged into the event (api_version, account, ...).
export async function signStripeEvent({ type, object, secret = WALK_WEBHOOK_SECRET, now = Date.now(), id, extra = {} }) {
  const seconds = Math.floor(now / 1000);
  const payload = JSON.stringify({ id: id || `evt_walk_${now}`, object: 'event', type, created: seconds, data: { object }, ...extra });
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${seconds}.${payload}`)));
  return { payload, header: `t=${seconds},v1=${signature}` };
}

// Delivers one signed event to the local app's own webhook route. -> { status, body }.
export async function deliverStripeEvent({ base = 'http://127.0.0.1:8787', type, object, secret, extra }) {
  const { payload, header } = await signStripeEvent({ type, object, secret, extra });
  const res = await fetch(`${base}/api/auth/stripe-webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
  return { status: res.status, body: await res.text() };
}

// The fake's id for a payment is the client secret without its suffix (see createFakeStripe).
export const intentIdOf = (clientSecret) => String(clientSecret).replace(/_secret_walk$/, '');

// Runs IN THE PAGE: replaces Stripe.js. Every answer comes from window.__walkStripe(op, clientSecret), which the walk script exposes.
export const STRIPE_JS_STUB = () => {
  const field = () => ({
    mount(target) { const el = typeof target === 'string' ? document.querySelector(target) : target; if (el) el.innerHTML = '<div style="padding:10px;border:1px solid #9bb38a;border-radius:8px;font:14px sans-serif;color:#33402b">4242 4242 4242 4242 &nbsp; 12 / 34 &nbsp; 123</div>'; },
    unmount() {}, destroy() {}, on() {}, update() {}, focus() {}, clear() {},
  });
  window.Stripe = () => ({
    elements: () => ({ create: field, getElement: field }),
    confirmCardPayment: (secret) => window.__walkStripe('confirmCard', secret),
    confirmCardSetup: (secret) => window.__walkStripe('confirmSetup', secret), // the tab's saved card (#5135)
    retrievePaymentIntent: (secret) => window.__walkStripe('retrieve', secret),
    collectBankAccountForPayment: (args) => window.__walkStripe('collectBank', args.clientSecret),
    confirmUsBankAccountPayment: (secret) => window.__walkStripe('confirmBank', secret),
  });
};

// The node-side answers to the stub. `control` is the fake's control port; `plan` records what was asked and delivered. `fetchFn` is for tests.
export function stripeJsAnswers({ plan = { asked: [], webhooks: [], cardIntents: [] }, control = 'http://127.0.0.1:8797', base = 'http://127.0.0.1:8787', fetchFn = fetch, deliver = deliverStripeEvent } = {}) {
  const call = async (path, body) => (await fetchFn(`${control}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  return async (op, clientSecret) => {
    const id = intentIdOf(clientSecret);
    plan.asked.push({ op, id });
    if (op === 'retrieve') { const pi = (await call('/state')).intents[id]; return { paymentIntent: { id, status: pi?.status || 'requires_payment_method' } }; }
    if (op === 'collectBank') {
      await call(`/pi/${id}`, { status: 'requires_confirmation' });
      return { paymentIntent: { id, status: 'requires_confirmation', payment_method: { us_bank_account: { bank_name: 'Example Bank', last4: '6789' } } } };
    }
    if (op === 'confirmBank') {
      const pi = await call(`/settle/${id}`, { status: 'processing' });
      plan.webhooks.push(await deliver({ base, type: 'payment_intent.processing', object: pi }));
      return { paymentIntent: { id, status: 'processing' } };
    }
    if (op === 'confirmSetup') { // the card the fake saves is an ordinary one unless the walk said otherwise (POST /next-card on the control port)
      const si = await call(`/setup/${id}`, {});
      if (si.confirm_error) return { error: si.confirm_error }; // a set-up that had already succeeded cannot take a second card (#5646)
      if (si.status !== 'succeeded' && si.last_setup_error) return { error: si.last_setup_error }; // a card the provider refused (#5646), as Stripe.js answers it
      return { setupIntent: { id, status: si.status, payment_method: si.payment_method } };
    }
    if (op === 'confirmCard') {
      const pi = await call(`/settle/${id}`, { status: 'succeeded' });
      plan.cardIntents.push(pi.id);
      return { paymentIntent: { id, status: 'succeeded' } };
    }
    return { error: { message: `the walk's Stripe.js stub was asked for ${op}` } };
  };
}
