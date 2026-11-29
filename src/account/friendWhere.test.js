import { describe, it, expect } from 'vitest';
import { farDistanceWords, friendWhereWords } from './friendWhere.js';

describe('farDistanceWords (#4794)', () => {
  it('says Here under a metre, whole metres, then kilometres', () => {
    expect(farDistanceWords(0)).toBe('Here');
    expect(farDistanceWords(0.4)).toBe('Here');
    expect(farDistanceWords(1)).toBe('1 m');
    expect(farDistanceWords(340.4)).toBe('340 m');
    expect(farDistanceWords(999.4)).toBe('999 m');
    expect(farDistanceWords(1000)).toBe('1.0 km');
    expect(farDistanceWords(1234)).toBe('1.2 km');
  });
  it('is blank for no number', () => {
    expect(farDistanceWords(NaN)).toBe('');
    expect(farDistanceWords(undefined)).toBe('');
  });
});

describe('friendWhereWords (#4794)', () => {
  const me = { x: 0, y: 0 };
  const north = { x: 0, y: 1 }; // yaw 0 faces +Y
  it('reads distance and which way from where the person faces', () => {
    expect(friendWhereWords(me, north, { x: 0, y: 340 })).toBe('340 m, ahead');
    expect(friendWhereWords(me, north, { x: -200, y: 0 })).toBe('200 m, to the left');
    expect(friendWhereWords(me, north, { x: 200, y: 0 })).toBe('200 m, to the right');
    expect(friendWhereWords(me, north, { x: 0, y: -50 })).toBe('50 m, behind');
    expect(friendWhereWords(me, north, { x: 3000, y: 4000 })).toBe('5.0 km, ahead and to the right');
  });
  it('is only the distance when the facing is not known, and Here on the spot', () => {
    expect(friendWhereWords(me, null, { x: 0, y: 340 })).toBe('340 m');
    expect(friendWhereWords(me, north, { x: 0.2, y: 0.2 })).toBe('Here');
  });
  it('is blank when a point is missing or not a number', () => {
    expect(friendWhereWords(null, north, { x: 1, y: 1 })).toBe('');
    expect(friendWhereWords(me, north, null)).toBe('');
    expect(friendWhereWords(me, north, { x: NaN, y: 1 })).toBe('');
  });
});
