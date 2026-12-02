// #4983: the Terms and Privacy drafts are admin-only until the owner switches them on, and the page text stays true to the constants it names.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { signupBuilder, signupAdmin } from './test-helpers.js';
import { handleLegalPage, handleLegalConfig } from './lib/legal-pages.js';
import { ADDRESS_KEPT_AFTER_SHIPPING_DAYS } from './lib/shipping-address.js';
import { THREAD_KEPT_MS } from './lib/assistant-chat.js';
import { NCMEC_EVIDENCE_RETENTION_MS } from './lib/ncmec-evidence.js';
import privacyHtml from '../public/privacy.html?raw';
import termsHtml from '../public/terms.html?raw';
import legalCss from '../public/legal.css?raw';

let admin;
let person;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  admin = await signupAdmin('legal-admin');
  person = await signupBuilder('legal-person');
});

const assets = { fetch: async () => new Response('the page', { status: 200 }) };
const ask = async (path, who, flag) => {
  const url = new URL(`https://higglehaven.test${path}`);
  const e = { ...env, ASSETS: assets, LEGAL_PAGES_PUBLIC: flag };
  return handleLegalPage(new Request(url, who ? who.session() : {}), e, url);
};

describe('the legal pages gate', () => {
  it('shows a signed-out caller and an ordinary person a plain 404, and an admin the page', async () => {
    for (const path of ['/terms', '/terms.html', '/privacy', '/privacy.html']) {
      expect((await ask(path)).status, `signed out ${path}`).toBe(404);
      expect((await ask(path, person)).status, `person ${path}`).toBe(404);
      expect((await ask(path, admin)).status, `admin ${path}`).toBe(200);
    }
  });
  it('shows everyone the page once the owner has switched it on, and only then', async () => {
    expect((await ask('/privacy', undefined, 'true')).status).toBe(200);
    expect((await ask('/privacy', undefined, 'yes')).status).toBe(404);
  });
  it('leaves every other path alone', async () => {
    for (const path of ['/', '/terms-of-trade', '/api/privacy', '/privacy/x']) expect(await ask(path), path).toBeNull();
  });
  it('says through /api/legal-config whether links may be drawn', async () => {
    expect(await (handleLegalConfig({})).json()).toEqual({ public: false });
    expect(await (handleLegalConfig({ LEGAL_PAGES_PUBLIC: 'true' })).json()).toEqual({ public: true });
  });
});

describe('the Privacy page says what the code does', () => {
  it('names the retention terms the code uses', () => {
    expect(ADDRESS_KEPT_AFTER_SHIPPING_DAYS).toBe(180);
    expect(privacyHtml).toContain('180 days after the order ships');
    expect(THREAD_KEPT_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(privacyHtml).toContain('30 days after its last message');
    expect(NCMEC_EVIDENCE_RETENTION_MS).toBe(365 * 24 * 60 * 60 * 1000);
    expect(privacyHtml).toContain('for one year');
  });
  it('is linked from the Terms, and both link back to the world', () => {
    expect(termsHtml).toContain('href="/privacy"');
    expect(privacyHtml).toContain('href="/"');
  });
});

describe('the legal pages at doubled text (walked at 320 wide, 200% text, #4983)', () => {
  it('keeps the wordmark inside the card and the card padding in pixels, so the page never scrolls sideways', () => {
    expect(legalCss).toMatch(/\.wordmark \{[^}]*max-width: 100%/);
    expect(legalCss).toMatch(/main \{[^}]*padding: 28px 20px 32px/);
  });
});
