// #4768: POST /api/instances/:id/events/:eventId/reports, the report a community calendar event was missing next to
// sign-posts (#4722), products, nearby chat, voice and direct messages.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  api, signupBuilder, signupAdmin, createGreenbeltLandletAs,
} from './test-helpers.js';

let owner;
let reader;
let eventId;
const INSTANCE = 'cal-report-instance';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('cal-report-admin');
  owner = await signupBuilder('cal-report-owner');
  reader = await signupBuilder('cal-report-reader');
  await createGreenbeltLandletAs(admin.session, 'cal-report-landlet');
  const claimed = await api('/landlets/cal-report-landlet/claim', owner.session({ method: 'POST' }));
  expect(claimed.response.status).toBe(200);
  const created = await api('/instances', owner.session({
    method: 'POST',
    body: JSON.stringify({
      instanceId: INSTANCE, landletId: 'cal-report-landlet', templateId: 'placeholder-tree', x: 1, y: 1, isCommunityCalendar: true,
    }),
  }));
  expect(created.response.status).toBe(201);
  const posted = await api(`/instances/${INSTANCE}/events`, owner.session({ method: 'POST', body: JSON.stringify({ text: 'a rude event' }) }));
  expect(posted.response.status).toBe(201);
  eventId = posted.body.event.eventId;
});

const report = (who, id, body = {}) => api(`/instances/${INSTANCE}/events/${id}/reports`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('calendar event report (#4768)', () => {
  it('files one report and one Control Room card naming the event and quoting it, and hides nothing', async () => {
    const filed = await report(reader, eventId, { reason: 'aimed at me' });
    expect(filed.response.status).toBe(201);
    expect(Object.keys(filed.body)).toEqual(['reportId']);
    const row = await env.DB.prepare('SELECT * FROM calendar_event_reports WHERE report_id = ?').bind(filed.body.reportId).first();
    expect(row.reason).toBe('aimed at me');
    expect(Object.keys(row).sort()).toEqual(['created_at', 'reason', 'report_id', 'reported_user_id', 'reporter_user_id']);
    const card = await env.DB.prepare('SELECT kind, status, note FROM control_room_tasks WHERE task_id = ?').bind(filed.body.reportId).first();
    expect(card.kind).toBe('calendar-event-report');
    expect(card.status).toBe('queued');
    expect(card.note).toContain(eventId);
    expect(card.note).toContain('a rude event');
    expect(card.note).toContain('aimed at me');
    const list = await api(`/instances/${INSTANCE}/events`);
    expect(list.body.events.map((e) => e.eventId)).toContain(eventId);
  });

  it('collapses a repeat into the same card, naming the event again, and the organiser is told nothing', async () => {
    const other = await api(`/instances/${INSTANCE}/events`, owner.session({ method: 'POST', body: JSON.stringify({ text: 'a second rude event' }) }));
    const second = await report(reader, other.body.event.eventId, { reason: 'again' });
    expect(second.response.status).toBe(201);
    const row = await env.DB.prepare('SELECT report_id FROM calendar_event_reports WHERE reporter_user_id IS NOT NULL').all();
    expect(row.results.length).toBe(1);
    const card = await env.DB.prepare('SELECT note FROM control_room_tasks WHERE task_id = ?').bind(second.body.reportId).first();
    expect(card.note).toContain('Repeat report from the same reporter');
    expect(card.note).toContain('a second rude event');
    const notices = await api('/notifications', owner.session());
    expect(notices.body.notifications.map((n) => n.message).join(' ')).not.toMatch(/report/i);
  });

  it('refuses the organiser, an unknown event, a reason over 280 characters, and a visitor with no session', async () => {
    expect((await report(owner, eventId)).response.status).toBe(400);
    expect((await report(reader, 'no-such-event')).response.status).toBe(404);
    expect((await report(reader, eventId, { reason: 'x'.repeat(281) })).response.status).toBe(400);
    const anon = await api(`/instances/${INSTANCE}/events/${eventId}/reports`, { method: 'POST', body: '{}' });
    expect([401, 403]).toContain(anon.response.status);
  });
});
