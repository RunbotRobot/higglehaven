import { describe, it, expect } from 'vitest';
import modal from './shippingAddressModal.js?raw';

// #4979: at 320 wide with 200% text the refusal sat at the foot of a scrolling form, below the screen, while focus
// went to the refused field: a person saw a focused field and no reason. The refusal is drawn under the field it is about.
describe('shipping address refusal placement', () => {
  it('moves the error under the refused field before showing it', () => {
    expect(modal).toContain("field.closest('label').after(errorEl)");
  });
  it('uses the one helper for the missing-line and postal-code refusals', () => {
    expect(modal).toContain('showAddressError(`Add ${LABELS[missing]}.`');
    expect(modal).toContain('showAddressError(`${postalProblem}.`, FIELDS.postalCode)');
  });
  it('no longer writes the error text anywhere else', () => {
    expect(modal.match(/errorEl\.textContent =/g)).toHaveLength(1);
  });
});
