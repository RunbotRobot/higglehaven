// #4983: emails carry a Terms and Privacy footer only while the owner's LEGAL_PAGES_PUBLIC switch is on.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { sendEmail } from './index.js';

async function sendOne(extra) {
  const originalFetch = globalThis.fetch;
  let body = null;
  globalThis.fetch = async (input, init, ...rest) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://api.resend.com/emails') {
      body = JSON.parse(init.body);
      return new Response('{}', { status: 200 });
    }
    return originalFetch(input, init, ...rest);
  };
  const testEnv = { ...env, RESEND_API_KEY: 'k', APP_BASE_URL: 'https://example.test', ...extra };
  try {
    await sendEmail(testEnv, { to: 'a@example.com', subject: 's', html: '<p>hi</p>', text: 'hi' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return body;
}

describe('email legal footer', () => {
  it('adds nothing while the pages are not public', async () => {
    const body = await sendOne({ LEGAL_PAGES_PUBLIC: undefined });
    expect(body.html).toBe('<p>hi</p>');
    expect(body.text).toBe('hi');
  });

  it('links Terms and Privacy once the pages are public', async () => {
    const body = await sendOne({ LEGAL_PAGES_PUBLIC: 'true' });
    expect(body.html).toContain('href="https://example.test/terms"');
    expect(body.html).toContain('href="https://example.test/privacy"');
    expect(body.text).toContain('https://example.test/terms');
    expect(body.text).toContain('https://example.test/privacy');
  });
});
