import { describe, it, expect } from 'vitest';
import { productDescriptionFromNames } from './productDescriptionFromNames.js';

describe('productDescriptionFromNames (#5494)', () => {
  it('joins up to three distinct names in plain words', () => {
    expect(productDescriptionFromNames(['Brick'])).toBe('Brick');
    expect(productDescriptionFromNames(['Brick', 'Mug'])).toBe('Brick and Mug');
    expect(productDescriptionFromNames(['Brick', 'Mug', 'Lamp', 'Chair'])).toBe('Brick, Mug and Lamp');
  });
  it('skips blanks and repeats and tidies spaces', () => {
    expect(productDescriptionFromNames(['  Brick ', 'brick', '', null, 'Clay   Mug'])).toBe('Brick and Clay Mug');
  });
  it('is empty with nothing usable and never longer than the field', () => {
    expect(productDescriptionFromNames([])).toBe('');
    expect(productDescriptionFromNames(undefined)).toBe('');
    expect(productDescriptionFromNames(['x'.repeat(500)]).length).toBe(300);
  });
});
