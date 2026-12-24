import { describe, expect, it } from 'vitest';
import { foldHistorySteps, projectedHistory } from './historySteps.js';

describe('taps on Undo and Redo that arrive during a save (#5594)', () => {
  it('one tap is the single step it always was', () => {
    const undo = ['a', 'b'];
    const redo = [];
    const { target, lastKind } = foldHistorySteps(['undo'], undo, redo, 'c');
    expect(target).toBe('b');
    expect(lastKind).toBe('undo');
    expect(undo).toEqual(['a']);
    expect(redo).toEqual(['c']);
  });

  it('three taps fold into one jump that leaves the stacks as three single steps would', () => {
    const undo = ['a', 'b', 'c'];
    const redo = [];
    const queue = ['undo', 'undo', 'undo'];
    const { target } = foldHistorySteps(queue, undo, redo, 'd');
    expect(target).toBe('a');
    expect(undo).toEqual([]);
    expect(redo).toEqual(['d', 'c', 'b']); // Redo now walks b, c, d in turn
    expect(queue).toEqual([]);
    // ...and three Redos fold back to where it started.
    const back = foldHistorySteps(['redo', 'redo', 'redo'], undo, redo, 'a');
    expect(back.target).toBe('d');
    expect(undo).toEqual(['a', 'b', 'c']);
    expect(redo).toEqual([]);
  });

  it('a mix of both lands where the taps lead, and a tap with nothing to take is dropped', () => {
    const undo = ['a', 'b'];
    const redo = [];
    const { target, lastKind } = foldHistorySteps(['undo', 'undo', 'undo', 'redo'], undo, redo, 'c');
    expect(target).toBe('b'); // back to a (the third Undo had nothing left), then forward one
    expect(lastKind).toBe('redo');
    expect(undo).toEqual(['a']);
    expect(redo).toEqual(['c']);
    expect(foldHistorySteps(['redo'], [], [], 'x')).toEqual({ target: null, lastKind: null });
  });

  it('says how many steps each button will have once the queued taps are taken', () => {
    expect(projectedHistory([], 3, 0)).toEqual({ undo: 3, redo: 0 });
    expect(projectedHistory(['undo', 'undo'], 3, 0)).toEqual({ undo: 1, redo: 2 });
    expect(projectedHistory(['undo', 'undo', 'undo', 'undo'], 3, 0)).toEqual({ undo: 0, redo: 3 });
    expect(projectedHistory(['undo', 'redo'], 1, 0)).toEqual({ undo: 1, redo: 0 });
  });
});
