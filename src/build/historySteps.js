// #5594: taps on Undo and Redo that arrive while an earlier one is still being saved. They used to be lost (the buttons were
// greyed for the length of the save, and a greyed button takes no tap), so three quick taps undid one step. Now a tap is kept,
// and when the save in hand returns every tap that arrived meanwhile is folded into one jump: the stacks move a step for each,
// and the scene is restored (and saved) once, to where the last of them leads.
//
// Both functions are plain array work so they can be tested without the scene. A step is 'undo' or 'redo'.

// Moves the stacks for every queued step (emptying `queue`) and returns the snapshot to restore, or null when no step could be
// taken. `current` is the layout as it stands. A step with nothing to take from is dropped. Each step files the state it leaves
// on the other stack, exactly as a single Undo or Redo does, so stepping back through them later visits the same layouts.
export function foldHistorySteps(queue, undoStack, redoStack, current) {
  let target = null;
  let lastKind = null;
  while (queue.length > 0) {
    const kind = queue.shift();
    const from = kind === 'undo' ? undoStack : redoStack;
    const to = kind === 'undo' ? redoStack : undoStack;
    if (from.length === 0) continue;
    to.push(target ?? current);
    target = from.pop();
    lastKind = kind;
  }
  return { target, lastKind };
}

// How many steps each button will have once the queued taps are taken: what decides whether a button is lit and whether one
// more tap may join the queue.
export function projectedHistory(queue, undoCount, redoCount) {
  let undo = undoCount;
  let redo = redoCount;
  for (const kind of queue) {
    if (kind === 'undo' && undo > 0) { undo -= 1; redo += 1; }
    if (kind === 'redo' && redo > 0) { redo -= 1; undo += 1; }
  }
  return { undo, redo };
}
