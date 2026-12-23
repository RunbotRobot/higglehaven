// #5135: saving a card for a tab: every way the two halves of the sequence can end.
import { describe, expect, it } from 'vitest';
import { beginTabCard, finishTabCard } from './tabCardStep.js';
import { tabAgreementSentence, TAB_NOT_AGREED, TAB_SAVE_FAILED } from '../../shared/tab-copy.js';
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';

const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const card = {};

function fakes({ setup, confirmSetup, confirm } = {}) {
  const calls = [];
  return {
    calls,
    api: {
      setup: async () => { calls.push('setup'); return setup ? setup() : { clientSecret: 'seti_secret', publishableKey: 'pk_test', simulated: false }; },
      confirm: async (id) => { calls.push(`confirm:${id}`); return confirm ? confirm(id) : { card: { brand: 'visa', last4: '4242' } }; },
    },
    stripe: { confirmCardSetup: async (secret) => { calls.push(`confirmCardSetup:${secret}`); return confirmSetup ? confirmSetup() : { setupIntent: { id: 'seti_1' } }; } },
  };
}

describe('beginTabCard', () => {
  it('asks nothing of the server until the shopper has agreed', async () => {
    const f = fakes();
    for (const agreed of [false, undefined, 'yes', 1]) {
      expect(await beginTabCard({ agreed, api: f.api })).toEqual({ outcome: 'not_agreed', message: TAB_NOT_AGREED });
    }
    expect(f.calls).toEqual([]);
  });

  it('makes the SetupIntent and hands back the key the page needs to make its Stripe instance and card field', async () => {
    const f = fakes();
    const out = await beginTabCard({ agreed: true, api: f.api });
    expect(out).toEqual({ outcome: 'ready', setup: { clientSecret: 'seti_secret', publishableKey: 'pk_test', simulated: false } });
    expect(f.calls).toEqual(['setup']);
  });

  it('says so where Stripe is not configured (the server answers simulated)', async () => {
    const f = fakes({ setup: () => ({ clientSecret: null, publishableKey: null, simulated: true }) });
    expect((await beginTabCard({ agreed: true, api: f.api })).outcome).toBe('simulated');
  });

  it('shows our own route\'s sentence as it is (a refusal with its numbers), and falls back when there is none', async () => {
    const a = fakes({ setup: () => { throw new Error('Too many tries. Try again in about 4 minutes.'); } });
    expect(await beginTabCard({ agreed: true, api: a.api })).toEqual({ outcome: 'failed', message: 'Too many tries. Try again in about 4 minutes.' });
    const b = fakes({ setup: () => { throw new Error(''); } });
    expect(await beginTabCard({ agreed: true, api: b.api })).toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
  });
});

describe('finishTabCard', () => {
  const setup = { clientSecret: 'seti_secret', publishableKey: 'pk_test', simulated: false };

  it('confirms with Stripe, then has the server read the card back, in that order', async () => {
    const f = fakes();
    const out = await finishTabCard({ setup, stripe: f.stripe, cardElement: card, api: f.api });
    expect(out).toEqual({ outcome: 'saved', card: { brand: 'visa', last4: '4242' } });
    expect(f.calls).toEqual(['confirmCardSetup:seti_secret', 'confirm:seti_1']);
  });

  it('records that there was nothing to collect where Stripe is not configured, without touching Stripe', async () => {
    const f = fakes({ confirm: () => ({ card: null, simulated: true }) });
    expect(await finishTabCard({ setup: { simulated: true }, stripe: null, cardElement: null, api: f.api })).toEqual({ outcome: 'simulated' });
    expect(f.calls).toEqual(['confirm:null']);
  });

  it('says why a card was refused, in the sign-up step\'s sentences, and never calls confirm', async () => {
    const f = fakes({ confirmSetup: () => ({ error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }) });
    const out = await finishTabCard({ setup, stripe: f.stripe, cardElement: card, api: f.api });
    expect(out.outcome).toBe('refused');
    expect(out.message).toMatch(/declined/i);
    expect(out.message).not.toBe('Your card was declined.');
    expect(f.calls.some((c) => c.startsWith('confirm:'))).toBe(false);
  });

  it('never shows a library error: a thrown Stripe.js failure is said in our words', async () => {
    const f = fakes();
    const stripe = { confirmCardSetup: async () => { throw new Error('Stripe.js internal: x'); } };
    expect(await finishTabCard({ setup, stripe, cardElement: card, api: f.api })).toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
  });

  it('shows our own route\'s sentence as it is, and falls back when there is none or no card comes back', async () => {
    const a = fakes({ confirm: () => { throw new Error('Too many tries. Try again in about 4 minutes.'); } });
    expect(await finishTabCard({ setup, stripe: a.stripe, cardElement: card, api: a.api }))
      .toEqual({ outcome: 'failed', message: 'Too many tries. Try again in about 4 minutes.' });
    const b = fakes({ confirm: () => { throw new Error(''); } });
    expect(await finishTabCard({ setup, stripe: b.stripe, cardElement: card, api: b.api })).toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
    const c = fakes({ confirm: () => ({ card: null }) });
    expect(await finishTabCard({ setup, stripe: c.stripe, cardElement: card, api: c.api })).toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
  });
});

describe('tabAgreementSentence', () => {
  it('names the minimum from the one constant, says the product is theirs at once and when the card is charged', () => {
    const text = tabAgreementSentence(CARD_MINIMUM_CENTS, money);
    expect(text).toContain('$0.50');
    expect(text).toMatch(/yours at once/);
    expect(text).toMatch(/when the tab reaches \$0\.50, or when you next pay for a cart by card, whichever comes first/);
    expect(text).toMatch(/Nothing is charged until then/);
    expect(tabAgreementSentence(75, money)).toContain('$0.75');
  });
});
