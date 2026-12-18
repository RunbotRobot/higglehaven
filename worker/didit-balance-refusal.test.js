// #5257: when the ID-check provider refuses because its balance is used up, a person gets its own plain sentence (never
// "try again", never the provider's words), the reservation is released, and the admin log hears of it once a day.
import { applyD1Migrations, env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diditRefusedForBalance } from './lib/didit.js';
import { api, signupBuilder } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  env.DIDIT_API_KEY = 'test-key';
  env.DIDIT_WORKFLOW_ID = 'test-workflow';
});
afterAll(() => {
  env.DIDIT_API_KEY = undefined;
  env.DIDIT_WORKFLOW_ID = undefined;
});

describe('diditRefusedForBalance', () => {
  it('reads a 402, or the provider talking about credit or balance, and nothing else', () => {
    expect(diditRefusedForBalance(402, null)).toBe(true);
    expect(diditRefusedForBalance(403, 'Insufficient balance. Top up to continue')).toBe(true);
    expect(diditRefusedForBalance(400, 'Not enough credits')).toBe(true);
    expect(diditRefusedForBalance(400, 'workflow_id is invalid')).toBe(false);
    expect(diditRefusedForBalance(500, null)).toBe(false);
  });
});

describe('starting an ID check with an empty provider balance', () => {
  it('answers verification_provider_balance without the provider words, frees the reservation and logs once', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (!url.startsWith('https://verification.didit.me/')) return originalFetch(input, init);
      calls += 1;
      return new Response(JSON.stringify({ message: 'Insufficient balance, top up your account' }), { status: 403 });
    };
    try {
      const first = await signupBuilder('didit-balance-a');
      const second = await signupBuilder('didit-balance-b');
      for (const person of [first, second]) {
        const result = await api('/auth/didit-verification-session', person.session({ method: 'POST' }));
        expect(result.response.status).toBe(503);
        expect(result.body.code).toBe('verification_provider_balance');
        expect(JSON.stringify(result.body)).not.toMatch(/Insufficient|top up/i);
              }
      expect(calls).toBe(2);
      // Nothing is left reserved, so trying again later is not blocked.
      expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM didit_verification_sessions').first('n')).toBe(0);
      const logged = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_action_log WHERE action_type = 'didit_balance_refused'").first('n');
      expect(logged).toBe(1);
    } finally { globalThis.fetch = originalFetch; }
  });
});
