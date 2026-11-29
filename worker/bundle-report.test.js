// #4769: POST /api/bundles/:bundleId/reports, the report a shared bundle's name was missing next to products,
// nearby chat, voice, direct messages and sign-posts.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

let author;
let reader;
let sharedId;
let privateId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  author = await signupBuilder('bundle-report-author');
  reader = await signupBuilder('bundle-report-reader');
  const item = { templateId: 'placeholder-tree', dx: 0, dy: 0, dz: 0 };
  const shared = await api('/bundles', author.session({ method: 'POST', body: JSON.stringify({ name: 'A rude bundle', items: [item], shared: true }) }));
  expect(shared.response.status).toBe(201);
  sharedId = shared.body.bundle.bundleId;
  const hidden = await api('/bundles', author.session({ method: 'POST', body: JSON.stringify({ name: 'A private bundle', items: [item], shared: false }) }));
  privateId = hidden.body.bundle.bundleId;
});

const report = (who, id, body = {}) => api(`/bundles/${id}/reports`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('bundle report (#4769)', () => {
  it('files one report and one Control Room card naming the bundle and quoting its name, and hides nothing', async () => {
    const filed = await report(reader, sharedId, { reason: 'aimed at me' });
    expect(filed.response.status).toBe(201);
    expect(Object.keys(filed.body)).toEqual(['reportId']);
    const row = await env.DB.prepare('SELECT * FROM bundle_reports WHERE report_id = ?').bind(filed.body.reportId).first();
    expect(row.reason).toBe('aimed at me');
    expect(Object.keys(row).sort()).toEqual(['created_at', 'reason', 'report_id', 'reported_user_id', 'reporter_user_id']);
    const card = await env.DB.prepare('SELECT kind, status, note FROM control_room_tasks WHERE task_id = ?').bind(filed.body.reportId).first();
    expect(card.kind).toBe('bundle-report');
    expect(card.status).toBe('queued');
    expect(card.note).toContain(sharedId);
    expect(card.note).toContain('A rude bundle');
    expect(card.note).toContain('aimed at me');
    const list = await api('/bundles?shared=true');
    expect(list.body.bundles.map((b) => b.bundleId)).toContain(sharedId);
  });

  it('collapses a repeat from the same reporter into the same card, and the author is told nothing', async () => {
    const again = await report(reader, sharedId, { reason: 'again' });
    expect(again.response.status).toBe(201);
    const card = await env.DB.prepare('SELECT note FROM control_room_tasks WHERE task_id = ?').bind(again.body.reportId).first();
    expect(card.note).toContain('Repeat report from the same reporter');
    expect(card.note).toContain('again');
    const notices = await api('/notifications', author.session());
    expect(notices.body.notifications.map((n) => n.message).join(' ')).not.toMatch(/report/i);
  });

  it('refuses the author, a private bundle (it does not exist for a reader), an unknown bundle, a long reason and a visitor', async () => {
    expect((await report(author, sharedId)).response.status).toBe(400);
    expect((await report(reader, privateId)).response.status).toBe(404);
    expect((await report(reader, 'no-such-bundle')).response.status).toBe(404);
    expect((await report(reader, sharedId, { reason: 'x'.repeat(281) })).response.status).toBe(400);
    const anon = await api(`/bundles/${sharedId}/reports`, { method: 'POST', body: '{}' });
    expect([401, 403]).toContain(anon.response.status);
  });

  it('is rate limited per reporting account', async () => {
    const spammer = await signupBuilder('bundle-report-spammer');
    let last;
    for (let i = 0; i < 21; i += 1) last = await report(spammer, sharedId);
    expect(last.response.status).toBe(429);
  });

  it('a deleted reporter takes their own reports with them', async () => {
    const leaver = await signupBuilder('bundle-report-leaver');
    const filed = await report(leaver, sharedId);
    expect(filed.response.status).toBe(201);
    const leaverUserId = (await api('/auth/me', leaver.session())).body.user.userId;
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM bundle_reports WHERE reporter_user_id = ?').bind(leaverUserId).first();
    expect(before.n).toBe(1);
    const { cascadeDeleteAccount } = await import('./index.js');
    await cascadeDeleteAccount(env.DB, leaverUserId, env);
    const after = await env.DB.prepare('SELECT COUNT(*) AS n FROM bundle_reports WHERE reporter_user_id = ?').bind(leaverUserId).first();
    expect(after.n).toBe(0);
  });
});
