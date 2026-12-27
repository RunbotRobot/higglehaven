// #5654: with D1's daily allowance spent every query fails; every way in answers the one plain 503, never a bare 500 or the provider's words.
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import worker from './index.js';

const SPENT = "Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";
const spentDb = { prepare: () => { throw new Error(SPENT); }, batch: async () => { throw new Error(SPENT); } };

async function call(path, init) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://example.test${path}`, init), { ...env, DB: spentDb }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe('a spent daily allowance on every way in (#5654)', () => {
  for (const [name, path, init] of [
    ['the world', '/api/instances?landletId=x', { headers: { cookie: 'hh_session=x' } }],
    ['sign-in', '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'password-12345' }) }],
    ['sign-up', '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'password-12345', username: 'abc', ageAttested: true }) }],
    ['who am I', '/api/auth/me', { headers: { cookie: 'hh_session=x' } }],
  ]) {
    it(`${name} answers 503 with the code and the moment it opens`, async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const response = await call(path, init);
      log.mockRestore();
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.code).toBe('daily_limit');
      expect(Date.parse(body.reopensAt)).toBeGreaterThan(Date.now());
      expect(response.headers.get('x-daily-limit-reopens')).toBe(body.reopensAt);
      expect(JSON.stringify(body)).not.toMatch(/D1|upgrade|paid plan/i);
    });
  }
});
