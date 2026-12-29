import { describe, expect, it } from 'vitest';
import { accountDebitFeeCents, createFakeStripe, parseForm, stripeFeeCents } from './fake-stripe-lib.mjs';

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

  // #5817: the price model stores the fee Stripe really took on an order's payment, read from the charge's balance transaction.
  it('takes Stripe\'s own fee on a paid charge and hands it back on the charge\'s balance transaction when asked to expand it', () => {
    const fake = createFakeStripe();
    const [, card] = post(fake, 'payment_intents', { amount: '2070' });
    const [, bank] = post(fake, 'payment_intents', { amount: '2000', 'payment_method_types[0]': 'us_bank_account' });
    expect(get(fake, 'charges/ch_none?expand%5B%5D=balance_transaction')[0]).toBe(404);
    fake.settle(bank.id, 'processing');
    const waiting = fake.state.intents[bank.id].latest_charge;
    expect(get(fake, `charges/${waiting}?expand%5B%5D=balance_transaction`)[1].balance_transaction).toBeUndefined(); // no fee until the money arrives
    fake.settle(card.id, 'succeeded');
    fake.settle(bank.id, 'succeeded');
    const paidByCard = get(fake, `charges/${fake.state.intents[card.id].latest_charge}?expand%5B%5D=balance_transaction`)[1];
    expect(paidByCard.balance_transaction).toMatchObject({ amount: 2070, fee: 90, net: 1980 }); // 2.9% of $20.70 is 60 cents, and 30
    const paidByBank = get(fake, `charges/${waiting}?expand%5B%5D=balance_transaction`)[1];
    expect(paidByBank.balance_transaction).toMatchObject({ amount: 2000, fee: 16, net: 1984 }); // 0.8%
    expect(typeof get(fake, `charges/${waiting}`)[1].balance_transaction).toBe('string'); // an id unless the request expands it
    expect(stripeFeeCents({ amount: 100000, payment_method_types: ['us_bank_account'] })).toBe(500); // the bank's fee stops at $5.00
    fake.settle(card.id, 'succeeded');
    expect(fake.state.charges[fake.state.intents[card.id].latest_charge].fee).toBe(90); // settled twice, charged once
  });

  // #5135: the app once made a tab's payment unconfirmed with off_session set; Stripe refuses that, and a fake that took it hid the bug.
  // #5913: the Payouts screen reads where a seller's payouts go (the bank's name and last four digits) from the provider.
  it('lists a connected account\'s bank as Stripe\'s own test bank, with the digits and nothing more', () => {
    const fake = createFakeStripe();
    const [status, list] = get(fake, 'accounts/acct_s1/external_accounts?limit=10');
    expect(status).toBe(200);
    expect(list.data).toEqual([expect.objectContaining({ object: 'bank_account', bank_name: 'STRIPE TEST BANK', last4: '6789', default_for_currency: true })]);
    expect(JSON.stringify(list)).not.toMatch(/account_number|routing_number/);
  });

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

  // #5926: Stripe refuses a Transfer when the available balance, less a negative pending balance, does not cover it.
  it('refuses a Transfer from the platform balance that the available balance less a negative pending balance does not cover', () => {
    const fake = createFakeStripe();
    expect(post(fake, 'transfers', { amount: '588', destination: 'acct_s1' })[0]).toBe(200);
    fake.state.balance = { available: 40000, pending: -151000 };
    const [status, body] = post(fake, 'transfers', { amount: '588', destination: 'acct_s1' });
    expect(status).toBe(400);
    expect(body.error.code).toBe('balance_insufficient');
    fake.state.balance = { available: 154092, pending: -152120 };
    expect(post(fake, 'transfers', { amount: '588', destination: 'acct_s1' })[0]).toBe(200);
    expect(post(fake, 'transfers', { amount: '588', destination: 'acct_s1', source_transaction: 'ch_1' })[0]).toBe(200); // from a charge, not the balance
  });

  it('keeps a transfer\'s reversals and refuses to cancel a payment that is processing or paid', () => {
    const fake = createFakeStripe();
    const [, t] = post(fake, 'transfers', { amount: '500', destination: 'acct_s1' });
    post(fake, `transfers/${t.id}/reversals`, { amount: '200', 'metadata[purchaseId]': 'p1' });
    expect(get(fake, `transfers/${t.id}`)[1]).toMatchObject({ amount: 500, amount_reversed: 200 });
    expect(get(fake, `transfers/${t.id}/reversals`)[1].data).toHaveLength(1);
    // #5272: a list of the transfers in one group (the app looks for a late Transfer already made before making it again).
    const [, grouped] = post(fake, 'transfers', { amount: '300', destination: 'acct_s2', transfer_group: 'held-p9' });
    expect(get(fake, 'transfers?transfer_group=held-p9&limit=1')).toEqual([200, { object: 'list', data: [expect.objectContaining({ id: grouped.id, amount: 300 })], has_more: false }]);
    expect(get(fake, 'transfers?transfer_group=held-nothing&limit=1')[1].data).toEqual([]);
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

  // #5135: the tab. A card is saved on a SetupIntent (what the page's confirmCardSetup does) and a payment is confirmed with it off-session.
  it('saves a card on a set-up and collects a payment with it off-session', () => {
    const fake = createFakeStripe();
    const [, customer] = post(fake, 'customers', { 'metadata[userId]': 'u1' });
    const [, si] = post(fake, 'setup_intents', { customer: customer.id, usage: 'off_session', 'payment_method_types[]': 'card', 'metadata[userId]': 'u1', 'metadata[purpose]': 'tab' });
    expect(si).toMatchObject({ status: 'requires_payment_method', customer: customer.id, payment_method: null, metadata: { userId: 'u1', purpose: 'tab' } });
    expect(fake.saveCard('seti_nope')).toBeNull();
    fake.saveCard(si.id);
    const [, held] = get(fake, `setup_intents/${si.id}`);
    expect(held.status).toBe('succeeded');
    const [, pm] = get(fake, `payment_methods/${held.payment_method}`);
    expect(pm).toMatchObject({ type: 'card', customer: customer.id, card: { brand: 'visa', last4: '4242', funding: 'credit' } });

    const [, pi] = post(fake, 'payment_intents', { amount: '61', customer: customer.id, payment_method: pm.id, confirm: 'false', transfer_group: 'bo_1' });
    expect(pi.status).toBe('requires_payment_method');
    const [status, paid] = post(fake, `payment_intents/${pi.id}/confirm`, { payment_method: pm.id, off_session: 'true' });
    expect(status).toBe(200);
    expect(paid).toMatchObject({ status: 'succeeded', amount_received: 61 });
    expect(paid.latest_charge).toBeTruthy();
    expect(Object.values(fake.state.transfers)).toHaveLength(0); // no destination: the app sends each seller's transfer itself
    expect(post(fake, `payment_intents/${pi.id}/confirm`, { payment_method: pm.id, off_session: 'true' })[0]).toBe(400); // already paid

    expect(post(fake, `payment_methods/${pm.id}/detach`, {})[1].customer).toBeNull();
    const [, later] = post(fake, 'payment_intents', { amount: '50', customer: customer.id, payment_method: pm.id, confirm: 'false' });
    expect(post(fake, `payment_intents/${later.id}/confirm`, { payment_method: pm.id, off_session: 'true' })[0]).toBe(400); // a detached card is nobody's
  });

  // #5646: the adult check at sign-up reads funding and fingerprint from the saved card.
  it('saves a credit card with its own fingerprint by default; a walk can ask for a debit card, the same card twice, or a refusal', () => {
    const fake = createFakeStripe();
    const cardOn = (options) => {
      const [, si] = post(fake, 'setup_intents', { 'payment_method_types[]': 'card', 'metadata[userId]': 'u1' });
      const held = fake.saveCard(si.id, options);
      return { held, pm: held.payment_method ? get(fake, `payment_methods/${held.payment_method}`)[1] : null };
    };
    const first = cardOn();
    const second = cardOn();
    expect(first.pm.card.funding).toBe('credit');
    expect(first.pm.card.fingerprint).toBeTruthy();
    expect(second.pm.card.fingerprint).not.toBe(first.pm.card.fingerprint); // two cards, two people
    expect(cardOn({ funding: 'debit' }).pm.card.funding).toBe('debit');
    expect(cardOn({ fingerprint: 'fp_same' }).pm.card.fingerprint).toBe('fp_same');
    expect(cardOn({ fingerprint: 'fp_same' }).pm.card.fingerprint).toBe('fp_same');
    const refused = cardOn({ declinedAtSetup: 'card_declined' });
    expect(refused.pm).toBeNull();
    expect(refused.held).toMatchObject({ status: 'requires_payment_method', payment_method: null, last_setup_error: { type: 'card_error', code: 'card_declined', decline_code: 'generic_decline' } });
    // The same set-up, tried again with a good card, succeeds and drops the error.
    expect(fake.saveCard(refused.held.id)).toMatchObject({ status: 'succeeded', last_setup_error: null });
    // Once it has succeeded it takes no second card, as at Stripe; the card that was waiting is kept for the next set-up.
    const pmBefore = fake.state.setupIntents[refused.held.id].payment_method;
    fake.state.nextCard = { funding: 'debit' };
    const again = fake.saveCard(refused.held.id);
    expect(again.confirm_error).toMatchObject({ code: 'setup_intent_unexpected_state' });
    expect(fake.state.setupIntents[refused.held.id].payment_method).toBe(pmBefore);
    expect(fake.state.nextCard).toEqual({ funding: 'debit' });
  });

  it('refuses an off-session payment the way Stripe refuses a card, when the saved card is one that refuses', () => {
    const fake = createFakeStripe();
    const [, customer] = post(fake, 'customers', {});
    const [, si] = post(fake, 'setup_intents', { customer: customer.id });
    fake.state.nextCard = { refuses: 'card_declined' };
    fake.saveCard(si.id); // takes the next card, once
    expect(fake.state.nextCard).toBeNull();
    const pmId = fake.state.setupIntents[si.id].payment_method;
    const [, pi] = post(fake, 'payment_intents', { amount: '55', customer: customer.id, payment_method: pmId, confirm: 'false' });
    const [status, body] = post(fake, `payment_intents/${pi.id}/confirm`, { payment_method: pmId, off_session: 'true' });
    expect(status).toBe(402);
    expect(body.error).toMatchObject({ type: 'card_error', code: 'card_declined' });
    expect(get(fake, `payment_intents/${pi.id}`)[1]).toMatchObject({ status: 'requires_payment_method', latest_charge: null });
    expect(post(fake, `payment_intents/${pi.id}/cancel`, {})[1].status).toBe('canceled'); // the app cancels a payment that did not succeed
    const [, other] = post(fake, 'customers', {});
    const [, wrong] = post(fake, 'payment_intents', { amount: '55', customer: other.id, payment_method: pmId, confirm: 'false' });
    expect(post(fake, `payment_intents/${wrong.id}/confirm`, { payment_method: pmId, off_session: 'true' })[0]).toBe(400); // another customer's card
  });
  it('keeps a connected account\'s own balance (#5910): a Transfer adds, a reversal and a payout take away, and each is refused when the balance is short', () => {
    const fake = createFakeStripe();
    fake.state.accountBalances.acct_walk = 0;
    const handle = (method, path, body, stripeAccount) => fake.handle({ method, path, body: body ? new URLSearchParams(body).toString() : '', stripeAccount });
    const [, transfer] = handle('POST', 'transfers', { amount: '1000', currency: 'usd', destination: 'acct_walk' });
    expect(handle('GET', 'balance', null, 'acct_walk')[1].available[0].amount).toBe(1000);
    expect(handle('POST', `transfers/${transfer.id}/reversals`, { amount: '238', 'metadata[payoutRun]': 'run1' })[0]).toBe(200);
    expect(handle('GET', 'balance', null, 'acct_walk')[1].available[0].amount).toBe(762);
    const [okStatus, payout] = handle('POST', 'payouts', { amount: '700', currency: 'usd' }, 'acct_walk');
    expect(okStatus).toBe(200);
    expect(payout.status).toBe('pending');
    expect(handle('GET', 'payouts?limit=10', null, 'acct_walk')[1].data.map((p) => p.id)).toEqual([payout.id]);
    expect(handle('POST', 'payouts', { amount: '700', currency: 'usd' }, 'acct_walk')[0]).toBe(400); // 62 left
    expect(handle('POST', `transfers/${transfer.id}/reversals`, { amount: '100' })[0]).toBe(400); // 62 left, 100 asked
    // an account the walk has not set answers as the platform did before
    expect(handle('GET', 'balance', null, 'acct_other')[1].available[0].amount).toBe(fake.state.balance.available);
  });

  it('records the manual payout schedule an account was put on (#5910)', () => {
    const fake = createFakeStripe();
    const [status] = fake.handle({ method: 'POST', path: 'balance_settings', body: new URLSearchParams({ 'payments[payouts][schedule][interval]': 'manual' }).toString(), stripeAccount: 'acct_s' });
    expect(status).toBe(200);
    expect(fake.state.balanceSettings.acct_s.payments.payouts.schedule.interval).toBe('manual');
  });

  // #5924 (leaf #5990): a seller spending what they earned is an account debit, a charge whose source is their connected account.
  describe('an account debit', () => {
    it('takes the amount from the connected account\'s balance and brings it to the platform, less the 1.5% Stripe charges for it', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 3000; // $30.00 earned
      const platformBefore = fake.state.balance.available;
      const [status, payment] = post(fake, 'charges', { amount: '2000', currency: 'usd', source: 'acct_seller', transfer_group: 'order_AB12', 'metadata[basketOrderId]': 'bko_1' });
      expect(status).toBe(200);
      // "The API call returns the Payment created on the platform account. It doesn't return a Charge."
      expect(payment).toMatchObject({ object: 'charge', amount: 2000, currency: 'usd', status: 'succeeded', paid: true, source: { id: 'acct_seller', object: 'account' }, transfer_group: 'order_AB12', metadata: { basketOrderId: 'bko_1' }, fee: 30 });
      expect(payment.id).toMatch(/^py_/);
      expect(payment.source_transfer).toMatch(/^tr_/); // the Transfer on the connected account
      expect(fake.state.accountBalances.acct_seller).toBe(1000); // $10.00 left
      expect(fake.state.balance.available).toBe(platformBefore + 2000 - 30);
      expect(fake.state.accountDebits).toEqual([{ id: payment.id, account: 'acct_seller', amount: 2000, fee: 30 }]);
      expect(accountDebitFeeCents(2000)).toBe(30);
      // Read back like any charge, the fee on its balance transaction when expanded.
      expect(get(fake, `charges/${payment.id}?expand%5B%5D=balance_transaction`)[1].balance_transaction).toMatchObject({ amount: 2000, fee: 30, net: 1970 });
    });

    it('goes through when the balance does not cover it, and leaves the account below zero, as the provider does (#6016)', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 1999;
      const platformBefore = fake.state.balance.available;
      const [status, payment] = post(fake, 'charges', { amount: '2000', currency: 'usd', source: 'acct_seller' });
      expect(status).toBe(200);
      expect(payment).toMatchObject({ status: 'succeeded', paid: true, amount: 2000 });
      expect(fake.state.accountBalances.acct_seller).toBe(-1);
      expect(fake.state.balance.available).toBe(platformBefore + 2000 - 30);
      // The account's own balance reads below zero, which is what the app looks at after a debit.
      expect(fake.handle({ method: 'GET', path: 'balance', body: '', stripeAccount: 'acct_seller' })[1].available[0].amount).toBe(-1);
      // A Transfer back to the account makes it good again.
      expect(post(fake, 'transfers', { amount: '2000', currency: 'usd', destination: 'acct_seller' })[0]).toBe(200);
      expect(fake.state.accountBalances.acct_seller).toBe(1999);
    });

    it('an account the walk has given no balance holds nothing', () => {
      const fake = createFakeStripe();
      const [status, body] = post(fake, 'charges', { amount: '100', currency: 'usd', source: 'acct_unknown' });
      expect(status).toBe(400);
      expect(body.error.code).toBe('balance_insufficient');
      expect('acct_unknown' in fake.state.accountBalances).toBe(false);
    });

    it('refuses what Stripe refuses: no amount, more than $100,000, another currency; and any direct charge that is not an account debit', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 20_000_000;
      expect(post(fake, 'charges', { amount: '0', currency: 'usd', source: 'acct_seller' })[0]).toBe(400);
      expect(post(fake, 'charges', { amount: '12.5', currency: 'usd', source: 'acct_seller' })[0]).toBe(400);
      expect(post(fake, 'charges', { amount: '10000001', currency: 'usd', source: 'acct_seller' })[0]).toBe(400);
      expect(post(fake, 'charges', { amount: '10000000', currency: 'usd', source: 'acct_seller' })[0]).toBe(200);
      expect(post(fake, 'charges', { amount: '100', currency: 'eur', source: 'acct_seller' })[0]).toBe(400);
      expect(post(fake, 'charges', { amount: '100', currency: 'usd', source: 'tok_visa' })[0]).toBe(400);
      expect(post(fake, 'charges', { amount: '100', currency: 'usd' })[0]).toBe(400);
    });

    it('a transfer back to that account, the way a refund of such an order returns the money, raises its balance again', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 3000;
      post(fake, 'charges', { amount: '2000', currency: 'usd', source: 'acct_seller' });
      const [status] = post(fake, 'transfers', { amount: '2000', currency: 'usd', destination: 'acct_seller' });
      expect(status).toBe(200);
      expect(fake.state.accountBalances.acct_seller).toBe(3000);
    });

    it('asked for again under the same key, answers with the first debit and takes nothing more (#5991)', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 3000;
      const ask = () => fake.handle({ method: 'POST', path: 'charges', body: new URLSearchParams({ amount: '2000', currency: 'usd', source: 'acct_seller' }).toString(), idempotencyKey: 'earnings-debit:bko_1' });
      const [, first] = ask();
      const [status, second] = ask();
      expect(status).toBe(200);
      expect(second.id).toBe(first.id);
      expect(fake.state.accountBalances.acct_seller).toBe(1000);
      expect(fake.state.accountDebits).toHaveLength(1);
    });

    it('is found again by its transfer group, and a group with no debit lists nothing (#5991)', () => {
      const fake = createFakeStripe();
      fake.state.accountBalances.acct_seller = 3000;
      const [, made] = post(fake, 'charges', { amount: '2000', currency: 'usd', source: 'acct_seller', transfer_group: 'bko_1', 'metadata[basketOrderId]': 'bko_1' });
      const list = (group) => fake.handle({ method: 'GET', path: `charges?transfer_group=${group}&limit=10` })[1];
      expect(list('bko_1').data.map((c) => c.id)).toEqual([made.id]);
      expect(list('bko_2').data).toEqual([]);
    });
  });
});
