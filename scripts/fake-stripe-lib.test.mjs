import { describe, expect, it } from 'vitest';
import { createFakeStripe, parseForm } from './fake-stripe-lib.mjs';

// #5543: the fake Stripe the local walks use (scripts/local-fake-stripe.mjs). These pin what it copies from Stripe, so a walk's answer can be trusted.
const post = (fake, path, body) => fake.handle({ method: 'POST', path, body: new URLSearchParams(body).toString() });
const get = (fake, path) => fake.handle({ method: 'GET', path });

describe('the fake Stripe', () => {
  it('reads Stripe\'s form encoding back into an object', () => {
    expect(parseForm('amount=100&metadata[a]=1&metadata[b]=2&payment_method_types[0]=card')).toEqual({ amount: '100', metadata: { a: '1', b: '2' }, payment_method_types: { 0: 'card' } });
  });

  it('makes a destination charge the seller\'s whole transfer with the fee taken back, once the money arrives', () => {
    const fake = createFakeStripe();
    const [, pi] = post(fake, 'payment_intents', { amount: '8612', application_fee_amount: '258', 'transfer_data[destination]': 'acct_s1', 'metadata[orderCode]': 'AB12' });
    expect(pi).toMatchObject({ amount: 8612, application_fee_amount: 258, status: 'requires_payment_method', metadata: { orderCode: 'AB12' } });
    fake.settle(pi.id, 'processing');
    expect(fake.state.intents[pi.id].status).toBe('processing');
    fake.settle(pi.id, 'succeeded');
    const [transfer] = Object.values(fake.state.transfers);
    expect(transfer).toMatchObject({ amount: 8612, applicationFeeTakenBack: 258, destination: 'acct_s1' }); // the whole charge; the seller keeps 8354
    const [, read] = get(fake, `payment_intents/${pi.id}?expand%5B%5D=latest_charge`);
    expect(read.latest_charge).toMatchObject({ transfer: transfer.id });
    expect(get(fake, `payment_intents/${pi.id}`)[1].latest_charge).toBe(read.latest_charge.id); // an id unless the request expands it
  });

  // #5135: the app once made a tab's payment unconfirmed with off_session set; Stripe refuses that, and a fake that took it hid the bug.
  it('refuses off_session on a payment that is not confirmed in the same call, as Stripe does', () => {
    const fake = createFakeStripe();
    const [status, body] = post(fake, 'payment_intents', { amount: '61', off_session: 'true', confirm: 'false' });
    expect(status).toBe(400);
    expect(body.error.type).toBe('invalid_request_error');
    expect(post(fake, 'payment_intents', { amount: '61', confirm: 'false' })[0]).toBe(200);
  });

  it('refunds a bank payment as pending and a card payment as succeeded, and lists what was refunded on a payment', () => {
    const fake = createFakeStripe();
    const [, card] = post(fake, 'payment_intents', { amount: '1000' });
    const [, bank] = post(fake, 'payment_intents', { amount: '1000', 'payment_method_types[0]': 'us_bank_account' });
    expect(post(fake, 'refunds', { payment_intent: card.id, amount: '990', 'metadata[purchaseId]': 'p1' })[1].status).toBe('succeeded');
    expect(post(fake, 'refunds', { payment_intent: bank.id, amount: '990' })[1].status).toBe('pending');
    const [, list] = get(fake, `refunds?payment_intent=${card.id}&limit=100`);
    expect(list.data).toHaveLength(1);
    expect(list.data[0].metadata).toEqual({ purchaseId: 'p1' });
  });

  it('keeps a transfer\'s reversals and refuses to cancel a payment that is processing or paid', () => {
    const fake = createFakeStripe();
    const [, t] = post(fake, 'transfers', { amount: '500', destination: 'acct_s1' });
    post(fake, `transfers/${t.id}/reversals`, { amount: '200', 'metadata[purchaseId]': 'p1' });
    expect(get(fake, `transfers/${t.id}`)[1]).toMatchObject({ amount: 500, amount_reversed: 200 });
    expect(get(fake, `transfers/${t.id}/reversals`)[1].data).toHaveLength(1);
    const [, pi] = post(fake, 'payment_intents', { amount: '100' });
    fake.settle(pi.id, 'processing');
    expect(post(fake, `payment_intents/${pi.id}/cancel`, {})[0]).toBe(400);
  });

  it('answers the next call that starts with a path with the failure it was told to, once, and logs every call', () => {
    const fake = createFakeStripe();
    fake.state.failNext.push({ path: 'refunds', message: 'Insufficient funds in your Stripe account.' });
    expect(post(fake, 'refunds', { payment_intent: 'pi_none', amount: '1' })).toEqual([400, { error: { message: 'Insufficient funds in your Stripe account.', type: 'invalid_request_error' } }]);
    expect(post(fake, 'refunds', { payment_intent: 'pi_none', amount: '1' })[0]).toBe(200);
    expect(fake.state.calls.map((c) => [c.method, c.path, c.status])).toEqual([['POST', 'refunds', 400], ['POST', 'refunds', 200]]);
  });

  it('says a payment it does not hold is missing, and a failed debit puts it back to needing a payment method', () => {
    const fake = createFakeStripe();
    expect(get(fake, 'payment_intents/pi_nope')[0]).toBe(404);
    expect(fake.settle('pi_nope', 'succeeded')).toBeNull();
    const [, pi] = post(fake, 'payment_intents', { amount: '100' });
    fake.settle(pi.id, 'processing');
    const failed = fake.settle(pi.id, 'failed');
    expect(failed.status).toBe('requires_payment_method');
    expect(failed.last_payment_error.message).toContain('could not be debited');
  });
});
