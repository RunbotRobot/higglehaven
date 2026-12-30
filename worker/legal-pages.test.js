// #4983: the Terms and Privacy drafts are admin-only until the owner switches them on, and the page text stays true to the constants it names.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { signupBuilder, signupAdmin } from './test-helpers.js';
import { handleLegalPage, handleLegalConfig } from './lib/legal-pages.js';
import { ADDRESS_KEPT_AFTER_SHIPPING_DAYS } from './lib/shipping-address.js';
import { THREAD_KEPT_MS } from './lib/assistant-chat.js';
import { NCMEC_EVIDENCE_RETENTION_MS } from './lib/ncmec-evidence.js';
import { STRIKE_LADDER_TEMPORARY_GRACE_DAYS, STRIKE_LADDER_PERMANENT_GRACE_DAYS } from './lib/reputation.js';
import { PROHIBITED_CATEGORIES, assertNotProhibitedContent } from './lib/prohibited-content.js';
import privacyHtml from '../public/privacy.html?raw';
import termsHtml from '../public/terms.html?raw';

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
    // #4983: deleting an account does NOT clear the address copy on an order that is not refunded (account-deletion.test.js pins the
    // code: refunded clears, shipped and still-to-ship keep it until the sweep's term). The page must not say otherwise.
    expect(privacyHtml).toContain('Deleting your account does not remove it from an order that has not been refunded');
    expect(privacyHtml).not.toMatch(/not at all once the order is refunded or your account is deleted/);
    expect(privacyHtml).toContain('Your saved addresses are deleted with the account');
    expect(privacyHtml).toContain('A bug report you sent keeps only what you wrote in it'); // #4266: cascadeDeleteAccount detaches the report and deletes its screenshot
    expect(THREAD_KEPT_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(privacyHtml).toContain('30 days after its last message');
    expect(NCMEC_EVIDENCE_RETENTION_MS).toBe(365 * 24 * 60 * 60 * 1000);
    expect(privacyHtml).toContain('for one year');
    expect(privacyHtml).toContain('The download is one file'); // #4983: what the export holds, read from docs/API.md's export-data
    expect(privacyHtml).toContain('Deleting your account'); // #4983: what a deletion does and when it is refused, read from cascadeDeleteAccount
  });
  it('says what a block does and what a suspension does, with the terms the code uses (#4983)', () => {
    expect(STRIKE_LADDER_TEMPORARY_GRACE_DAYS).toBe(7); // reputation.js's strike ladder: warning, then 7 days, then removal
    expect(STRIKE_LADDER_PERMANENT_GRACE_DAYS).toBe(365);
    expect(termsHtml).toContain('suspends the account for 7 days');
    expect(termsHtml).toContain('suspends the account at once'); // #4983: owner could not read "starts the removal after a waiting period"; 365 days is the grace above
    expect(termsHtml).toContain('reinstated on appeal during the following year');
    expect(termsHtml).not.toContain('waiting period of one year');
    expect(termsHtml).toContain('If an account is suspended');
    expect(termsHtml).toContain('they are not told'); // "A block is silent" (#3124)
    expect(privacyHtml).toContain('do not appear to them in the world or in chat');
    expect(privacyHtml).toContain('part of the download');
  });
  it('names the operator and says what an order keeps after a deletion, no more than the code does (#4983)', () => {
    for (const html of [termsHtml, privacyHtml]) {
      expect(html).toContain('Runbot LLC, 522 West Riverside Avenue, Ste N, Spokane, WA 99201');
      expect(html).not.toMatch(/to be confirmed by the owner|\[Operator/);
    }
    expect(termsHtml).toContain('laws of the State of Washington');
    // cascadeDeleteAccount keeps the order rows (buyer_user_id on a placeholder user, buyer_label = deleted-xxxx, product and shop names) and nothing
    // deletes them at a term, so the page says "at least seven years" and never promises a purge.
    expect(privacyHtml).toContain('are kept for at least seven years because tax law requires it');
    // #5117: an order also keeps the country and state or region it was sent to (migration 0279) after its address is cleared, and the page says so.
    expect(privacyHtml).toContain('the country and state or region it was sent to');
    expect(privacyHtml).not.toMatch(/deleted after seven years|removed after seven years/);
  });
  it('is linked from the Terms, and both link back to the world', () => {
    expect(termsHtml).toContain('href="/privacy"');
    expect(privacyHtml).toContain('href="/"');
  });
});

describe('the Terms list what may not be sold (#6030)', () => {
  it('names every category the listing check enforces, under an anchor Add a product links to', () => {
    expect(termsHtml).toContain('id="products-not-allowed"');
    for (const category of PROHIBITED_CATEGORIES) {
      expect(termsHtml, category.label).toContain(`<li>${category.label}</li>`);
      // and the check really refuses what the page says (the first phrase of each category stands for it)
      expect(() => assertNotProhibitedContent({ name: `a ${category.phrases[0]} set` })).toThrow();
    }
  });
});
