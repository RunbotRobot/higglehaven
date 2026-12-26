import { beforeEach, describe, expect, it, vi } from 'vitest';

// #5143: the page learns the payment switch from the cart's configuration (GET /api/basket-config), so what it says a refund
// returns is the wording in force. Unknown is its own state: a page that could not learn it says neither wording.
const fetchBasketConfig = vi.fn();
vi.mock('../api.js', () => ({ fetchBasketConfig: (...args) => fetchBasketConfig(...args) }));
const { basketCheckoutEnabled, forgetBasketConfig, learnPaymentChoice, loadBasketConfig, paymentChoiceInForce, bankPriceModelInForce, learnBankPriceModel } = await import('./basketConfig.js');
const { refundNoteFor, REFUND_NOTE, REFUND_NOTE_PAYMENT_CHOICE } = await import('../../shared/payment-copy.js');

beforeEach(() => { forgetBasketConfig(); fetchBasketConfig.mockReset(); });

describe('the payment switch, as the page knows it', () => {
  it('is unknown until the server has said', () => {
    expect(paymentChoiceInForce()).toBeNull();
  });

  it('is what the cart configuration says, read once with the cart\'s own switch', async () => {
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: true });
    expect(await loadBasketConfig()).toBe(true);
    expect(basketCheckoutEnabled()).toBe(true);
    expect(paymentChoiceInForce()).toBe(true);
    expect(await learnPaymentChoice()).toBe(true);
    expect(fetchBasketConfig).toHaveBeenCalledTimes(1);
  });

  it('is off when the server says off, which is not the same as unknown', async () => {
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: false });
    await loadBasketConfig();
    expect(paymentChoiceInForce()).toBe(false);
  });

  it('stays unknown when the read fails, and is asked for again by whoever needs it', async () => {
    fetchBasketConfig.mockRejectedValueOnce(new Error('offline'));
    expect(await loadBasketConfig()).toBe(false); // the cart fails closed, as before
    expect(paymentChoiceInForce()).toBeNull();
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: true });
    expect(await learnPaymentChoice()).toBe(true);
    expect(paymentChoiceInForce()).toBe(true);
    expect(basketCheckoutEnabled()).toBe(false); // the second read is for the wording only: a cart does not appear mid-visit
  });

  it('answers unknown when the second read fails too, and asks again the next time', async () => {
    fetchBasketConfig.mockRejectedValue(new Error('offline'));
    await loadBasketConfig();
    expect(await learnPaymentChoice()).toBeNull();
    expect(await learnPaymentChoice()).toBeNull();
    expect(fetchBasketConfig).toHaveBeenCalledTimes(3);
  });

  it('waits for the first read when it is still on its way, without a second request', async () => {
    let answer;
    fetchBasketConfig.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const loading = loadBasketConfig();
    const learning = learnPaymentChoice();
    answer({ checkoutEnabled: false, paymentChoice: false });
    await loading;
    expect(await learning).toBe(false);
    expect(fetchBasketConfig).toHaveBeenCalledTimes(1);
  });

  it('treats an answer from before the switch was sent as unknown, never as off', async () => {
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true });
    await loadBasketConfig();
    expect(paymentChoiceInForce()).toBeNull();
  });

  it('asks once when two surfaces need it at the same moment', async () => {
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: false, paymentChoice: true });
    expect(await Promise.all([learnPaymentChoice(), learnPaymentChoice()])).toEqual([true, true]);
    expect(fetchBasketConfig).toHaveBeenCalledTimes(1);
  });
});

describe('the payment sheet\'s line on what a refund returns', () => {
  it('is as it always was while the switch is off', () => {
    expect(refundNoteFor(false)).toBe('Refunds return 99% of the price.');
    expect(refundNoteFor(false)).toBe(REFUND_NOTE);
  });
  it('once the switch is on, says what comes back and that the card companies\' charge does not', () => {
    expect(refundNoteFor(true)).toBe('A refund returns 99% of what this costs by bank. What the card companies charge on a card payment is not returned.');
    expect(refundNoteFor(true)).toBe(REFUND_NOTE_PAYMENT_CHOICE);
    expect(refundNoteFor(true)).not.toMatch(/\$|\bfee\b|99% of the price/); // no dollar figure for the charge, and never "fee"
  });
  it('says nothing when the page does not know which is in force', () => {
    expect(refundNoteFor(null)).toBe('');
    expect(refundNoteFor(undefined)).toBe('');
  });
});

// #5812: the price model switch rides on the same answer; Sell draws two price fields only on a true answer, and an unknown is not a yes.
describe('the price model switch, as the page knows it (#5812)', () => {
  it('is unknown until the server has said, and is what the answer says (true or false)', async () => {
    expect(bankPriceModelInForce()).toBeNull();
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: true, bankPriceModel: true });
    expect(await learnBankPriceModel()).toBe(true);
    expect(fetchBasketConfig).toHaveBeenCalledTimes(1);
    forgetBasketConfig();
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: true, bankPriceModel: false });
    expect(await learnBankPriceModel()).toBe(false);
  });

  it('stays unknown when the read fails or the answer does not carry it (the old single price field is drawn)', async () => {
    fetchBasketConfig.mockRejectedValue(new Error('offline'));
    expect(await learnBankPriceModel()).toBeNull();
    forgetBasketConfig();
    fetchBasketConfig.mockResolvedValue({ checkoutEnabled: true, paymentChoice: true });
    expect(await learnBankPriceModel()).toBeNull();
  });
});
