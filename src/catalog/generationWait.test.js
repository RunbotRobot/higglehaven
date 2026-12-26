import { describe, it, expect } from 'vitest';
import { stageText, formatElapsed, nextProgress } from './generationWait.js';

describe('generation wait (#5269)', () => {
  it('names each real stage and falls back to making', () => {
    expect(stageText('sending')).toBe('Uploading your video…');
    expect(stageText('waiting')).toBe('Waiting in line…');
    expect(stageText('making')).toBe('Making your model…');
    expect(stageText('saving')).toBe('Saving your model…');
    expect(stageText(undefined)).toBe('Making your model…');
  });
  it('formats elapsed time as m:ss and never negative', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(59_999)).toBe('0:59');
    expect(formatElapsed(61_000)).toBe('1:01');
    expect(formatElapsed(754_000)).toBe('12:34');
    expect(formatElapsed(-5000)).toBe('0:00');
  });
  it('never moves the bar backward and ignores a missing value', () => {
    expect(nextProgress(null, 10)).toBe(10);
    expect(nextProgress(40, 30)).toBe(40);
    expect(nextProgress(40, 55)).toBe(55);
    expect(nextProgress(40, undefined)).toBe(40);
    expect(nextProgress(null, undefined)).toBe(null);
    expect(nextProgress(40, 400)).toBe(100);
  });
});

describe('the avatar stages (#5758)', () => {
  it('has its own words for each step after the model', async () => {
    const { stageText } = await import('./generationWait.js');
    expect(stageText('checking')).toMatch(/picture/);
    expect(stageText('rigging')).toMatch(/skeleton/);
    expect(stageText('clips')).toMatch(/walk/);
    expect(stageText('storing')).toMatch(/avatar/);
  });
});
