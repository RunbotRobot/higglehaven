import { describe, expect, it } from 'vitest';
import { withTaxZip } from './taxZip.js';

const needed = () => Object.assign(new Error('x'), { code: 'tax_zip_needed' });
const invalid = () => Object.assign(new Error('x'), { code: 'tax_zip_invalid' });

describe('asking for the one ZIP (#5116)', () => {
  it('makes the request once and never asks when the server does not ask', async () => {
    const seen = [];
    const result = await withTaxZip(async (zip) => { seen.push(zip); return 'ok'; }, async () => { throw new Error('should not ask'); });
    expect(result).toBe('ok');
    expect(seen).toEqual([undefined]);
  });

  it('asks once when the server asks, and makes the same request again with the ZIP, normalised', async () => {
    const seen = [];
    const asked = [];
    const result = await withTaxZip(async (zip) => { seen.push(zip); if (!zip) throw needed(); return 'ok'; }, async (code, previous) => { asked.push([code, previous]); return ' 981011234 '; });
    expect(result).toBe('ok');
    expect(seen).toEqual([undefined, '98101-1234']);
    expect(asked).toEqual([['tax_zip_needed', undefined]]);
  });

  it('asks again, with what was typed, when the server says it is not a ZIP', async () => {
    const asked = [];
    const answers = ['abc', '98101'];
    const result = await withTaxZip(async (zip) => { if (zip !== '98101') throw zip ? invalid() : needed(); return 'ok'; }, async (code, previous) => { asked.push([code, previous]); return answers.shift(); });
    expect(result).toBe('ok');
    expect(asked).toEqual([['tax_zip_needed', undefined], ['tax_zip_invalid', 'abc']]);
  });

  it('cancelling stops the purchase: null, and no further request', async () => {
    let calls = 0;
    expect(await withTaxZip(async () => { calls += 1; throw needed(); }, async () => null)).toBeNull();
    expect(calls).toBe(1);
  });

  it('any other refusal is thrown as it is, never asked about', async () => {
    const boom = Object.assign(new Error('The price changed'), { code: 'price_changed' });
    await expect(withTaxZip(async () => { throw boom; }, async () => { throw new Error('should not ask'); })).rejects.toBe(boom);
  });
});
