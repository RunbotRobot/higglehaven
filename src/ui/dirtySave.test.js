import { describe, expect, it } from 'vitest';
import { priceEntryChange, sameValue, bindDirtySave, fieldsSnapshot } from './dirtySave.js';

function fakeEl() {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  return {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    fire(type, event = {}) { for (const fn of listeners[type] ?? []) fn(event); },
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: (k) => { delete attrs[k]; },
    getAttribute: (k) => attrs[k] ?? null,
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
  };
}

describe('priceEntryChange (#5803)', () => {
  it('reads the same money as the same price', () => {
    for (const text of ['0.5', '0.50', '$0.50', ' $0.500 ']) expect(priceEntryChange(text, 50).dirty).toBe(false);
    expect(priceEntryChange('0.51', 50).dirty).toBe(true);
    expect(priceEntryChange('1,200.00', 120000).dirty).toBe(false);
  });
  it('keeps an unreadable, fractional or too large entry disabled and says why', () => {
    for (const text of ['abc', '-1', '1.005', '9999999999']) {
      const out = priceEntryChange(text, 50);
      expect(out.dirty).toBe(false);
      expect(out.problem).not.toBe('');
    }
  });
  it('a blank box means no price: a change only where there is a price to take off', () => {
    expect(priceEntryChange('', 50)).toEqual({ dirty: true, problem: '' });
    expect(priceEntryChange('  ', null)).toEqual({ dirty: false, problem: '' });
  });
  it('a free price is a real price', () => {
    expect(priceEntryChange('0', 50).dirty).toBe(true);
    expect(priceEntryChange('0', 0).dirty).toBe(false);
  });
});

describe('sameValue', () => {
  it('compares saved shapes by content', () => {
    expect(sameValue({ a: 1, rows: [['x', 'y']] }, { a: 1, rows: [['x', 'y']] })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValue(undefined, null)).toBe(true);
  });
});

describe('bindDirtySave', () => {
  it('is aria-disabled while unchanged, swallows a press, and wakes on a change', () => {
    let dirty = false;
    const button = fakeEl();
    const field = fakeEl();
    let pressed = 0;
    const { refresh } = bindDirtySave(button, { isDirty: () => dirty, watch: [field] });
    button.addEventListener('click', () => { pressed += 1; });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.fire('click', { stopImmediatePropagation() {}, preventDefault() {} });
    dirty = true;
    field.fire('input');
    expect(button.getAttribute('aria-disabled')).toBe(null);
    expect(button.classList.contains('is-unchanged')).toBe(false);
    dirty = false;
    refresh();
    expect(button.classList.contains('is-unchanged')).toBe(true);
  });
  it('stops the button\'s own press while unchanged', () => {
    const button = fakeEl();
    bindDirtySave(button, { isDirty: () => false });
    let stopped = false;
    button.fire('click', { stopImmediatePropagation() { stopped = true; }, preventDefault() {} });
    expect(stopped).toBe(true);
  });
});

describe('fieldsSnapshot', () => {
  it('changes when a value or a tick changes, and not otherwise', () => {
    const a = { type: 'text', value: '12.50' };
    const b = { type: 'checkbox', checked: true, value: 'on' };
    const first = fieldsSnapshot([a, b]);
    expect(fieldsSnapshot([a, b])).toBe(first);
    a.value = '12.60';
    expect(fieldsSnapshot([a, b])).not.toBe(first);
    a.value = '12.50';
    b.checked = false;
    expect(fieldsSnapshot([a, b])).not.toBe(first);
  });
});
