// #5401: a reset request is limited per connection AND address; a second limit counts the connection alone,
// so one connection cannot ask for resets for any number of different addresses.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX } from './lib/auth-routes.js';
import { api } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const ask = (n, ip) => api('/auth/request-password-reset', {
  method: 'POST',
  headers: { 'cf-connecting-ip': ip, 'content-type': 'application/json' },
  body: JSON.stringify({ email: `nobody-${n}-${crypto.randomUUID().slice(0, 6)}@example.com` }),
});

describe('password-reset limit per connection (#5401)', () => {
  it('answers the next different address with the limit and when it lifts', async () => {
    const ip = `203.0.113.${40 + Math.floor(Math.random() * 100)}`;
    for (let n = 0; n < PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX; n++) {
      expect((await ask(n, ip)).response.status).toBe(200);
    }
    const refused = await ask(PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX, ip);
    expect(refused.response.status).toBe(429);
    expect(refused.body.limit).toBe(PASSWORD_RESET_CONNECTION_RATE_LIMIT_MAX);
    expect(refused.body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('does not count another connection', async () => {
    const other = `198.51.100.${40 + Math.floor(Math.random() * 100)}`;
    expect((await ask(1, other)).response.status).toBe(200);
  });
});
