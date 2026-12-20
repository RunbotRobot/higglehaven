// #5401: sign-up verification mail has its own daily ceiling so it cannot use up the mail provider's 100 a day that password
// resets and signed-in resends share. Over it the account is still created; resending from inside still sends.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { SIGNUP_MAIL_PER_DAY } from './lib/auth-routes.js';
import { api } from './test-helpers.js';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

const signup = (n) => api('/auth/signup', {
  method: 'POST',
  headers: { 'cf-connecting-ip': `203.0.113.${n % 250}`, 'content-type': 'application/json' },
  body: JSON.stringify({ email: `ceiling-${n}-${crypto.randomUUID().slice(0, 6)}@example.com`, password: 'a fine long password here', username: `ceil${n}x${crypto.randomUUID().slice(0, 5)}`, ageAttested: true }),
});

describe('sign-up mail ceiling (#5401)', () => {
  it('still creates the account past the ceiling, sends no more verification mail, and resend is counted too', async () => {
    const originalFetch = globalThis.fetch;
    let sent = 0;
    env.RESEND_API_KEY = 'test-resend-api-key';
    globalThis.fetch = async (input, ...rest) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://api.resend.com/emails') { sent += 1; return new Response('{}', { status: 200 }); }
      return originalFetch(input, ...rest);
    };
    try {
      await env.DB.prepare('DELETE FROM signup_mail_sends').run();
      await env.DB.prepare('INSERT INTO signup_mail_sends (sent_at) SELECT ? FROM (SELECT 1) WHERE 1').bind(Date.now()).run();
      for (let i = 1; i < SIGNUP_MAIL_PER_DAY; i++) await env.DB.prepare('INSERT INTO signup_mail_sends (sent_at) VALUES (?)').bind(Date.now()).run();
      const over = await signup(1);
      expect(over.response.status).toBe(201);
      expect(over.body.verificationEmailSent).toBe(false);
      expect(over.body.verificationMailHeldBack).toBe(true); // the ceiling, not a failed send, so the page can say so
      expect(sent).toBe(0);
      const cookie = over.response.headers.get('set-cookie').split(';')[0];
      const resend = await api('/auth/resend-verification', { method: 'POST', headers: { cookie } });
      // The ceiling counts every route that mails a typed address, so resend cannot walk round it.
      expect(resend.response.status).toBe(200);
      expect(resend.body.verificationEmailSent).toBe(false);
      expect(resend.body.verificationMailHeldBack).toBe(true);
      expect(sent).toBe(0);
      // A day later the ceiling has lifted.
      await env.DB.prepare('UPDATE signup_mail_sends SET sent_at = ?').bind(Date.now() - 25 * 60 * 60 * 1000).run();
      const later = await signup(2);
      expect(later.body.verificationEmailSent).toBe(true);
      expect(later.body.verificationMailHeldBack).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
      env.RESEND_API_KEY = undefined;
    }
  });
});
