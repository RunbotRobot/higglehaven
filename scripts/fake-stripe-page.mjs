// #5543 (from the #5143 walk, higglehaven3): the page-side half of the local fake Stripe. scripts/local-fake-stripe.mjs serves the fake
// (the Worker's own Stripe calls); this file is what a walk script uses on the other two sides: Stripe.js on the page, and the events Stripe
// would send to the app's webhook route. Nothing here touches the network except the local Worker and the local fake's control port, and it
// uses WebCrypto only, so the signer runs the same under Node and in the unit test.
//
//   import { installFakeStripeJs, deliverStripeEvent, fakeStripeControl } from './fake-stripe-page.mjs';
//   const plan = newPlan();                      // what the walk wants the bank window to do next, and what the page asked
//   await installFakeStripeJs(page, plan);       // before page.goto: the page's `Stripe(...)` becomes the stub
//   ...Buy, pay by bank...
//   await control.settle(plan.asked.at(-1).id, 'succeeded');        // the money arrives at the fake
//   await deliverStripeEvent('payment_intent.succeeded', pi);       // and the event Stripe would send, signed with the local secret

export const DEFAULTS = {
  base: 'http://127.0.0.1:8787', // the local Worker
  control: 'http://127.0.0.1:8797', // the fake's control port (scripts/local-fake-stripe.mjs)
  webhookSecret: 'whsec_walk_local_not_a_secret', // the throwaway value in the local .dev.vars, never a real secret
};

const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

// The `Stripe-Signature` header Stripe sends: t=<seconds>,v1=<hex HMAC-SHA256 of `${t}.${payload}` keyed by the endpoint's secret>
// (worker/lib/stripe.js readVerifiedStripeBody checks exactly this).
export async function signStripeEvent(payload, secret = DEFAULTS.webhookSecret, timestamp = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = toHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`)));
  return `t=${timestamp},v1=${signature}`;
}

let eventNo = 0;
// The JSON body of an event of `type` carrying `object`, shaped like Stripe's (id, object, type, created, data.object).
export function buildStripeEvent(type, object, extra = {}, now = Date.now()) {
  return JSON.stringify({ id: `evt_walk_${now}_${++eventNo}`, object: 'event', type, created: Math.floor(now / 1000), data: { object }, ...extra });
}

// Sign an event and post it to the app's webhook route, as Stripe would. -> { status, body }
export async function deliverStripeEvent(type, object, { base = DEFAULTS.base, secret = DEFAULTS.webhookSecret, extra, fetchImpl = fetch } = {}) {
  const payload = buildStripeEvent(type, object, extra);
  const response = await fetchImpl(`${base}/api/auth/stripe-webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': await signStripeEvent(payload, secret) },
    body: payload,
  });
  return { status: response.status, body: await response.text() };
}

// The fake's control port: its state, settling a payment, and failing its next call.
export function fakeStripeControl({ control = DEFAULTS.control, fetchImpl = fetch } = {}) {
  const call = async (path, body) => (await fetchImpl(`${control}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  return {
    state: () => call('/state'),
    settle: (paymentIntentId, status) => call(`/settle/${paymentIntentId}`, { status }),
    merge: (paymentIntentId, fields) => call(`/pi/${paymentIntentId}`, fields),
    failNext: (path, message) => call('/fail-next', { path, message }),
  };
}

export const newPlan = () => ({ asked: [], webhooks: [], cardIntents: [] });

const intentIdOf = (clientSecret) => String(clientSecret).replace(/_secret_walk$/, '');

// What the page asks Stripe.js, answered from the fake. Each operation is one the checkout sheet uses: reading a payment, collecting a bank
// account (the bank window), confirming the bank debit (which starts the payment: `processing`, and the event for it), and confirming a card.
export function stripeJsAnswers(plan, { controlApi = fakeStripeControl(), deliver = deliverStripeEvent } = {}) {
  return async (op, clientSecret) => {
    const id = intentIdOf(clientSecret);
    plan.asked.push({ op, id });
    if (op === 'retrieve') {
      const held = (await controlApi.state()).intents[id];
      return { paymentIntent: { id, status: held?.status || 'requires_payment_method' } };
    }
    if (op === 'collectBank') {
      await controlApi.merge(id, { status: 'requires_confirmation' });
      return { paymentIntent: { id, status: 'requires_confirmation', payment_method: { us_bank_account: { bank_name: 'Example Bank', last4: '6789' } } } };
    }
    if (op === 'confirmBank') {
      const held = await controlApi.settle(id, 'processing');
      plan.webhooks.push(await deliver('payment_intent.processing', held));
      return { paymentIntent: { id, status: 'processing' } };
    }
    if (op === 'confirmCard') {
      const held = await controlApi.settle(id, 'succeeded');
      plan.cardIntents.push(held.id);
      return { paymentIntent: { id, status: 'succeeded' } };
    }
    return { error: { message: `the fake Stripe.js was asked for ${op}, which it does not answer` } };
  };
}

// Runs in the page (serialised by addInitScript, so it must be self-contained). Replaces Stripe(...) with a stub whose elements draw a
// fixed card number and whose payment calls go to `window.__fakeStripe`, which the walk exposes.
export function stripeJsStub() {
  const field = () => ({
    mount(target) {
      const el = typeof target === 'string' ? document.querySelector(target) : target;
      if (el) el.innerHTML = '<div style="padding:10px;border:1px solid #9bb38a;border-radius:8px;font:14px sans-serif;color:#33402b">4242 4242 4242 4242 &nbsp; 12 / 34 &nbsp; 123</div>';
    },
    unmount() {}, destroy() {}, on() {}, update() {}, focus() {}, clear() {},
  });
  window.Stripe = () => ({
    elements: () => ({ create: field, getElement: field }),
    confirmCardPayment: (secret) => window.__fakeStripe('confirmCard', secret),
    retrievePaymentIntent: (secret) => window.__fakeStripe('retrieve', secret),
    collectBankAccountForPayment: (args) => window.__fakeStripe('collectBank', args.clientSecret),
    confirmUsBankAccountPayment: (secret) => window.__fakeStripe('confirmBank', secret),
  });
}

// Wire a Playwright page to the fake Stripe.js. Call it before the page loads.
export async function installFakeStripeJs(page, plan = newPlan(), options = {}) {
  await page.exposeFunction('__fakeStripe', stripeJsAnswers(plan, options));
  await page.addInitScript(stripeJsStub);
  return plan;
}
