import { describe, expect, it } from 'vitest';
import { WALK_WEBHOOK_SECRET, intentIdOf, signStripeEvent, stripeJsAnswers } from './fake-stripe-page.mjs';
import { createFakeStripe } from './fake-stripe-lib.mjs';

// #5543: the page side of the fake Stripe. The signature is checked the way the Worker checks it (HMAC-SHA256 over `${t}.${body}`).
async function expectedSignature(secret, seconds, payload) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${seconds}.${payload}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('a signed Stripe event for the local webhook route', () => {
  it('carries the event in the body and an HMAC of `t.body` under the secret in the header', async () => {
    const { payload, header } = await signStripeEvent({ type: 'payment_intent.succeeded', object: { id: 'pi_1' }, now: 1_800_000_000_000, id: 'evt_1' });
    expect(JSON.parse(payload)).toMatchObject({ id: 'evt_1', object: 'event', type: 'payment_intent.succeeded', created: 1_800_000_000, data: { object: { id: 'pi_1' } } });
    const [t, v1] = header.split(',').map((part) => part.split('=')[1]);
    expect(t).toBe('1800000000');
    expect(v1).toBe(await expectedSignature(WALK_WEBHOOK_SECRET, t, payload));
  });

  it('signs with another secret when asked, and the two differ', async () => {
    const a = await signStripeEvent({ type: 'x', object: {}, now: 1000, id: 'e' });
    const b = await signStripeEvent({ type: 'x', object: {}, now: 1000, id: 'e', secret: 'whsec_other' });
    expect(a.header).not.toBe(b.header);
  });
});

describe('the page stub\'s answers, read from the fake', () => {
  // The control port is replaced by the fake itself, called directly.
  function controlOver(fake) {
    return async (url, init) => {
      const path = new URL(url).pathname;
      const body = init?.body ? JSON.parse(init.body) : {};
      let out = {};
      if (path === '/state') out = fake.state;
      else if (path.startsWith('/pi/')) out = Object.assign(fake.state.intents[path.slice(4)], body);
      else if (path.startsWith('/settle/')) out = fake.settle(path.slice(8), body.status);
      else if (path.startsWith('/setup/')) out = fake.saveCard(path.slice(7), Object.keys(body).length ? body : undefined);
      return { json: async () => out };
    };
  }

  it('walks a bank payment: collect, confirm (processing, with its signed event), and a card payment succeeds', async () => {
    const fake = createFakeStripe();
    const [, pi] = fake.handle({ method: 'POST', path: 'payment_intents', body: 'amount=8612&payment_method_types[0]=us_bank_account' });
    const delivered = [];
    const plan = { asked: [], webhooks: [], cardIntents: [] };
    const answer = stripeJsAnswers({ plan, fetchFn: controlOver(fake), deliver: async (e) => { delivered.push(e.type); return { status: 200 }; } });
    expect(intentIdOf(pi.client_secret)).toBe(pi.id);
    expect((await answer('collectBank', pi.client_secret)).paymentIntent).toMatchObject({ status: 'requires_confirmation', payment_method: { us_bank_account: { last4: '6789' } } });
    expect((await answer('confirmBank', pi.client_secret)).paymentIntent.status).toBe('processing');
    expect(fake.state.intents[pi.id].status).toBe('processing');
    expect(delivered).toEqual(['payment_intent.processing']);
    expect((await answer('retrieve', pi.client_secret)).paymentIntent.status).toBe('processing');

    const [, card] = fake.handle({ method: 'POST', path: 'payment_intents', body: 'amount=1000' });
    expect((await answer('confirmCard', card.client_secret)).paymentIntent.status).toBe('succeeded');
    expect(plan.cardIntents).toEqual([card.id]);
    expect(plan.asked.map((a) => a.op)).toEqual(['collectBank', 'confirmBank', 'retrieve', 'confirmCard']);
    expect((await answer('nonsense', card.client_secret)).error.message).toContain('nonsense');
  });

  // #5135: the tab's saved card. The page's confirmCardSetup is answered by the fake saving a card on that set-up.
  it('saves a card for the tab when the page confirms a card set-up', async () => {
    const fake = createFakeStripe();
    const [, customer] = fake.handle({ method: 'POST', path: 'customers', body: '' });
    const [, si] = fake.handle({ method: 'POST', path: 'setup_intents', body: `customer=${customer.id}` });
    const plan = { asked: [], webhooks: [], cardIntents: [] };
    const answer = stripeJsAnswers({ plan, fetchFn: controlOver(fake) });
    const { setupIntent } = await answer('confirmSetup', si.client_secret);
    expect(setupIntent).toMatchObject({ id: si.id, status: 'succeeded' });
    expect(fake.state.paymentMethods[setupIntent.payment_method]).toMatchObject({ customer: customer.id, refuses: null });
    expect(plan.asked).toEqual([{ op: 'confirmSetup', id: si.id }]);
  });

  // #5646: a card the provider refuses at the card step comes back as Stripe.js returns it, an error and no set-up.
  it('answers a refused card with the error, as Stripe.js does', async () => {
    const fake = createFakeStripe();
    const [, si] = fake.handle({ method: 'POST', path: 'setup_intents', body: 'payment_method_types[]=card' });
    fake.state.nextCard = { declinedAtSetup: 'card_declined' };
    const answer = stripeJsAnswers({ plan: { asked: [], webhooks: [], cardIntents: [] }, fetchFn: controlOver(fake) });
    const refused = await answer('confirmSetup', si.client_secret);
    expect(refused.setupIntent).toBeUndefined();
    expect(refused.error).toMatchObject({ type: 'card_error', code: 'card_declined' });
    expect((await answer('confirmSetup', si.client_secret)).setupIntent.status).toBe('succeeded'); // the next card is an ordinary one
  });
});
