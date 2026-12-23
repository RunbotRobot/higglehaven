// #5594: the log of where Build's Undo history was cleared or a step was not pushed.
import { describe, expect, it } from 'vitest';
import { createUndoHistoryLog, UNDO_LOG_LIMIT } from './undoHistoryLog.js';

describe('undo history log (#5594)', () => {
  it('records the kind, reason and depths of each event, newest last', () => {
    const log = createUndoHistoryLog();
    log.note('cleared', 'applyStaleInstances', { undo: 7, redo: 2 }, 1000);
    log.note('skipped', 'drag began while an edit held the scene', { undo: 7, redo: 0 }, 2000);
    expect(log.recent()).toEqual([
      { atMs: 1000, kind: 'cleared', reason: 'applyStaleInstances', undo: 7, redo: 2 },
      { atMs: 2000, kind: 'skipped', reason: 'drag began while an edit held the scene', undo: 7, redo: 0 },
    ]);
  });

  it('keeps only the most recent events and a bounded reason', () => {
    const log = createUndoHistoryLog(3);
    for (let i = 0; i < 5; i += 1) log.note('cleared', `r${i}`, { undo: i, redo: 0 }, i);
    expect(log.size).toBe(3);
    expect(log.recent(10).map((e) => e.reason)).toEqual(['r2', 'r3', 'r4']);
    expect(log.note('cleared', 'x'.repeat(500), {}).reason).toHaveLength(80);
    expect(UNDO_LOG_LIMIT).toBe(20);
  });
});
