// #5135: deleting an account takes the saved card for a tab with it. Deletion is a soft delete, so the foreign-key cascade never fires: the
// tab_cards row is removed explicitly, a tab still owed is written off, the Stripe Customer that held the card is deleted afterward (a failure
// leaves one admin-log row naming it), and only a tab that is being charged right now holds the deletion back.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; env.STRIPE_SECRET_KEY = undefined; });

const PASSWORD = 'a fine long password here';
const userIdOf = async (name) => (await env.DB.prepare('SELECT user_id FROM users WHERE username = ?').bind(name).first()).user_id;
async function withTab(name, { customer, state = 'open', cents = 30 } = {}) {
  const person = await signupBuilder(name);
  const userId = await userIdOf(name);
  await env.DB.prepare("INSERT INTO tab_cards (user_id, stripe_customer_id, payment_method_id, card_brand, card_last4, agreed_at, confirmed_at) VALUES (?, ?, 'pm_x', 'visa', '4242', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')").bind(userId, customer).run();
  if (state) await env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(`tab-${customer}`, userId, state, cents).run();
  return { person, userId };
}
const deleteAccount = (person) => api('/auth/delete-account', person.session({ method: 'POST', body: JSON.stringify({ password: PASSWORD }) }));
function stubStripe({ failDelete = false } = {}) {
  const calls = [];
  env.STRIPE_SECRET_KEY = 'test-stripe-key';
  globalThis.fetch = async (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    if (!url.includes('api.stripe.com')) return originalFetch(input, init);
    calls.push({ method: init?.method, path: url.split('/v1/')[1] });
    if (failDelete) return new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ id: 'cus_x', deleted: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return calls;
}

describe('deleting an account with a saved card for a tab (#5135)', () => {
  it('removes the card row, writes off an open tab and deletes the Stripe Customer', async () => {
    const calls = stubStripe();
    const { person, userId } = await withTab('tab-del-open', { customer: 'cus_del_open' });
    expect((await deleteAccount(person)).response.status).toBe(200);
    expect(await env.DB.prepare('SELECT 1 FROM tab_cards WHERE user_id = ?').bind(userId).first()).toBeNull();
    const tab = await env.DB.prepare('SELECT state, written_off_at FROM purchase_tabs WHERE user_id = ?').bind(userId).first();
    expect(tab.state).toBe('written_off');
    expect(tab.written_off_at).toBeTruthy();
    expect(calls).toEqual([{ method: 'DELETE', path: 'customers/cus_del_open' }]);
  });

  it('writes off a failed tab too, and leaves a settled one as it was', async () => {
    stubStripe();
    const failed = await withTab('tab-del-failed', { customer: 'cus_del_failed', state: 'failed' });
    expect((await deleteAccount(failed.person)).response.status).toBe(200);
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE user_id = ?').bind(failed.userId).first()).state).toBe('written_off');
    const settled = await withTab('tab-del-settled', { customer: 'cus_del_settled', state: 'settled', cents: 80 });
    expect((await deleteAccount(settled.person)).response.status).toBe(200);
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE user_id = ?').bind(settled.userId).first()).state).toBe('settled');
  });

  it('holds the deletion back, changing nothing, while the tab is being charged', async () => {
    const calls = stubStripe();
    const { person, userId } = await withTab('tab-del-charging', { customer: 'cus_del_charging', state: 'charging' });
    const refused = await deleteAccount(person);
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toMatch(/being processed/i);
    expect(await env.DB.prepare('SELECT 1 FROM tab_cards WHERE user_id = ?').bind(userId).first()).toBeTruthy();
    expect((await env.DB.prepare('SELECT state FROM purchase_tabs WHERE user_id = ?').bind(userId).first()).state).toBe('charging');
    expect((await api('/auth/me', person.session())).body.user).not.toBeNull();
    expect(calls).toEqual([]);
  });

  it('still deletes the account when Stripe cannot be reached, and leaves one admin-log row naming the Customer', async () => {
    stubStripe({ failDelete: true });
    const { person, userId } = await withTab('tab-del-stripe-down', { customer: 'cus_del_down' });
    expect((await deleteAccount(person)).response.status).toBe(200);
    expect(await env.DB.prepare('SELECT 1 FROM tab_cards WHERE user_id = ?').bind(userId).first()).toBeNull();
    const row = await env.DB.prepare("SELECT admin_user_id, target_id, detail_json FROM admin_action_log WHERE action_type = 'tab_customer_delete_failed' AND target_id = 'cus_del_down'").first();
    expect(row.admin_user_id).toBeNull();
    expect(JSON.parse(row.detail_json)).toEqual({ customerId: 'cus_del_down' });
  });

  it('leaves an account with no saved card exactly as before, calling nothing at Stripe', async () => {
    const calls = stubStripe();
    const person = await signupBuilder('tab-del-none');
    expect((await deleteAccount(person)).response.status).toBe(200);
    expect(calls).toEqual([]);
  });
});
