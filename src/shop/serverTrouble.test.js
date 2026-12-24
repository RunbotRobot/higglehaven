import { describe, expect, it, vi } from 'vitest';
vi.mock('../ui/headSaying.js', () => ({ sayAtHead: vi.fn(), clearSaying: vi.fn() }));
const { createServerTroubleTracker, SERVER_TROUBLE_AFTER_MS, SERVER_TROUBLE_MESSAGE } = await import('./serverTrouble.js');

function setup() {
  let t = 0;
  const say = vi.fn();
  const clear = vi.fn();
  const note = createServerTroubleTracker({ say, clear, now: () => t });
  return { note, say, clear, at: (ms) => { t = ms; } };
}

describe('serverTrouble', () => {
  it('stays quiet for a single failure and speaks only after a few seconds of failing', () => {
    const { note, say, at } = setup();
    note(500);
    at(SERVER_TROUBLE_AFTER_MS - 1); note(500);
    expect(say).not.toHaveBeenCalled();
    at(SERVER_TROUBLE_AFTER_MS); note(503);
    expect(say).toHaveBeenCalledTimes(1);
    at(SERVER_TROUBLE_AFTER_MS * 3); note(500);
    expect(say).toHaveBeenCalledTimes(1);
  });

  it('a success in between restarts the count, and ends the line when it was up', () => {
    const { note, say, clear, at } = setup();
    note(500); at(3000); note(200); at(7000); note(500);
    expect(say).not.toHaveBeenCalled();
    at(13000); note(500);
    expect(say).toHaveBeenCalledTimes(1);
    at(14000); note(404);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('says it in plain words', () => {
    expect(SERVER_TROUBLE_MESSAGE).not.toMatch(/500|d1|error|exception|#\d/i);
  });
});
