// #5398 (leaf of #5397): the steps of a model attempt that only the browser knows. Named steps from a fixed list, noted once per
// attempt, ties to the admin attempts list by the `sent` step's job id, no free text, kept 90 days, a person cannot add to another's.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin } from './test-helpers.js';
import { VIDEO_ATTEMPT_STEPS, VIDEO_ATTEMPT_EVENT_KEEP_DAYS } from './lib/video-attempt-events.js';

let adminSession;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  adminSession = (await signupAdmin('attempt-events-admin')).session;
});

const note = (who, body) => api('/video-attempt-events', who.session({ method: 'POST', body: JSON.stringify(body) }));
const newKey = () => `k-${crypto.randomUUID()}`;

describe('POST /api/video-attempt-events (#5398)', () => {
  it('needs a signed-in person and only answers POST', async () => {
    expect((await api('/video-attempt-events', { method: 'POST', body: JSON.stringify({ attemptKey: newKey(), step: 'video_chosen' }) })).response.status).toBe(401);
    const who = await signupBuilder('ev-method');
    expect((await api('/video-attempt-events', who.session())).response.status).toBe(404);
  });

  it('notes a named step once per attempt, and refuses a step that is not on the list or a key that is not a key', async () => {
    const who = await signupBuilder('ev-steps');
    const key = newKey();
    expect((await note(who, { attemptKey: key, step: 'video_chosen' })).response.status).toBe(202);
    expect((await note(who, { attemptKey: key, step: 'video_chosen' })).response.status).toBe(202); // the second is ignored
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM video_attempt_events WHERE attempt_key = ?').bind(key).first();
    expect(count.n).toBe(1);
    expect((await note(who, { attemptKey: key, step: 'typed my email' })).response.status).toBe(400);
    expect((await note(who, { attemptKey: 'x', step: 'video_chosen' })).response.status).toBe(400);
    expect((await note(who, { attemptKey: 'has spaces and CAPS!', step: 'video_chosen' })).response.status).toBe(400);
    expect(VIDEO_ATTEMPT_STEPS).toContain('left_before_sending');
  });

  it('does not let a person add steps to an attempt another person started', async () => {
    const first = await signupBuilder('ev-first');
    const second = await signupBuilder('ev-second');
    const key = newKey();
    await note(first, { attemptKey: key, step: 'video_chosen' });
    await note(second, { attemptKey: key, step: 'views_shown' });
    const rows = await env.DB.prepare('SELECT step FROM video_attempt_events WHERE attempt_key = ?').bind(key).all();
    expect(rows.results.map((r) => r.step)).toEqual(['video_chosen']);
  });

  it('is limited per person, and keeps nothing past ninety days', async () => {
    const who = await signupBuilder('ev-purge');
    const old = new Date(Date.now() - (VIDEO_ATTEMPT_EVENT_KEEP_DAYS + 1) * 86400000).toISOString();
    const user = await env.DB.prepare('SELECT user_id FROM users WHERE email = ?').bind(who.email).first();
    await env.DB.prepare("INSERT INTO video_attempt_events (user_id, attempt_key, step, created_at) VALUES (?, 'old-attempt-key', 'video_chosen', ?)").bind(user.user_id, old).run();
    await note(who, { attemptKey: newKey(), step: 'video_chosen' });
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM video_attempt_events WHERE attempt_key = 'old-attempt-key'").first();
    expect(left.n).toBe(0);
    let status = 202;
    for (let i = 0; i < 125 && status === 202; i += 1) status = (await note(who, { attemptKey: newKey(), step: 'video_chosen' })).response.status;
    expect(status).toBe(429);
  });

  it('the admin attempts list carries the steps of an attempt whose `sent` step named the job', async () => {
    const who = await signupBuilder('ev-list');
    const key = newKey();
    const jobId = `job-5398-${crypto.randomUUID().slice(0, 8)}`;
    await env.DB.prepare("INSERT INTO video_generation_jobs (job_id, builder_id, status) VALUES (?, ?, 'processing')").bind(jobId, who.builderId).run();
    await note(who, { attemptKey: key, step: 'video_chosen' });
    await note(who, { attemptKey: key, step: 'views_shown' });
    await note(who, { attemptKey: key, step: 'view_changed' });
    await note(who, { attemptKey: key, step: 'sent', jobId });
    const list = await api('/admin-video-jobs/attempts', adminSession());
    const mine = list.body.attempts.find((a) => a.jobId === jobId);
    expect(mine.steps.map((s) => s.step)).toEqual(['video_chosen', 'views_shown', 'view_changed', 'sent']);
    expect(JSON.stringify(list.body)).not.toContain('ev-list-');
  });
});
