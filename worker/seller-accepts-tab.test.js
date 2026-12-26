// #5135: a seller's own switch for tabs. On by default, changed only by its owner, refuses anything but a boolean.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

describe('PATCH /api/sellers/me/tab', () => {
  it('is on by default, turns off and back on, and shows on GET /sellers/me', async () => {
    const person = await signupBuilder('tab-switch-owner');
    const first = await api('/sellers/me', person.session());
    expect(first.body.seller.acceptsTab).toBe(true);
    const off = await api('/sellers/me/tab', { method: 'PATCH', ...person.session(), body: JSON.stringify({ acceptsTab: false }) });
    expect(off.response.status).toBe(200);
    expect(off.body.seller.acceptsTab).toBe(false);
    expect((await api('/sellers/me', person.session())).body.seller.acceptsTab).toBe(false);
    const on = await api('/sellers/me/tab', { method: 'PATCH', ...person.session(), body: JSON.stringify({ acceptsTab: true }) });
    expect(on.body.seller.acceptsTab).toBe(true);
  });
  it('needs a session, a real boolean, and touches only the caller\'s own seller', async () => {
    const signedOut = await api('/sellers/me/tab', { method: 'PATCH', body: JSON.stringify({ acceptsTab: false }) });
    expect(signedOut.response.status).toBe(401);
    const a = await signupBuilder('tab-switch-a');
    const b = await signupBuilder('tab-switch-b');
    await api('/sellers/me', b.session());
    for (const bad of [{}, { acceptsTab: 'false' }, { acceptsTab: 0 }, { acceptsTab: null }]) {
      const result = await api('/sellers/me/tab', { method: 'PATCH', ...a.session(), body: JSON.stringify(bad) });
      expect(result.response.status, JSON.stringify(bad)).toBe(400);
    }
    await api('/sellers/me/tab', { method: 'PATCH', ...a.session(), body: JSON.stringify({ acceptsTab: false }) });
    expect((await api('/sellers/me', b.session())).body.seller.acceptsTab).toBe(true);
  });

  it('says that tabs are not available while the Worker variable is off', async () => {
    const person = await signupBuilder('tab-switch-flag');
    const seller = (await api('/sellers/me', person.session())).body.seller;
    expect(seller).not.toHaveProperty('tabWriteOffDays'); // a tab never expires for the shopper
    expect(seller.tabsAvailable).toBe(false);
    env.TAB_PURCHASES_ENABLED = 'true';
    try {
      expect((await api('/sellers/me', person.session())).body.seller.tabsAvailable).toBe(true);
    } finally {
      env.TAB_PURCHASES_ENABLED = undefined;
    }
  });
});
