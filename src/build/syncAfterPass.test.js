import { describe, expect, it } from 'vitest';
import { createSyncAfterPass } from './syncAfterPass.js';

describe('the batching sync runs on the frame after the version pass (#6102)', () => {
  it('does not run inside the pass: it runs once, on the next frame, with the list the pass handed over', () => {
    const calls = [];
    const after = createSyncAfterPass((objects) => calls.push(objects));
    const list = ['a', 'b'];
    expect(after.frame()).toBe(false); // nothing is due before a pass
    after.passed(list);
    expect(calls).toEqual([]);
    expect(after.due).toBe(true);
    expect(after.frame()).toBe(true);
    expect(calls).toEqual([list]);
    expect(calls[0]).toBe(list);
    expect(after.frame()).toBe(false); // once a pass
    expect(calls).toHaveLength(1);
  });

  it('follows a forced pass at once, and that replaces a sync still due', () => {
    const calls = [];
    const after = createSyncAfterPass((objects) => calls.push(objects.slice()));
    const list = ['a'];
    after.passed(list); // an ordinary pass: due
    list.push('b'); // the forced pass that follows refills the same list
    after.passed(list, true);
    expect(calls).toEqual([['a', 'b']]);
    expect(after.due).toBe(false);
    expect(after.frame()).toBe(false); // the earlier one is not run a second time
    expect(calls).toHaveLength(1);
  });

  it('a pass on every frame (a slow device) still gets one sync a pass, one frame behind', () => {
    const calls = [];
    const after = createSyncAfterPass((objects) => calls.push(objects[0]));
    const list = [0];
    for (let frame = 1; frame <= 3; frame++) {
      after.frame(); // the sync of the pass before, read before this frame's pass refills the list
      list[0] = frame;
      after.passed(list);
    }
    expect(calls).toEqual([1, 2]);
    after.frame();
    expect(calls).toEqual([1, 2, 3]);
  });
});
