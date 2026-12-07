import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupAdmin, createGreenbeltLandletAs } from './test-helpers.js';

// #5026 leaf b, slice 2a: how a sign's words are written on the item is stored on the placed instance, validated from
// shared/sign-style.js, and read back. Copies into published versions, saved layouts and archives are the next slice.
let builder;
const landletId = 'sign-style-landlet';
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const admin = await signupAdmin('sign-style-admin');
  await createGreenbeltLandletAs(admin.session, landletId);
  builder = await signupBuilder('sign-style-builder');
  expect((await api(`/landlets/${landletId}/claim`, builder.session({ method: 'POST' }))).response.status).toBe(200);
});

const place = (instanceId, extra = {}, x = 1) => api('/instances', builder.session({
  method: 'POST', body: JSON.stringify({ instanceId, landletId, templateId: 'placeholder-tree', x, y: x, ...extra }),
}));
const patch = (instanceId, body) => api(`/instances/${instanceId}`, builder.session({ method: 'PATCH', body: JSON.stringify(body) }));

describe('a sign\'s writing choices on a placed instance (#5026)', () => {
  it('stores nothing for a sign nobody styled, and answers without a signStyle', async () => {
    const created = await place('ss-plain', { isCommunitySign: true }, 2);
    expect(created.response.status).toBe(201);
    expect(created.body.instance).not.toHaveProperty('signStyle');
    const row = await env.DB.prepare('SELECT sign_style_json FROM placed_instances WHERE instance_id = ?').bind('ss-plain').first();
    expect(row.sign_style_json).toBeNull();
  });

  it('stores the choices of a sign, fills the rest with defaults, and reads them back', async () => {
    const created = await place('ss-styled', { isCommunitySign: true, signStyle: { size: 'large', surface: 'neg-x' } }, 3);
    expect(created.response.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.instance.signStyle).toEqual({ surface: 'neg-x', lettering: 'default', size: 'large', colour: 'default' });
    const fetched = await api('/instances/ss-styled');
    expect(fetched.body.instance.signStyle).toEqual(created.body.instance.signStyle);
  });

  it('stores a candidate lettering and colour and refuses one that is not offered (#5026, lettering and colour)', async () => {
    const created = await place('ss-letters', { isCommunitySign: true, signStyle: { lettering: 'round', colour: 'berry' } }, 13);
    expect(created.response.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.instance.signStyle).toEqual({ surface: 'auto', lettering: 'round', size: 'medium', colour: 'berry' });
    const refused = await place('ss-bad-letters', { isCommunitySign: true, signStyle: { lettering: 'comic' } }, 14);
    expect(refused.response.status).toBe(400);
    expect(refused.body.error).toBe('That lettering is not one of the choices.');
  });

  it('keeps the choices through an edit that does not mention them, and changes them when it does', async () => {
    await place('ss-edit', { isCommunitySign: true, signStyle: { size: 'small' } }, 4);
    const moved = await patch('ss-edit', { x: 5 });
    expect(moved.response.status).toBe(200);
    expect(moved.body.instance.signStyle.size).toBe('small');
    const changed = await patch('ss-edit', { signStyle: { size: 'large' } });
    expect(changed.body.instance.signStyle.size).toBe('large');
    const reset = await patch('ss-edit', { signStyle: null });
    expect(reset.response.status).toBe(200);
    expect(reset.body.instance).not.toHaveProperty('signStyle');
  });

  it('stores nothing for an item that is not a sign, and drops the choices when it stops being one', async () => {
    const notSign = await place('ss-notsign', { signStyle: { size: 'large' } }, 6);
    expect(notSign.response.status).toBe(201);
    expect(notSign.body.instance).not.toHaveProperty('signStyle');
    await place('ss-unflag', { isCommunitySign: true, signStyle: { size: 'large' } }, 7);
    const unflagged = await patch('ss-unflag', { isCommunitySign: false });
    expect(unflagged.response.status).toBe(200);
    expect(unflagged.body.instance).not.toHaveProperty('signStyle');
  });

  it('refuses an unknown choice, an unknown key and a wrong shape in words, naming the choice, and stores nothing', async () => {
    const badSize = await place('ss-bad-size', { isCommunitySign: true, signStyle: { size: 'huge' } }, 8);
    expect(badSize.response.status).toBe(400);
    expect(badSize.body.error).toBe('That size is not one of the choices.');
    const badKey = await place('ss-bad-key', { isCommunitySign: true, signStyle: { font: 'Comic' } }, 9);
    expect(badKey.response.status).toBe(400);
    const badShape = await place('ss-bad-shape', { isCommunitySign: true, signStyle: 'large' }, 10);
    expect(badShape.response.status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM placed_instances WHERE instance_id LIKE 'ss-bad-%'").first('n')).toBe(0);
  });

  it('writes and reads a batch the same way', async () => {
    const batch = await api('/instances/batch', builder.session({
      method: 'POST',
      body: JSON.stringify({ instances: [
        { instanceId: 'ss-batch-a', landletId, templateId: 'placeholder-tree', x: 11, y: 11, isCommunitySign: true, signStyle: { size: 'small' } },
        { instanceId: 'ss-batch-b', landletId, templateId: 'placeholder-tree', x: 12, y: 12, isCommunitySign: true },
      ] }),
    }));
    expect(batch.response.status, JSON.stringify(batch.body)).toBeLessThan(300);
    expect((await api('/instances/ss-batch-a')).body.instance.signStyle.size).toBe('small');
    expect((await api('/instances/ss-batch-b')).body.instance).not.toHaveProperty('signStyle');
  });
});
