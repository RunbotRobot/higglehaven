import { describe, expect, it } from 'vitest';
import { redeemChargeView } from './redeemChargeLine.js';

describe('redeemChargeView (#5910)', () => {
  it('says nothing when there is no charge, a pending redemption, or nothing sensible to show', () => {
    expect(redeemChargeView({ availableCents: 5000, redemptionChargeCents: 0 })).toBeNull();
    expect(redeemChargeView({ availableCents: 5000 })).toBeNull();
    expect(redeemChargeView({ availableCents: 5000, redemptionChargeCents: 238, pendingRedemption: { amountCents: 5000 } })).toBeNull();
    expect(redeemChargeView({ availableCents: 200, redemptionChargeCents: 238 })).toBeNull();
    expect(redeemChargeView(null)).toBeNull();
  });
  it('names the charge as the provider\'s, in dollars, with what is sent (the $50.00 worked example)', () => {
    const view = redeemChargeView({ availableCents: 5000, redemptionChargeCents: 238 });
    expect(view.chargeCents).toBe(238);
    expect(view.text).toBe('The payment provider charges $2.38 to send this payout, so $47.62 is sent to your bank.');
    expect(view.confirmMessage).toContain('$2.38');
    expect(view.confirmMessage).toContain('$47.62');
    expect(view.confirmLabel).toBe('Redeem $47.62');
  });
});
