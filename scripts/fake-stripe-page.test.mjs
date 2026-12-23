import { describe, expect, it } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { buildStripeEvent, deliverStripeEvent, newPlan, signStripeEvent, stripeJsAnswers } from './fake-stripe-page.mjs';

// #5543: the page-side half of the local fake Stripe. The signer must produce exactly what the Worker's webhook route accepts, or a walk's
// events are silently refused; the Stripe.js answers must start a bank payment the way the checkout sheet expects.

describe('the signed event a local walk delivers', () => {
  it('is signed the way Stripe signs, so the real webhook route accepts it and refuses a wrong secret', async () => {
    env.STRIPE_WEBHOOK_SECRET = 'whsec_unit_test_secret';
    try {
      const send = async (secret) => {
        const payload = buildStripeEvent('payment_intent.processing', { id: 'pi_unit', status: 'processing', metadata: {} });
        return SELF.fetch('https://example.com/api/auth/stripe-webhook', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': await signStripeEvent(payload, secret) },
          body: payload,
        });
      };
      expect((await send('whsec_unit_test_secret')).status).toBe(200);
      expect((await send('whsec_someone_elses')).status).toBe(401);
    } finally {
      env.STRIPE_WEBHOOK_SECRET = undefined;
    }
  });

  it('builds an event shaped like Stripe\'s and gives each one its own id', () => {
    const one = JSON.parse(buildStripeEvent('payment_intent.succeeded', { id: 'pi_1' }, {}, 1_700_000_000_000));
    const two = JSON.parse(buildStripeEvent('payment_intent.succeeded', { id: 'pi_1' }, {}, 1_700_000_000_000));
    expect(one).toMatchObject({ object: 'event', type: 'payment_intent.succeeded', created: 1_700_000_000, data: { object: { id: 'pi_1' } } });
    expect(one.id).not.toBe(two.id);
  });

  it('posts to the app\'s own webhook route with the signature header', async () => {
    const seen = [];
    const fetchImpl = async (url, init) => { seen.push({ url, init }); return { status: 200, text: async () => '{"received":true}' }; };
    const result = await deliverStripeEvent('payment_intent.succeeded', { id: 'pi_2' }, { base: 'http://127.0.0.1:1', fetchImpl });
    expect(result).toEqual({ status: 200, body: '{"received":true}' });
    expect(seen[0].url).toBe('http://127.0.0.1:1/api/auth/stripe-webhook');
    expect(seen[0].init.headers['stripe-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
  });
});

describe('what the page\'s Stripe.js stub is answered', () => {
  const fakeControl = () => {
    const log = [];
    const intents = { pi_walk_001: { id: 'pi_walk_001', status: 'requires_payment_method' } };
    return {
      log,
      state: async () => ({ intents }),
      merge: async (id, fields) => { log.push(['merge', id, fields]); Object.assign(intents[id], fields); return intents[id]; },
      settle: async (id, status) => { log.push(['settle', id, status]); intents[id].status = status; return intents[id]; },
    };
  };

  it('walks a bank payment: the bank window, then the debit starts the payment and sends its event', async () => {
    const plan = newPlan();
    const controlApi = fakeControl();
    const delivered = [];
    const answer = stripeJsAnswers(plan, { controlApi, deliver: async (type, object) => { delivered.push([type, object.status]); return { status: 200 }; } });
    const secret = 'pi_walk_001_secret_walk';
    expect((await answer('retrieve', secret)).paymentIntent.status).toBe('requires_payment_method');
    expect((await answer('collectBank', secret)).paymentIntent).toMatchObject({ status: 'requires_confirmation', payment_method: { us_bank_account: { bank_name: 'Example Bank', last4: '6789' } } });
    expect((await answer('confirmBank', secret)).paymentIntent.status).toBe('processing');
    expect(delivered).toEqual([['payment_intent.processing', 'processing']]);
    expect(plan.asked.map((a) => a.op)).toEqual(['retrieve', 'collectBank', 'confirmBank']);
  });

  it('settles a card payment as paid at once, and says so plainly when it is asked for something it does not fake', async () => {
    const plan = newPlan();
    const answer = stripeJsAnswers(plan, { controlApi: fakeControl(), deliver: async () => ({ status: 200 }) });
    expect((await answer('confirmCard', 'pi_walk_001_secret_walk')).paymentIntent.status).toBe('succeeded');
    expect(plan.cardIntents).toEqual(['pi_walk_001']);
    expect((await answer('confirmSepa', 'pi_walk_001_secret_walk')).error.message).toMatch(/does not answer/);
  });
});
