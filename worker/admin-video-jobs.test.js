// #4122: the admin dashboard's Video-to-3D jobs panel: the list, and "Check the saved result" on a failed job.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin, signupSeller } from './test-helpers.js';

const originalFetch = globalThis.fetch;
let taskResponse;
let downloadResponse;
let adminSession;
let builder;
let counter = 0;

function glb(extra = 0) {
  const encoded = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }));
  const chunkLength = Math.ceil(encoded.length / 4) * 4 + extra * 4;
  const bytes = new Uint8Array(20 + chunkLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, chunkLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(encoded, 20);
  bytes.fill(0x20, 20 + encoded.length);
  return bytes;
}

async function failedJob({ withTask = true, status = 'failed' } = {}) {
  counter += 1;
  const jobId = `job-4122-${counter}`;
  await env.DB.prepare(`
    INSERT INTO video_generation_jobs (job_id, builder_id, status, provider_task_id, error_message, processed_at)
    VALUES (?, ?, ?, ?, 'The model was made, but we couldn''t save it.', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  `).bind(jobId, builder.builderId, status, withTask ? `task-4122-${counter}` : null).run();
  return jobId;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.TRIPO_API_KEY = 'test-tripo-api-key';
  adminSession = (await signupAdmin('video-jobs-admin')).session;
  builder = await signupBuilder('video-jobs-builder');
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://openapi.tripo3d.ai/v3/tasks/')) return taskResponse();
    if (url === 'https://fake-tripo-cdn.test/out.glb') return downloadResponse();
    return originalFetch(input, init);
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  env.TRIPO_API_KEY = undefined;
});

const task = (data) => () => new Response(JSON.stringify({ code: 0, data }), { status: 200 });

describe('admin Video-to-3D jobs (#4122)', () => {
  it('refuses a signed-out caller and a signed-in non-admin, for the list and the check', async () => {
    const jobId = await failedJob();
    expect((await api('/admin-video-jobs')).response.status).toBe(401);
    expect((await api('/admin-video-jobs', builder.session())).response.status).toBe(403);
    expect((await api(`/admin-video-jobs/${jobId}/check`, { ...builder.session(), method: 'POST' })).response.status).toBe(403);
  });

  it('lists jobs with their kept reason, and the builder never sees that reason', async () => {
    const jobId = await failedJob();
    await env.DB.prepare('UPDATE video_generation_jobs SET failure_detail = ? WHERE job_id = ?')
      .bind(JSON.stringify({ reason: 'too_big', bytes: 25000000 }), jobId).run();
    const list = await api('/admin-video-jobs', adminSession());
    expect(list.response.status).toBe(200);
    const row = list.body.jobs.find((j) => j.jobId === jobId);
    expect(row.detail.reason).toBe('too_big');
    expect(row.canCheck).toBe(true);
    expect(row.username).toBe('video-jobs-builder');
    const own = await api(`/video-generation-jobs/${jobId}`, builder.session());
    expect(JSON.stringify(own.body)).not.toMatch(/too_big|failure/i);
  });

  it('a check that finds a model we would now keep says so, writes nothing and leaves the job and credit alone', async () => {
    const jobId = await failedJob();
    taskResponse = task({ status: 'success', output: { model_url: 'https://fake-tripo-cdn.test/out.glb', pbr_model: 'x' } });
    downloadResponse = () => new Response(glb(), { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    const before = await env.DB.prepare('SELECT video_generation_credits AS c FROM builders WHERE builder_id = ?').bind(builder.builderId).first();
    const result = await api(`/admin-video-jobs/${jobId}/check`, { ...adminSession(), method: 'POST' });
    expect(result.response.status).toBe(200);
    expect(result.body.detail.reason).toBe('would_save_now');
    expect(result.body.detail.outputKeys).toEqual(['model_url', 'pbr_model']);
    const row = await env.DB.prepare('SELECT status, model_url FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
    expect(row.status).toBe('failed');
    expect(row.model_url).toBeNull();
    const after = await env.DB.prepare('SELECT video_generation_credits AS c FROM builders WHERE builder_id = ?').bind(builder.builderId).first();
    expect(after.c).toBe(before.c);
    const logged = await env.DB.prepare("SELECT 1 AS hit FROM admin_action_log WHERE action_type = 'video_job_result_checked' AND target_id = ?").bind(jobId).first();
    expect(logged).toBeTruthy();
  });

  it('a check names each way the result can still not be kept', async () => {
    const expectations = [
      [task({ status: 'success', output: { model_url: 'https://fake-tripo-cdn.test/out.glb' } }), () => new Response('Gone', { status: 403 }), 'download_refused'],
      [task({ status: 'success', output: { model_url: 'https://fake-tripo-cdn.test/out.glb' } }), () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }), 'not_a_glb'],
      [task({ status: 'success', output: {} }), () => new Response('', { status: 200 }), 'no_model_url'],
      [task({ status: 'running' }), () => new Response('', { status: 200 }), 'task_not_successful'],
    ];
    for (const [tripo, download, reason] of expectations) {
      const jobId = await failedJob();
      taskResponse = tripo;
      downloadResponse = download;
      const result = await api(`/admin-video-jobs/${jobId}/check`, { ...adminSession(), method: 'POST' });
      expect(result.body.detail.reason).toBe(reason);
      const stored = await env.DB.prepare('SELECT failure_detail FROM video_generation_jobs WHERE job_id = ?').bind(jobId).first();
      expect(JSON.parse(stored.failure_detail).reason).toBe(reason);
    }
  });

  it('refuses a job that did not fail or never reached the provider', async () => {
    const ok = await failedJob({ status: 'complete' });
    expect((await api(`/admin-video-jobs/${ok}/check`, { ...adminSession(), method: 'POST' })).response.status).toBe(409);
    const noTask = await failedJob({ withTask: false });
    expect((await api(`/admin-video-jobs/${noTask}/check`, { ...adminSession(), method: 'POST' })).response.status).toBe(409);
    expect((await api('/admin-video-jobs/nope/check', { ...adminSession(), method: 'POST' })).response.status).toBe(404);
  });

  // #5269: the dashboard says so when the model provider's own account is out of balance.
  it('reports the provider being out of balance only when it was logged in the last day', async () => {
    const insert = (id, createdAt) => env.DB.prepare(`
      INSERT INTO admin_action_log (log_id, admin_user_id, action_type, target_type, target_id, detail_json, created_at)
      VALUES (?, NULL, 'video_generation_provider_out_of_balance', 'video_generation_provider', 'tripo', '{}', ?)
    `).bind(id, createdAt).run();
    await env.DB.prepare("DELETE FROM admin_action_log WHERE action_type = 'video_generation_provider_out_of_balance'").run();
    expect((await api('/admin-video-jobs', adminSession())).body.providerOutOfBalanceAt).toBeNull();
    await insert('admin-action-5269-old', new Date(Date.now() - 2 * 86400000).toISOString());
    expect((await api('/admin-video-jobs', adminSession())).body.providerOutOfBalanceAt).toBeNull();
    const recent = new Date(Date.now() - 3600000).toISOString();
    await insert('admin-action-5269-new', recent);
    expect((await api('/admin-video-jobs', adminSession())).body.providerOutOfBalanceAt).toBe(recent);
    await env.DB.prepare("DELETE FROM admin_action_log WHERE action_type = 'video_generation_provider_out_of_balance'").run();
  });
});

describe('admin Model attempts (#5397)', () => {
  it('refuses a signed-out caller and a signed-in non-admin', async () => {
    expect((await api('/admin-video-jobs/attempts')).response.status).toBe(401);
    expect((await api('/admin-video-jobs/attempts', builder.session())).response.status).toBe(403);
  });

  it('says how far each attempt got, which product followed a finished one, and counts them, with no email in the answer', async () => {
    const seller = await signupSeller('attempts-seller');
    const builderId = seller.builder?.builderId ?? (await api('/builders/me', seller.session())).body.builder.builderId;
    const hour = (h) => new Date(Date.now() - h * 3600000).toISOString();
    const job = (id, status, startedH, finishedH, message = null) => env.DB.prepare(`
      INSERT INTO video_generation_jobs (job_id, builder_id, status, error_message, created_at, processed_at) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(id, builderId, status, message, hour(startedH), finishedH == null ? null : hour(finishedH)).run();
    await job('att-failed', 'failed', 100, 99.9, 'The video could not be turned into a model.');
    await job('att-abandoned', 'complete', 80, 79.9);
    await job('att-product', 'complete', 60, 59.9);
    await job('att-making', 'processing', 0.2, null);
    await env.DB.prepare(`
      INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, image_url, created_at)
      VALUES ('att-t1', 'Made from a video', '#aaaaaa', 1, 1, 1, 0, ?, '/uploads/thumbnails/x.png', ?)
    `).bind(seller.sellerId, hour(59)).run();

    const list = await api('/admin-video-jobs/attempts', adminSession());
    expect(list.response.status).toBe(200);
    const byId = Object.fromEntries(list.body.attempts.map((a) => [a.jobId, a]));
    expect(byId['att-failed']).toMatchObject({ stage: 'failed', username: 'attempts-seller', message: 'The video could not be turned into a model.' });
    expect(byId['att-abandoned'].stage).toBe('abandoned');
    expect(byId['att-product']).toMatchObject({ stage: 'product_made', product: { templateId: 'att-t1', name: 'Made from a video', imageUrl: '/uploads/thumbnails/x.png', removed: false } });
    expect(byId['att-making'].stage).toBe('making');
    expect(byId['att-product'].seconds).toBe(Math.round(0.1 * 3600));
    expect(list.body.counts.last7Days.started).toBeGreaterThanOrEqual(1);
    // The counts cover every job in the table (the earlier tests made some), so this person's three attempts are a floor.
    const c = list.body.counts.last30Days;
    expect(c.failed).toBeGreaterThanOrEqual(1);
    expect(c.abandoned).toBeGreaterThanOrEqual(1);
    expect(c.products).toBeGreaterThanOrEqual(1);
    expect(c.finished).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(list.body)).not.toMatch(/@example\.com/);
  });
  it('leaves the picture out for a product that is flagged, hidden by a flag, removed or in a recorded report (#5428)', async () => {
    const seller = await signupSeller('attempts-withheld');
    const builderId = seller.builder?.builderId ?? (await api('/builders/me', seller.session())).body.builder.builderId;
    const hour = (h) => new Date(Date.now() - h * 3600000).toISOString();
    const cases = [
      ['wh-plain', 40, null],
      ['wh-flagged', 30, "INSERT INTO product_flags (flag_id, template_id, flagger_builder_id, status) VALUES ('wh-f1', 'wh-flagged', 'someone', 'pending')"],
      ['wh-rejected', 20, "INSERT INTO product_flags (flag_id, template_id, flagger_builder_id, status) VALUES ('wh-f2', 'wh-rejected', 'someone', 'rejected')"],
      ['wh-hidden', 10, "UPDATE catalog_templates SET flagged_hidden_at = '2026-01-01T00:00:00Z' WHERE template_id = 'wh-hidden'"],
      ['wh-removed', 5, "UPDATE catalog_templates SET delisted_at = '2026-01-01T00:00:00Z' WHERE template_id = 'wh-removed'"],
      ['wh-reported', 2, "INSERT INTO ncmec_reports (report_id, decision_type, decision_id, reported_user_id, content_refs_json, reported_by_admin_id) VALUES ('wh-r', 'content_removal', 'wh-d', 'u', '[{\"sourceTable\":\"catalog_templates\",\"sourceId\":\"wh-reported\"}]', 'a')"],
    ];
    for (const [id, h, extra] of cases) {
      await env.DB.prepare(`INSERT INTO video_generation_jobs (job_id, builder_id, status, created_at, processed_at) VALUES (?, ?, 'complete', ?, ?)`)
        .bind(`job-${id}`, builderId, hour(h + 1), hour(h + 0.9)).run();
      await env.DB.prepare(`
        INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, image_url, created_at)
        VALUES (?, ?, '#aaaaaa', 1, 1, 1, 0, ?, '/uploads/thumbnails/x.png', ?)
      `).bind(id, id, seller.sellerId, hour(h + 0.5)).run();
      if (extra) await env.DB.prepare(extra).run();
    }
    // A suspension report with no content refs names only the account: its other products are withheld too.
    const other = await signupSeller('attempts-reported-account');
    const otherBuilderId = other.builder?.builderId ?? (await api('/builders/me', other.session())).body.builder.builderId;
    const otherUser = await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(other.sellerId).first();
    await env.DB.prepare(`INSERT INTO video_generation_jobs (job_id, builder_id, status, created_at, processed_at) VALUES ('job-wh-account', ?, 'complete', ?, ?)`)
      .bind(otherBuilderId, hour(3.1), hour(3)).run();
    await env.DB.prepare(`
      INSERT INTO catalog_templates (template_id, name, color, width_m, depth_m, height_m, price_cents, seller_id, image_url, created_at)
      VALUES ('wh-account', 'wh-account', '#aaaaaa', 1, 1, 1, 0, ?, '/uploads/thumbnails/x.png', ?)
    `).bind(other.sellerId, hour(2.9)).run();
    await env.DB.prepare(`INSERT INTO ncmec_reports (report_id, decision_type, decision_id, reported_user_id, content_refs_json, reported_by_admin_id) VALUES ('wh-r2', 'account_suspension', 'wh-d2', ?, '[]', 'a')`)
      .bind(otherUser.user_id).run();
    const list = await api('/admin-video-jobs/attempts', adminSession());
    const byId = Object.fromEntries(list.body.attempts.map((a) => [a.jobId, a]));
    expect(byId['job-wh-account'].product.imageUrl).toBeNull();
    expect(byId['job-wh-plain'].product.imageUrl).toBe('/uploads/thumbnails/x.png');
    expect(byId['job-wh-rejected'].product.imageUrl).toBe('/uploads/thumbnails/x.png'); // a flag that was turned down is not under review
    for (const id of ['wh-flagged', 'wh-hidden', 'wh-removed', 'wh-reported']) {
      expect(byId[`job-${id}`].product.imageUrl).toBeNull();
      expect(byId[`job-${id}`].product.name).toBe(id); // the name stays; only the picture is withheld
    }
  });
});
