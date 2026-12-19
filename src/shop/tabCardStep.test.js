// #5135: saving a card for a tab: every way the sequence can end.
import { describe, expect, it } from 'vitest';
import { saveTabCard } from './tabCardStep.js';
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
    getStripe: async (key) => { calls.push(`stripe:${key}`); return { confirmCardSetup: async (secret) => { calls.push(`confirmCardSetup:${secret}`); return confirmSetup ? confirmSetup() : { setupIntent: { id: 'seti_1' } }; } }; },
  };
}

describe('saveTabCard', () => {
  it('asks nothing of the server until the shopper has agreed', async () => {
    const f = fakes();
    for (const agreed of [false, undefined, 'yes', 1]) {
      expect(await saveTabCard({ agreed, api: f.api, getStripe: f.getStripe, cardElement: card })).toEqual({ outcome: 'not_agreed', message: TAB_NOT_AGREED });
    }
    expect(f.calls).toEqual([]);
  });

  it('sets up, confirms with Stripe, then has the server read it back, in that order', async () => {
    const f = fakes();
    const out = await saveTabCard({ agreed: true, api: f.api, getStripe: f.getStripe, cardElement: card });
    expect(out).toEqual({ outcome: 'saved', card: { brand: 'visa', last4: '4242' } });
    expect(f.calls).toEqual(['setup', 'stripe:pk_test', 'confirmCardSetup:seti_secret', 'confirm:seti_1']);
  });

  it('skips Stripe where it is not configured (the server answers simulated)', async () => {
    const f = fakes({ setup: () => ({ clientSecret: null, publishableKey: null, simulated: true }), confirm: () => ({ card: null, simulated: true }) });
    expect(await saveTabCard({ agreed: true, api: f.api, getStripe: f.getStripe, cardElement: card })).toEqual({ outcome: 'simulated' });
    expect(f.calls).toEqual(['setup', 'confirm:null']);
  });

  it('says why a card was refused, in the sign-up step\'s sentences, and never calls confirm', async () => {
    const f = fakes({ confirmSetup: () => ({ error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } }) });
    const out = await saveTabCard({ agreed: true, api: f.api, getStripe: f.getStripe, cardElement: card });
    expect(out.outcome).toBe('refused');
    expect(out.message).toMatch(/declined/i);
    expect(out.message).not.toBe('Your card was declined.');
    expect(f.calls.some((c) => c.startsWith('confirm:'))).toBe(false);
  });

  it('never shows a library error: a thrown Stripe.js failure is said in our words', async () => {
    const f = fakes();
    f.getStripe = async () => ({ confirmCardSetup: async () => { throw new Error('Stripe.js internal: x'); } });
    expect(await saveTabCard({ agreed: true, api: f.api, getStripe: f.getStripe, cardElement: card })).toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
  });

  it('shows our own routes\' sentences as they are (a refusal with its numbers), and falls back when there is none', async () => {
    const a = fakes({ setup: () => { throw new Error('Too many tries. Try again in about 4 minutes.'); } });
    expect(await saveTabCard({ agreed: true, api: a.api, getStripe: a.getStripe, cardElement: card }))
      .toEqual({ outcome: 'failed', message: 'Too many tries. Try again in about 4 minutes.' });
    const b = fakes({ confirm: () => { throw new Error(''); } });
    expect(await saveTabCard({ agreed: true, api: b.api, getStripe: b.getStripe, cardElement: card }))
      .toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
    const c = fakes({ confirm: () => ({ card: null }) });
    expect(await saveTabCard({ agreed: true, api: c.api, getStripe: c.getStripe, cardElement: card }))
      .toEqual({ outcome: 'failed', message: TAB_SAVE_FAILED });
  });
});

describe('tabAgreementSentence', () => {
  it('names the minimum from the one constant, says the product is theirs at once and when the card is charged', () => {
    const text = tabAgreementSentence(CARD_MINIMUM_CENTS, money);
    expect(text).toContain('$0.50');
    expect(text).toMatch(/yours at once/);
    expect(text).toMatch(/when the tab reaches \$0\.50, or with your next purchase/);
    expect(text).toMatch(/Nothing is charged until then/);
    expect(tabAgreementSentence(75, money)).toContain('$0.75');
  });
});
