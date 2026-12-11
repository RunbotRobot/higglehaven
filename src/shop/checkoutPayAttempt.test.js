// #3116: a finalize failure after the card was charged must be retryable
// without confirming the card a second time.
import { describe, expect, it, vi } from 'vitest';
import {
  createCheckoutPayState, runPayAttempt, describePayFailure, PAY_STAGES, CHARGED_RETRY_MESSAGE, CONNECTION_LOST_MESSAGE, REFUSED_FALLBACK_MESSAGE,
  canLeaveAfterCharge, FINALIZE_FAILURES_BEFORE_CLOSE, CHARGED_CLOSED_MESSAGE,
  isAlreadySucceededConfirmError, CARD_DETAILS_FALLBACK_MESSAGE,
} from './checkoutPayAttempt.js';

describe('runPayAttempt (#3116)', () => {
  it('confirms then finalizes on the happy path', async () => {
    const state = createCheckoutPayState();
    const confirm = vi.fn(async () => ({}));
    const finalize = vi.fn(async () => ({ purchase: { purchaseId: 'p1' } }));
    const result = await runPayAttempt(state, { confirm, finalize });
    expect(result).toEqual({ purchase: { purchaseId: 'p1' } });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(state.paymentConfirmed).toBe(true);
  });

  it('retries only finalize after a finalize failure, never confirming the card twice', async () => {
    const state = createCheckoutPayState();
    const confirm = vi.fn(async () => ({}));
    const finalize = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ purchase: { purchaseId: 'p1' } });

    await expect(runPayAttempt(state, { confirm, finalize })).rejects.toThrow('network down');
    expect(state.paymentConfirmed).toBe(true);
    // The buyer is told they were charged and may retry -- no raw error text.
    expect(describePayFailure(state, new Error('network down'))).toBe(CHARGED_RETRY_MESSAGE);

    const result = await runPayAttempt(state, { confirm, finalize });
    expect(result).toEqual({ purchase: { purchaseId: 'p1' } });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledTimes(2);
  });

  it('keeps the card-declined message and stays retryable via confirm when the charge itself failed', async () => {
    const state = createCheckoutPayState();
    const confirm = vi.fn()
      .mockResolvedValueOnce({ error: { message: 'Your card was declined.' } })
      .mockResolvedValueOnce({});
    const finalize = vi.fn(async () => ({ purchase: { purchaseId: 'p2' } }));

    const failure = await runPayAttempt(state, { confirm, finalize }).catch((e) => e);
    expect(failure.message).toBe('Your card was declined.');
    expect(state.paymentConfirmed).toBe(false);
    // #4460: the provider's words are never shown; Stripe's refusal means nothing was charged.
    expect(describePayFailure(state, failure)).toBe(REFUSED_FALLBACK_MESSAGE);
    expect(finalize).not.toHaveBeenCalled();

    await runPayAttempt(state, { confirm, finalize });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('treats Stripe\'s already-succeeded confirm error as success and goes straight to finalize', async () => {
    const state = createCheckoutPayState();
    const confirm = vi.fn(async () => ({
      error: { code: 'payment_intent_unexpected_state', message: 'raw provider words', payment_intent: { status: 'succeeded' } },
    }));
    const finalize = vi.fn(async () => ({ purchase: { purchaseId: 'p3' } }));
    const result = await runPayAttempt(state, { confirm, finalize });
    expect(result).toEqual({ purchase: { purchaseId: 'p3' } });
    expect(finalize).toHaveBeenCalledTimes(1);
  });

  it('only the succeeded-state confirm error counts as already-succeeded', () => {
    expect(isAlreadySucceededConfirmError({ code: 'payment_intent_unexpected_state', payment_intent: { status: 'canceled' } })).toBe(false);
    expect(isAlreadySucceededConfirmError({ code: 'card_declined', payment_intent: { status: 'succeeded' } })).toBe(false);
    expect(isAlreadySucceededConfirmError(undefined)).toBe(false);
  });

  it('reports the real step it is on, so the bar follows the work (#3947)', async () => {
    const stages = [];
    const state = createCheckoutPayState();
    await runPayAttempt(state, {
      confirm: async () => ({ paymentIntent: { status: 'succeeded' } }),
      finalize: async () => ({ purchase: { purchaseId: 'p4' } }),
      onStage: (stage) => stages.push(stage),
    });
    expect(stages).toEqual(['checking', 'recording']);
  });

  it('a retry after the charge starts at recording and never says it is checking the card again (#3947)', async () => {
    const stages = [];
    const state = createCheckoutPayState();
    const confirm = vi.fn(async () => ({}));
    const finalize = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ purchase: { purchaseId: 'p5' } });
    await runPayAttempt(state, { confirm, finalize, onStage: (s) => stages.push(s) }).catch(() => {});
    await runPayAttempt(state, { confirm, finalize, onStage: (s) => stages.push(s) });
    expect(stages).toEqual(['checking', 'recording', 'recording']);
  });

  it('a declined card never reaches recording (#3947)', async () => {
    const stages = [];
    await runPayAttempt(createCheckoutPayState(), {
      confirm: async () => ({ error: { message: 'Your card was declined.' } }),
      finalize: async () => ({}),
      onStage: (s) => stages.push(s),
    }).catch(() => {});
    expect(stages).toEqual(['checking']);
  });

  it('the bar only ever grows from one real step to the next', () => {
    expect(PAY_STAGES.checking.share).toBeGreaterThan(0);
    expect(PAY_STAGES.recording.share).toBeGreaterThan(PAY_STAGES.checking.share);
    expect(PAY_STAGES.recording.share).toBeLessThan(1);
  });
});

// #3948: every way paying can fail before the card is charged says what happened, whether
// anything was charged, and what to do next, in the app's own words.
describe('describePayFailure copy (#3948)', () => {
  async function failureFor(error) {
    const state = createCheckoutPayState();
    const failure = await runPayAttempt(state, { confirm: async () => ({ error }), finalize: async () => ({}) }).catch((e) => e);
    return { state, failure };
  }

  it.each([
    ['card_declined', /declined.*not charged.*another card/i],
    ['insufficient_funds', /enough.*not charged.*another card/i],
    ['expired_card', /expired.*not charged.*another card/i],
    ['incorrect_cvc', /security code.*not charged/i],
    ['incorrect_number', /card number.*not charged/i],
    ['processing_error', /not charged.*again/i],
    ['payment_intent_authentication_failure', /extra verification.*not charged.*another card/i],
    ['authentication_required', /extra verification.*not charged/i],
    ['card_not_supported', /can't be used.*not charged/i],
  ])('says what to do for %s, and that nothing was charged', async (code, pattern) => {
    const { state, failure } = await failureFor({ code, message: 'raw provider words' });
    const text = describePayFailure(state, failure);
    expect(text).toMatch(pattern);
    expect(text).not.toMatch(/raw provider words/);
  });

  it('does not claim nothing was charged when the connection dropped mid-confirmation', async () => {
    const { state, failure } = await failureFor({ type: 'api_connection_error', message: 'Network error' });
    expect(describePayFailure(state, failure)).toBe(CONNECTION_LOST_MESSAGE);
    expect(CONNECTION_LOST_MESSAGE).toMatch(/My purchases/);
    // Whether the card was charged is unknown, so the only charge claim is conditional.
    expect(CONNECTION_LOST_MESSAGE).toMatch(/if the order isn't there/);
  });

  it('never shows the provider text for a refusal it has no copy for, and says nothing was charged (#4460)', async () => {
    const { state, failure } = await failureFor({ code: 'some_new_code', message: 'Something specific.' });
    const text = describePayFailure(state, failure);
    expect(text).toBe(REFUSED_FALLBACK_MESSAGE);
    expect(text).toMatch(/not charged/i);
    expect(text).not.toMatch(/Something specific/);
  });

  it('a thrown error with no answer from Stripe is not claimed to be a refusal (#4460)', () => {
    const state = createCheckoutPayState();
    expect(describePayFailure(state, new Error('boom'))).toBe(CONNECTION_LOST_MESSAGE);
  });
});

describe('after the card is charged (#4457)', () => {
  async function chargedState(finalize) {
    const state = createCheckoutPayState();
    await runPayAttempt(state, { confirm: async () => ({}), finalize }).catch(() => {});
    return state;
  }

  it('every message after the charge says the order will appear in My purchases', () => {
    expect(CHARGED_RETRY_MESSAGE).toMatch(/My purchases/);
    expect(CHARGED_CLOSED_MESSAGE).toMatch(/My purchases/);
  });

  it('a rate limit says how much and until when, and still says the card is not charged again', async () => {
    const limited = Object.assign(new Error("You've reached the limit for this (10 every 15 minutes). Try again in about 7 minutes."), {
      rateLimit: { limit: 10, windowSeconds: 900, retryAfterSeconds: 420 },
    });
    const state = await chargedState(async () => { throw limited; });
    const text = describePayFailure(state, limited);
    expect(text).toMatch(/payment went through/);
    expect(text).toMatch(/10 every 15 minutes/);
    expect(text).toMatch(/about 7 minutes/);
    expect(text).toMatch(/My purchases/);
    expect(text).toMatch(/won't be charged again/);
  });

  it('Cancel stays locked until a few tries have failed, and never before the charge', async () => {
    const state = createCheckoutPayState();
    expect(canLeaveAfterCharge(state)).toBe(false);
    for (let i = 0; i < FINALIZE_FAILURES_BEFORE_CLOSE; i++) {
      expect(canLeaveAfterCharge(state)).toBe(false);
      await runPayAttempt(state, { confirm: async () => ({}), finalize: async () => { throw new Error('503'); } }).catch(() => {});
    }
    expect(state.finalizeFailures).toBe(FINALIZE_FAILURES_BEFORE_CLOSE);
    expect(canLeaveAfterCharge(state)).toBe(true);
    // A card that was only declined is never "charged", whatever the count.
    const declined = createCheckoutPayState();
    declined.finalizeFailures = 9;
    expect(canLeaveAfterCharge(declined)).toBe(false);
  });
});

// #5247: an empty or half-filled card field is a field to fill, never "your payment didn't go through".
describe('an incomplete card field says which part (#5247)', () => {
  async function describeFor(error) {
    const state = createCheckoutPayState();
    const failure = await runPayAttempt(state, { confirm: async () => ({ error }), finalize: async () => ({}) }).catch((e) => e);
    return describePayFailure(state, failure);
  }

  it.each([
    ['incomplete_number', 'Enter your card number.'],
    ['incomplete_expiry', 'Enter the expiry date.'],
    ['incomplete_cvc', 'Enter the security code.'],
    ['incomplete_zip', 'Enter your ZIP code.'],
  ])('%s names the missing part', async (code, sentence) => {
    expect(await describeFor({ type: 'validation_error', code, message: 'raw provider words' })).toBe(sentence);
  });

  it('a validation error with a code we have no sentence for still asks for the details, never a refusal', async () => {
    const said = await describeFor({ type: 'validation_error', code: 'some_new_code', message: 'raw provider words' });
    expect(said).toBe(CARD_DETAILS_FALLBACK_MESSAGE);
    expect(said).not.toMatch(/didn't go through|not charged/i);
  });

  it('a real refusal (a decline) is unchanged', async () => {
    expect(await describeFor({ type: 'card_error', code: 'card_declined' })).toMatch(/declined.*not charged/i);
    expect(await describeFor({ type: 'card_error', code: 'some_unknown' })).toBe(REFUSED_FALLBACK_MESSAGE);
  });
});
