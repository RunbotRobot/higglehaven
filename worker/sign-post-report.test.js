// #4722: POST /api/instances/:id/posts/:postId/reports, the report a sign-post was missing next to products,
// nearby chat, voice and direct messages.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  api, signupBuilder, signupAdmin, createGreenbeltLandletAs,
} from './test-helpers.js';

let owner;
let author;
let reader;
let postId;
const INSTANCE = 'sign-report-instance';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('sign-report-admin');
  owner = await signupBuilder('sign-report-owner');
  author = await signupBuilder('sign-report-author');
  reader = await signupBuilder('sign-report-reader');
  await createGreenbeltLandletAs(admin.session, 'sign-report-landlet');
  const claimed = await api('/landlets/sign-report-landlet/claim', owner.session({ method: 'POST' }));
  expect(claimed.response.status).toBe(200);
  const created = await api('/instances', owner.session({
    method: 'POST',
    body: JSON.stringify({
      instanceId: INSTANCE, landletId: 'sign-report-landlet', templateId: 'placeholder-tree', x: 1, y: 1, isCommunitySign: true,
    }),
  }));
  expect(created.response.status).toBe(201);
  const posted = await api(`/instances/${INSTANCE}/posts`, author.session({ method: 'POST', body: JSON.stringify({ text: 'a rude thing' }) }));
  expect(posted.response.status).toBe(201);
  postId = posted.body.post.postId;
});

const report = (who, id, body = {}) => api(`/instances/${INSTANCE}/posts/${id}/reports`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('sign-post report (#4722)', () => {
  it('files one report and one Control Room card naming the post and quoting it, and hides nothing', async () => {
    const filed = await report(reader, postId, { reason: 'aimed at me' });
    expect(filed.response.status).toBe(201);
    expect(Object.keys(filed.body)).toEqual(['reportId']);
    const row = await env.DB.prepare('SELECT * FROM sign_post_reports WHERE report_id = ?').bind(filed.body.reportId).first();
    expect(row.reason).toBe('aimed at me');
    expect(Object.keys(row).sort()).toEqual(['created_at', 'reason', 'report_id', 'reported_user_id', 'reporter_user_id']);
    const card = await env.DB.prepare('SELECT kind, status, note FROM control_room_tasks WHERE task_id = ?').bind(filed.body.reportId).first();
    expect(card.kind).toBe('sign-post-report');
    expect(card.status).toBe('queued');
    expect(card.note).toContain(postId);
    expect(card.note).toContain('a rude thing');
    expect(card.note).toContain('aimed at me');
    const list = await api(`/instances/${INSTANCE}/posts`);
    expect(list.body.posts.map((p) => p.postId)).toContain(postId);
  });

  it('collapses a repeat into the same card, naming the post again, and the author is told nothing', async () => {
    const other = await api(`/instances/${INSTANCE}/posts`, author.session({ method: 'POST', body: JSON.stringify({ text: 'a second rude thing' }) }));
    const first = await report(owner, postId);
    const second = await report(owner, other.body.post.postId, { reason: 'again' });
    expect(second.response.status).toBe(201);
    expect(second.body.reportId).toBe(first.body.reportId);
    const card = await env.DB.prepare('SELECT note FROM control_room_tasks WHERE task_id = ?').bind(first.body.reportId).first();
    expect(card.note).toContain('Repeat report from the same reporter');
    expect(card.note).toContain('a second rude thing');
    const notices = await api('/notifications', author.session());
    expect(notices.body.notifications.map((n) => n.message).join(' ')).not.toMatch(/report/i);
  });

  it('refuses the author, an unknown post, a reason over 280 characters, and a visitor with no session', async () => {
    expect((await report(author, postId)).response.status).toBe(400);
    expect((await report(reader, 'no-such-post')).response.status).toBe(404);
    expect((await report(reader, postId, { reason: 'x'.repeat(281) })).response.status).toBe(400);
    const anon = await api(`/instances/${INSTANCE}/posts/${postId}/reports`, { method: 'POST', body: '{}' });
    expect([401, 403]).toContain(anon.response.status);
  });
});
