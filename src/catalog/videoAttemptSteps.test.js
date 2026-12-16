import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const posted = [];
vi.mock('../api.js', () => ({ postVideoAttemptStep: (key, step, jobId) => posted.push({ key, step, jobId }) }));
const { beginVideoAttempt, endVideoAttempt, noteVideoStep } = await import('./videoAttemptSteps.js');

describe('the steps of a model attempt (#5398)', () => {
  beforeEach(() => { posted.length = 0; });
  afterEach(() => endVideoAttempt());

  it('notes nothing before a video is picked', () => {
    noteVideoStep('views_shown');
    expect(posted).toEqual([]);
  });

  it('starts an attempt with a key the server accepts, and sends each step once', () => {
    beginVideoAttempt();
    noteVideoStep('views_shown');
    noteVideoStep('view_changed');
    noteVideoStep('view_changed');
    noteVideoStep('sent', 'job-1');
    expect(posted.map((p) => p.step)).toEqual(['video_chosen', 'views_shown', 'view_changed', 'sent']);
    expect(posted[0].key).toMatch(/^[a-z0-9-]{8,64}$/);
    expect(new Set(posted.map((p) => p.key)).size).toBe(1);
    expect(posted.find((p) => p.step === 'sent').jobId).toBe('job-1');
  });

  it('notes leaving before sending when the attempt ends with nothing sent, and not after it was sent', () => {
    beginVideoAttempt();
    noteVideoStep('views_shown');
    endVideoAttempt();
    expect(posted.map((p) => p.step)).toEqual(['video_chosen', 'views_shown', 'left_before_sending']);
    posted.length = 0;
    beginVideoAttempt();
    noteVideoStep('sent', 'job-2');
    endVideoAttempt();
    expect(posted.map((p) => p.step)).toEqual(['video_chosen', 'sent']);
  });

  it('a second video is a new attempt with its own key', () => {
    beginVideoAttempt();
    const first = posted[0].key;
    beginVideoAttempt();
    expect(posted.at(-1).key).not.toBe(first);
  });
});
