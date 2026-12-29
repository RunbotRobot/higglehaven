// #5543 (from the #5143 walk, higglehaven3): a small stateful fake of the parts of Stripe's API the Worker calls, for walking a payment
// path on a local world with no keys. Pure: it holds its state in the object `createFakeStripe()` returns and touches no network and no
// Node API, so it is unit-tested (scripts/fake-stripe-lib.test.mjs) and the server that serves it (scripts/local-fake-stripe.mjs) is thin.
//
// What it copies on purpose (each was learned the hard way in #5143): a destination charge at Stripe makes the seller's Transfer for the
// WHOLE charge and takes the application fee back, so a returned payment reads as fully recovered only when the fake does the same; a refund
// of a bank payment is `pending`, a card one `succeeded`; a read of a payment returns `latest_charge` as an id unless the request expands it.
//
// For the tab (#5135): a Customer, a SetupIntent the page confirms (`saveCard`, what Stripe.js's confirmCardSetup does: a card payment method
// attached to the SetupIntent's Customer), and a payment confirmed off-session with that saved card, which succeeds at once or is refused with
// a 402 card error when the saved card was made as one that refuses (`saveCard(id, { refuses: 'card_declined' })`).

// Stripe's form encoding (a[b][c]=1, a[0]=x) back into an object.
export function parseForm(body) {
  const out = {};
  for (const [key, value] of new URLSearchParams(body || '')) {
    const parts = key.replace(/\]/g, '').split('[');
    let at = out;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) at[part] = value;
      else at = at[part] = at[part] || {};
    });
  }
  return out;
}
const num = (v) => (v === undefined ? undefined : Number(v));
const listOf = (v) => (v && typeof v === 'object' ? Object.values(v) : v ? [v] : undefined);

// The fee Stripe keeps on a payment made in the United States with a domestic card or bank account (its published prices). The walk of
// the price model (#5817) follows the money to the cent, so the fake has to take what Stripe would.
export function stripeFeeCents(paymentIntent) {
  const amount = Number(paymentIntent?.amount) || 0;
  if ((paymentIntent?.payment_method_types || []).includes('us_bank_account')) return Math.min(Math.round(amount * 0.008), 500);
  return Math.round(amount * 0.029) + 30;
}

// #5924: what Stripe charges a platform for an account debit: its Connect pricing page reads "1.5% of debit volume" for a platform that
// handles its own pricing (read 2026-12-28, on the issue). No flat part is stated there.
export function accountDebitFeeCents(amount) {
  return Math.round((Number(amount) || 0) * 0.015);
}

// `firstId` (#5991): where the ids it hands out start counting, so two fakes writing into one database never hand out the same id.
export function createFakeStripe({ firstId = 0 } = {}) {
  const state = { charges: {}, intents: {}, transfers: {}, refunds: {}, feeRefunds: [], reversals: [], disputes: {}, customers: {}, setupIntents: {}, paymentMethods: {}, nextCard: null, balance: { available: 5000000, pending: 0 }, accountBalances: {}, accountDebits: [], debitByKey: {}, payouts: {}, balanceSettings: {}, calls: [], failNext: [], refusedOutbound: [] };
  let n = firstId;
  const id = (prefix) => `${prefix}_walk_${String(++n).padStart(3, '0')}`;

  // -> [httpStatus, body] for one Stripe request. `path` is what follows /v1/, query string included.
  function answer(method, path, form, stripeAccount = null, idempotencyKey = null) {
    const [resource, a, b] = path.split('?')[0].split('/');
    const failing = state.failNext.findIndex((f) => path.startsWith(f.path));
    if (failing >= 0) {
      const [f] = state.failNext.splice(failing, 1);
      return [400, { error: { message: f.message, type: 'invalid_request_error' } }];
    }
    if (resource === 'payment_intents') {
      if (method === 'POST' && !a) {
        // As Stripe does: off_session is taken only together with confirm=true. The tab's first run against Stripe's test mode found the app
        // sending it on an unconfirmed create, which every fake had accepted (#5135).
        if (form.off_session && String(form.confirm) !== 'true') return [400, { error: { message: 'off_session can only be used with confirm=true', type: 'invalid_request_error' } }];
        const pi = {
          id: id('pi'), object: 'payment_intent', status: 'requires_payment_method', amount: num(form.amount), currency: form.currency || 'usd',
          application_fee_amount: num(form.application_fee_amount) ?? null, metadata: form.metadata || {},
          payment_method_types: listOf(form.payment_method_types) || ['card'], transfer_data: form.transfer_data || null,
          transfer_group: form.transfer_group || null, on_behalf_of: form.on_behalf_of || null, customer: form.customer || null, payment_method: form.payment_method || null,
          latest_charge: null, last_payment_error: null, next_action: null, created: Math.floor(Date.now() / 1000),
        };
        pi.client_secret = `${pi.id}_secret_walk`;
        state.intents[pi.id] = pi;
        return [200, pi];
      }
      const pi = state.intents[a];
      if (!pi) return [404, { error: { message: `No such payment_intent: '${a}'`, code: 'resource_missing' } }];
      if (method === 'POST' && b === 'cancel') {
        if (['processing', 'succeeded'].includes(pi.status)) return [400, { error: { message: `You cannot cancel this PaymentIntent because it has a status of ${pi.status}.` } }];
        pi.status = 'canceled';
        return [200, pi];
      }
      if (method === 'POST' && b === 'confirm') {
        // A server-side confirm with a saved card (the tab's off-session collection). The card either pays at once or is refused the way Stripe
        // refuses a card: a 402 whose error is a card_error, the payment left needing a payment method.
        if (!['requires_payment_method', 'requires_confirmation'].includes(pi.status)) return [400, { error: { message: `You cannot confirm this PaymentIntent because it has a status of ${pi.status}.`, type: 'invalid_request_error', code: 'payment_intent_unexpected_state' } }];
        const pm = state.paymentMethods[form.payment_method || pi.payment_method];
        if (!pm) return [400, { error: { message: `No such PaymentMethod: '${form.payment_method || pi.payment_method}'`, type: 'invalid_request_error', code: 'resource_missing' } }];
        if (!pm.customer || (pi.customer && pm.customer !== pi.customer)) return [400, { error: { message: 'The provided PaymentMethod does not belong to the Customer on this PaymentIntent.', type: 'invalid_request_error' } }];
        pi.payment_method = pm.id;
        if (pm.refuses) {
          pi.status = 'requires_payment_method';
          pi.last_payment_error = { code: pm.refuses, message: pm.refuses === 'authentication_required' ? 'This payment requires authentication.' : 'Your card was declined.', type: 'card_error' };
          return [402, { error: { ...pi.last_payment_error, payment_intent: { id: pi.id, status: pi.status } } }];
        }
        settle(pi.id, 'succeeded');
        return [200, pi];
      }
      if (method === 'POST') { Object.assign(pi.metadata, form.metadata || {}); if (form.transfer_group) pi.transfer_group = form.transfer_group; return [200, pi]; }
      const expanded = /expand(\[|%5B)(\]|%5D)=latest_charge/.test(path);
      return [200, expanded && pi.latest_charge ? { ...pi, latest_charge: state.charges[pi.latest_charge] } : pi];
    }
    // #5924 (leaf #5990): an account debit, the one call Stripe's page gives for taking money from a connected account's balance: a
    // charge on the platform whose `source` is the account's id (docs.stripe.com/connect/account-debits: "The API call returns the
    // Payment created on the platform account. It doesn't return a Charge", and it "creates a Transfer on the connected account").
    // The amount leaves that account's balance and arrives in the platform's, less what Stripe charges the platform for the debit.
    // Stripe's page: "Debiting an account can't make the connected account balance become negative unless you have reserves enabled
    // (on by default for all new platforms created after January 31, 2017) and have a bank account in the same currency as the debit."
    // Our platform has both, and test mode showed what that means (e2e/earnings-real-stripe.test.mjs, 2026-12-29, #6016): a debit of
    // $99,999.00 from an account holding $29.80 came back succeeded. So a debit the balance does not cover GOES THROUGH here too and
    // leaves the account below zero; the app is what has to notice. An account the walk has not given a balance (state.accountBalances)
    // is not one of ours and is refused. The 1.5% leaves the platform at once, as test mode showed.
    // Any other charge made directly is not something the app does, and is refused so a wrong call cannot pass unnoticed.
    if (resource === 'charges' && method === 'POST' && !a) {
      const source = typeof form.source === 'string' ? form.source : '';
      // #5991: a debit asked for again under the same key is answered with the first one, as the provider does, and takes nothing more.
      if (idempotencyKey && state.debitByKey[idempotencyKey]) return [200, state.charges[state.debitByKey[idempotencyKey]]];
      if (!source.startsWith('acct_')) return [400, { error: { type: 'invalid_request_error', param: 'source', message: 'The fake takes a direct charge only as an account debit: `source` must be a connected account.' } }];
      const amount = num(form.amount);
      if (!Number.isInteger(amount) || amount <= 0) return [400, { error: { type: 'invalid_request_error', param: 'amount', message: 'Invalid positive integer' } }];
      if (amount > 10_000_000) return [400, { error: { type: 'invalid_request_error', param: 'amount', message: 'Amount must be no more than $100,000.00' } }];
      if ((form.currency || 'usd') !== 'usd') return [400, { error: { type: 'invalid_request_error', param: 'currency', message: 'The currency must match the default currency of the connected account.' } }];
      if (!(source in state.accountBalances)) return [400, { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'The connected account has insufficient funds in its Stripe balance for this debit.' } }];
      const held = state.accountBalances[source];
      state.accountBalances[source] = held - amount;
      const fee = accountDebitFeeCents(amount);
      state.balance.available += amount - fee;
      const payment = {
        id: id('py'), object: 'charge', amount, amount_refunded: 0, currency: 'usd', status: 'succeeded', paid: true, refunded: false,
        source: { id: source, object: 'account' }, source_transfer: id('tr'), payment_intent: null, transfer: null, application_fee: null,
        transfer_group: form.transfer_group || null, description: form.description || null, metadata: form.metadata || {},
        fee, balance_transaction: id('txn'), created: Math.floor(Date.now() / 1000),
      };
      state.charges[payment.id] = payment;
      state.accountDebits.push({ id: payment.id, account: source, amount, fee });
      if (idempotencyKey) state.debitByKey[idempotencyKey] = payment.id;
      return [200, payment];
    }
    // #5991: the charges of one transfer group, which is how an account debit whose answer was lost is found again. That the provider lists
    // an account debit this way is a guess to be settled by the test-mode walk (#5994).
    if (resource === 'charges' && method === 'GET' && !a) {
      const wanted = new URLSearchParams(path.split('?')[1] || '').get('transfer_group');
      return [200, { object: 'list', data: Object.values(state.charges).filter((c) => wanted && c.transfer_group === wanted), has_more: false }];
    }
    // #5817: the price model reads the fee Stripe really took from the charge's balance transaction (worker/lib/basket-checkout.js
    // storeStripeFee). A charge that has been paid carries one; it is handed back whole only when the request expands it, as Stripe does.
    if (resource === 'charges' && method === 'GET' && a) {
      const ch = state.charges[a];
      if (!ch) return [404, { error: { message: `No such charge: '${a}'`, code: 'resource_missing' } }];
      const expanded = /expand(\[|%5B)(\]|%5D)=balance_transaction/.test(path);
      return [200, expanded && ch.balance_transaction ? { ...ch, balance_transaction: { id: ch.balance_transaction, object: 'balance_transaction', amount: ch.amount, fee: ch.fee, net: ch.amount - ch.fee } } : ch];
    }
    if (resource === 'transfers') {
      if (method === 'POST' && !a) {
        const drawable = state.balance.available + Math.min(state.balance.pending, 0);
        if (!form.source_transaction && num(form.amount) > drawable) return [400, { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'You have insufficient available funds in your Stripe account. Try adding funds directly to your available balance.' } }];
        const t = { id: id('tr'), object: 'transfer', amount: num(form.amount), amount_reversed: 0, currency: form.currency || 'usd', destination: form.destination, transfer_group: form.transfer_group || null, source_transaction: form.source_transaction || null, metadata: form.metadata || {}, reversed: false };
        state.transfers[t.id] = t;
        if (t.destination in state.accountBalances) state.accountBalances[t.destination] += t.amount; // #5910: a tracked connected account holds what it is sent
        return [200, t];
      }
      if (method === 'GET' && !a) { // #5272: the transfers of one group, as the late Transfer and a held sale's refund look for theirs
        const wanted = new URLSearchParams(path.split('?')[1] || '').get('transfer_group');
        return [200, { object: 'list', data: Object.values(state.transfers).filter((t) => !wanted || t.transfer_group === wanted), has_more: false }];
      }
      const t = state.transfers[a];
      if (!t) return [404, { error: { message: `No such transfer: '${a}'`, code: 'resource_missing' } }];
      if (b === 'reversals' && method === 'POST') {
        const amount = num(form.amount) ?? (t.amount - t.amount_reversed);
        // #5910: a reversal is taken from the destination's own balance, and Stripe refuses it when that balance does not cover it.
        if (t.destination in state.accountBalances) {
          if (state.accountBalances[t.destination] < amount) return [400, { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'The connected account has insufficient funds to cover the reversal.' } }];
          state.accountBalances[t.destination] -= amount;
        }
        t.amount_reversed += amount; t.reversed = t.amount_reversed >= t.amount;
        const r = { id: id('trr'), object: 'transfer_reversal', amount, transfer: t.id, metadata: form.metadata || {} };
        state.reversals.push(r);
        return [200, r];
      }
      if (b === 'reversals') return [200, { object: 'list', data: state.reversals.filter((r) => r.transfer === t.id), has_more: false }];
      if (method === 'POST') { Object.assign(t.metadata, form.metadata || {}); return [200, t]; }
      return [200, t];
    }
    if (resource === 'refunds' && method === 'POST') {
      const pi = form.payment_intent ? state.intents[form.payment_intent] : Object.values(state.intents).find((p) => p.latest_charge && (p.latest_charge.id || p.latest_charge) === form.charge);
      const bank = pi && pi.payment_method_types.includes('us_bank_account');
      const r = { id: id('re'), object: 'refund', amount: num(form.amount) ?? pi?.amount, status: bank ? 'pending' : 'succeeded', payment_intent: pi?.id || null, charge: form.charge || null, metadata: form.metadata || {}, form };
      state.refunds[r.id] = r;
      return [200, r];
    }
    if (resource === 'refunds' && method === 'GET') { // #5551: the refunds already made on a payment
      const wanted = new URLSearchParams(path.split('?')[1] || '').get('payment_intent');
      return [200, { object: 'list', data: Object.values(state.refunds).filter((r) => !wanted || r.payment_intent === wanted), has_more: false }];
    }
    if (resource === 'application_fees' && b === 'refunds' && method === 'POST') {
      const r = { id: id('fr'), object: 'fee_refund', fee: a, amount: num(form.amount) ?? null };
      state.feeRefunds.push(r);
      return [200, r];
    }
    // #5913: where a connected account's payouts go. Stripe's own test bank, as a seller's account in test mode shows it.
    if (resource === 'accounts' && method === 'GET' && a && b === 'external_accounts') {
      return [200, { object: 'list', data: [{ id: 'ba_walk', object: 'bank_account', bank_name: 'STRIPE TEST BANK', last4: '6789', default_for_currency: true, currency: 'usd', country: 'US' }], has_more: false }];
    }
    // #5926: the platform's balance is settable (state.balance), and a Transfer is refused as Stripe refuses it: when the available balance,
    // less what a negative pending balance owes, does not cover it. Only a Transfer from the platform balance (no source_transaction) draws on it.
    // #5910: a connected account's own balance (the Stripe-Account header) is the walk's to set (state.accountBalances); an account the walk has not set
    // answers as the platform did before, so earlier walks are unchanged.
    if (resource === 'balance' && stripeAccount && stripeAccount in state.accountBalances) {
      return [200, { object: 'balance', available: [{ amount: state.accountBalances[stripeAccount], currency: 'usd' }], pending: [{ amount: 0, currency: 'usd' }] }];
    }
    // #5910: a payout from a connected account's balance (a tracked one is debited, and refused when short), its status settable by the walk,
    // the account's recent payouts listed, and the manual schedule recorded.
    if (resource === 'payouts') {
      if (method === 'POST' && !a) {
        const amount = num(form.amount);
        if (stripeAccount && stripeAccount in state.accountBalances) {
          if (state.accountBalances[stripeAccount] < amount) return [400, { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'You have insufficient funds in your Stripe account for this payout.' } }];
          state.accountBalances[stripeAccount] -= amount;
        }
        const po = { id: id('po'), object: 'payout', amount, currency: form.currency || 'usd', status: 'pending', account: stripeAccount, metadata: form.metadata || {}, created: Math.floor(Date.now() / 1000) };
        state.payouts[po.id] = po;
        return [200, po];
      }
      if (method === 'GET' && !a) return [200, { object: 'list', data: Object.values(state.payouts).filter((p) => p.account === stripeAccount).reverse().slice(0, 10), has_more: false }];
      const po = state.payouts[a];
      return po ? [200, po] : [404, { error: { message: `No such payout: '${a}'`, code: 'resource_missing' } }];
    }
    if (resource === 'balance_settings' && method === 'POST') {
      state.balanceSettings[stripeAccount] = form;
      return [200, { object: 'balance_settings', payments: form.payments || {} }];
    }
    if (resource === 'balance') return [200, { object: 'balance', available: [{ amount: state.balance.available, currency: 'usd' }], pending: [{ amount: state.balance.pending, currency: 'usd' }] }];
    if (resource === 'accounts' && method === 'GET' && a && !b) {
      return [200, { id: a, object: 'account', charges_enabled: true, payouts_enabled: true, details_submitted: true, capabilities: { transfers: 'active', card_payments: 'active' }, requirements: { currently_due: [], past_due: [], eventually_due: [], disabled_reason: null, pending_verification: [] }, future_requirements: { currently_due: [], past_due: [], eventually_due: [] } }];
    }
    if (resource === 'disputes' && method === 'POST') { state.disputes[a] = { ...(state.disputes[a] || { id: a }), evidence: form.evidence || {} }; return [200, state.disputes[a]]; }
    if (resource === 'customers' && method === 'POST' && !a) {
      const customer = { id: id('cus'), object: 'customer', metadata: form.metadata || {} };
      state.customers[customer.id] = customer;
      return [200, customer];
    }
    if (resource === 'setup_intents') {
      if (method === 'POST' && !a) {
        const si = { id: id('seti'), object: 'setup_intent', status: 'requires_payment_method', customer: form.customer || null, usage: form.usage || 'off_session', payment_method: null, payment_method_types: listOf(form.payment_method_types) || ['card'], metadata: form.metadata || {} };
        si.client_secret = `${si.id}_secret_walk`;
        state.setupIntents[si.id] = si;
        return [200, si];
      }
      const si = state.setupIntents[a];
      return si ? [200, si] : [404, { error: { message: `No such setupintent: '${a}'`, code: 'resource_missing' } }];
    }
    if (resource === 'payment_methods' && a) {
      const pm = state.paymentMethods[a];
      if (!pm) return [404, { error: { message: `No such PaymentMethod: '${a}'`, code: 'resource_missing' } }];
      if (method === 'POST' && b === 'detach') pm.customer = null;
      return [200, pm];
    }
    if (resource === 'account') return [200, { id: 'acct_walk_platform', object: 'account', data: [] }];
    return [200, { id: id('obj'), object: resource }];
  }

  // One request the Worker made to api.stripe.com: records it and answers it. Never throws; a fault in the fake is a 500 the walk will show.
  function handle({ method, path, body = '', idempotencyKey = null, stripeAccount = null }) {
    const form = method === 'GET' ? {} : parseForm(body);
    let status = 200;
    let answerBody = {};
    try { [status, answerBody] = answer(method, path, form, stripeAccount, idempotencyKey); } catch (err) { status = 500; answerBody = { error: { message: `fake stripe threw: ${err.message}` } }; }
    state.calls.push({ at: new Date().toISOString(), method, path, form, idempotencyKey, stripeAccount, status });
    return [status, answerBody];
  }

  // What Stripe does to a payment as it moves: `processing` (a bank debit on its way), `succeeded` (the money arrived; for a charge with a
  // destination Stripe makes the seller's transfer itself), `failed` (the debit did not go through). Returns the payment, or null if unknown.
  function settle(paymentIntentId, status) {
    const held = state.intents[paymentIntentId];
    if (!held) return null;
    if (!held.latest_charge) { const ch = { id: id('ch'), object: 'charge', amount: held.amount, payment_intent: held.id, transfer: null, application_fee: null, refunded: false, amount_refunded: 0 }; state.charges[ch.id] = ch; held.latest_charge = ch.id; }
    const charge = state.charges[held.latest_charge];
    if (status === 'processing') held.status = 'processing';
    if (status === 'succeeded') {
      held.status = 'succeeded'; held.amount_received = held.amount;
      // What Stripe takes for itself on a United States payment: 2.9% and 30 cents by card, 0.8% (at most $5.00) from a bank account.
      if (charge.fee == null) { charge.fee = stripeFeeCents(held); charge.balance_transaction = id('txn'); }
      if (held.transfer_data?.destination && !charge.transfer) {
        const fee = held.application_fee_amount || 0;
        // Stripe transfers the WHOLE charge to the destination and takes the application fee back from that account; the seller keeps the difference.
        const t = { id: id('tr'), object: 'transfer', amount: Number(held.transfer_data.amount ?? held.amount), applicationFeeTakenBack: fee, amount_reversed: 0, currency: 'usd', destination: held.transfer_data.destination, source_transaction: charge.id, metadata: {}, reversed: false, madeBy: 'stripe (destination charge)' };
        state.transfers[t.id] = t; charge.transfer = t.id;
        if (fee) charge.application_fee = id('fee');
      }
    }
    if (status === 'failed') { held.status = 'requires_payment_method'; held.last_payment_error = { code: 'payment_intent_payment_attempt_failed', message: 'The bank account could not be debited.', type: 'invalid_request_error' }; }
    return held;
  }

  // What Stripe.js's confirmCardSetup does to a SetupIntent: a card payment method is made, attached to the SetupIntent's Customer, and the
  // SetupIntent succeeds. `refuses` ('card_declined' or 'authentication_required') makes it a card that saves and then refuses every
  // off-session payment, like Stripe's own test cards for that. With no options it takes what `state.nextCard` holds, once. Returns the
  // SetupIntent, or null if unknown.
  // #5646: the adult check at sign-up reads the saved card's funding type and fingerprint (worker/lib/stripe.js handleConfirmCard), so the
  // card carries both: a credit card by default (`funding`: 'credit' | 'debit' | 'prepaid'), and a fingerprint that is its own unless the
  // walk names one (`fingerprint`, to save "the same card" on a second account). `declinedAtSetup` (a decline code such as
  // 'card_declined') is a card the provider refuses outright: nothing is saved and the SetupIntent carries the error Stripe.js would return.
  // The answer may carry `confirm_error`: what Stripe.js returns in place of a set-up when this confirm itself was not accepted.
  function saveCard(setupIntentId, options) {
    const si = state.setupIntents[setupIntentId];
    if (!si) return null;
    // A set-up that already succeeded is not confirmed again: Stripe answers 400 `setup_intent_unexpected_state` (its pages do not
    // say so; its test mode does, asked by e2e/verify-card-refusal-real-stripe.test.mjs and printed there as a NOTE). So a page that
    // wants a second card must fetch a second set-up (#5646). The next card stays for that one.
    if (si.status === 'succeeded') {
      return { ...si, confirm_error: { type: 'invalid_request_error', code: 'setup_intent_unexpected_state', message: 'You cannot confirm this SetupIntent because it has already succeeded after being previously confirmed.' } };
    }
    const card = options ?? state.nextCard ?? {};
    if (!options) state.nextCard = null;
    if (card.declinedAtSetup) {
      si.status = 'requires_payment_method';
      si.last_setup_error = { type: 'card_error', code: 'card_declined', decline_code: card.declinedAtSetup === 'card_declined' ? 'generic_decline' : card.declinedAtSetup, message: 'Your card was declined.' };
      return si;
    }
    const pmId = id('pm');
    const pm = {
      id: pmId, object: 'payment_method', type: 'card', customer: si.customer,
      card: { brand: card.brand || 'visa', last4: card.last4 || (card.refuses ? '0341' : '4242'), funding: card.funding || 'credit', fingerprint: card.fingerprint || `fp_${pmId}` },
      refuses: card.refuses || null,
    };
    state.paymentMethods[pm.id] = pm;
    si.payment_method = pm.id;
    si.status = 'succeeded';
    si.last_setup_error = null;
    return si;
  }

  return { state, handle, settle, saveCard };
}
