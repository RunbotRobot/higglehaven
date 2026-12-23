// #5594 (owner: "Build mode has only a single undo possible in its history"): the history is meant to hold 50 steps (UNDO_HISTORY_LIMIT in
// scene.js), so a person finding one means steps are being lost somewhere: cleared by a reconcile with the server (another tab's edit, a refused
// save) or never pushed (a drag that began while another edit held the scene). No session can reproduce it from the code alone, so every
// place that clears the stacks or skips a push now says so here, with the reason and how deep the history was. The last few events ride along in
// the Submit Feedback render-state samples, so a report from the owner's phone names the step that went missing. Plain data, no DOM.
export const UNDO_LOG_LIMIT = 20;

export function createUndoHistoryLog(limit = UNDO_LOG_LIMIT) {
  const events = [];
  return {
    // kind: 'cleared' (both stacks emptied) or 'skipped' (a gesture's step was not pushed). `depths` is { undo, redo } before it happened.
    note(kind, reason, depths, atMs = 0) {
      events.push({ atMs, kind, reason: String(reason).slice(0, 80), undo: depths?.undo ?? 0, redo: depths?.redo ?? 0 });
      if (events.length > limit) events.shift();
      return events[events.length - 1];
    },
    recent(count = 5) { return events.slice(-count); },
    get size() { return events.length; },
  };
}
