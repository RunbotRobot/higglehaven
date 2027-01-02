// #5910: the Terms say how a seller and a builder are paid, in the same change that switches the payout rule on (the owner's to merge).
// The amount is not typed into the Terms: it is worked out from the provider's rates (worker/lib/provider-payout-charges.js) and shown in
// Payouts, so the Terms point there and cannot drift from it.
import { describe, expect, it } from 'vitest';
import termsHtml from '../public/terms.html?raw';
import { payoutFloorCents } from './lib/provider-payout-charges.js';
import { PHYSICAL_GOOD_HOLD_DAYS } from './lib/seller-payouts-tax.js';

const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&rsquo;/g, '’').replace(/\s+/g, ' ');

describe('the Terms on being paid (#5910)', () => {
  const text = plain(termsHtml);
  it('say the monthly free payout, the paid one sooner, and whose charge it is', () => {
    expect(text).toContain('What you earn from sales stays in your balance with our payment provider until it is paid to your bank.');
    expect(text).toContain('It is paid once a month, at no charge to you, once the balance has reached the amount that Payouts shows.');
    expect(text).toContain('You can be paid sooner, or more than once in a month, for the payment provider’s charge for sending that payout; the charge is shown to you in dollars before you confirm, and higglehaven adds nothing to it.');
    expect(text).toContain('Turning higgles into cash is free once a month for an amount that has reached the same figure, and otherwise carries the same charge.');
  });
  it('say when the money for a physical order can be paid out, in the days the payout guard holds it (#6006)', () => {
    expect(text).toContain(`The money for a physical order can be paid out once the buyer confirms delivery, or ${PHYSICAL_GOOD_HOLD_DAYS} days after you mark it shipped.`);
  });
  it('type no amount of their own, name no provider and use no inside word', () => {
    const floor = (payoutFloorCents() / 100).toFixed(2);
    expect(text).not.toContain(floor);
    const paragraph = text.slice(text.indexOf('What you earn from sales'), text.indexOf('Turning higgles into cash') + 140);
    expect(paragraph).not.toMatch(/\$\d|Stripe|floor|break-even|switch|manual schedule/i);
  });
});
