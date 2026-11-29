// #4767: POST /api/catalog/:templateId/reviews/:reviewId/reports, the report a product review was missing next to
// products, nearby chat, voice, direct messages and sign-posts (#4722). Purchases are inserted directly, as in
// product-review-buyer-account.test.js.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

const TEMPLATE = 'review-report-template';
let author;
let reader;
let reviewId;

const userIdOf = async (who) => (await env.DB.prepare('SELECT user_id FROM builders WHERE builder_id = ?').bind(who.builderId).first()).user_id;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  author = await signupBuilder('review-report-author');
  reader = await signupBuilder('review-report-reader');
  const created = await api('/catalog', {
    method: 'POST',
    body: JSON.stringify({ templateId: TEMPLATE, name: 'Reported Product', color: '#123456', dimensions: { width: 1, depth: 1, height: 1 } }),
  });
  expect(created.response.status).toBe(201);
  const host = (await api('/builders', { method: 'POST', body: JSON.stringify({ label: `Host ${crypto.randomUUID()}` }) })).body.builder;
  await env.DB.prepare(`
    INSERT INTO purchases
      (purchase_id, instance_id, template_id, builder_id, buyer_label, buyer_builder_id, buyer_user_id,
       unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents)
    VALUES (?, ?, ?, ?, 'someone', ?, ?, 500, 1, 500, 10, 5, 5)
  `).bind('review-report-purchase', 'review-report-instance', TEMPLATE, host.builderId, author.builderId, await userIdOf(author)).run();
  const posted = await api(`/catalog/${TEMPLATE}/reviews`, author.session({ method: 'POST', body: JSON.stringify({ rating: 2, text: 'a rude thing' }) }));
  expect(posted.response.status).toBe(201);
  reviewId = posted.body.review.reviewId;
});

const report = (who, id, body = {}, templateId = TEMPLATE) =>
  api(`/catalog/${templateId}/reviews/${id}/reports`, who.session({ method: 'POST', body: JSON.stringify(body) }));

describe('product review report (#4767)', () => {
  it('files one report and one Control Room card naming the review and quoting it, and hides nothing', async () => {
    const filed = await report(reader, reviewId, { reason: 'aimed at me' });
    expect(filed.response.status).toBe(201);
    expect(Object.keys(filed.body)).toEqual(['reportId']);
    const row = await env.DB.prepare('SELECT * FROM product_review_reports WHERE report_id = ?').bind(filed.body.reportId).first();
    expect(row.reason).toBe('aimed at me');
    expect(Object.keys(row).sort()).toEqual(['created_at', 'reason', 'report_id', 'reported_user_id', 'reporter_user_id']);
    const card = await env.DB.prepare('SELECT kind, status, note FROM control_room_tasks WHERE task_id = ?').bind(filed.body.reportId).first();
    expect(card.kind).toBe('product-review-report');
    expect(card.status).toBe('queued');
    expect(card.note).toContain(reviewId);
    expect(card.note).toContain('a rude thing');
    expect(card.note).toContain('aimed at me');
    const list = await api(`/catalog/${TEMPLATE}/reviews`);
    expect(list.body.reviews.map((r) => r.reviewId)).toContain(reviewId);
  });

  it('collapses a repeat into the same card and the author is told nothing', async () => {
    const first = await report(reader, reviewId);
    const second = await report(reader, reviewId, { reason: 'again' });
    expect(second.response.status).toBe(201);
    expect(second.body.reportId).toBe(first.body.reportId);
    const card = await env.DB.prepare('SELECT note FROM control_room_tasks WHERE task_id = ?').bind(first.body.reportId).first();
    expect(card.note).toContain('Repeat report from the same reporter');
    const notices = await api('/notifications', author.session());
    expect(notices.body.notifications.map((n) => n.message).join(' ')).not.toMatch(/report/i);
  });

  it('refuses the author, an unknown review, a review of another product, a long reason, and a visitor with no session', async () => {
    expect((await report(author, reviewId)).response.status).toBe(400);
    expect((await report(reader, 'no-such-review')).response.status).toBe(404);
    expect((await report(reader, reviewId, {}, 'some-other-template')).response.status).toBe(404);
    expect((await report(reader, reviewId, { reason: 'x'.repeat(281) })).response.status).toBe(400);
    const anon = await api(`/catalog/${TEMPLATE}/reviews/${reviewId}/reports`, { method: 'POST', body: '{}' });
    expect([401, 403]).toContain(anon.response.status);
  });
});
