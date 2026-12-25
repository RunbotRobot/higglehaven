import { describe, expect, it } from 'vitest';
import { readProductText } from './productTextFields.js';

describe('what is saved from the description and detail rows (#5258)', () => {
  it('trims, drops empty rows and keeps line breaks', () => {
    const { metadata, problem } = readProductText('  Solid oak.\r\nHand finished. ', [{ label: ' Material ', value: ' oak ' }, { label: '', value: '  ' }]);
    expect(problem).toBeNull();
    expect(metadata).toEqual({ description: 'Solid oak.\nHand finished.', specs: [{ label: 'Material', value: 'oak' }] });
  });

  it('saves nothing for an empty description and no rows', () => {
    expect(readProductText('   ', [])).toEqual({ metadata: {}, problem: null });
  });

  it('refuses a half-filled row, naming it', () => {
    expect(readProductText('', [{ label: 'Voltage', value: '' }]).problem).toBe('Detail row 1 needs a value.');
    expect(readProductText('', [{ label: '', value: '120 V' }]).problem).toBe('Detail row 1 needs a label.');
  });

  it('refuses a description over the limit with the shared sentence', () => {
    expect(readProductText('x'.repeat(2001), []).problem).toBe('The description can be at most 2,000 characters. This one is 2,001.');
  });
});
