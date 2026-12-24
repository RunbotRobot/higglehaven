// The public About page (public/about.html): readable without an account, says what higglehaven is and who runs it, and keeps to
// the rules for words a person reads (no internals, "lándlet" never "land", the company and never a person, no address).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import aboutHtml from '../public/about.html?raw';
import indexHtml from '../index.html?raw';
import helpSource from '../src/ui/helpLeaf.js?raw';
import creationSource from './lib/purchase-creation.js?raw';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const served = { ...env, ASSETS: { fetch: async () => new Response(aboutHtml, { status: 200, headers: { 'content-type': 'text/html' } }) } };

describe('GET /about with no account', () => {
  it('is served to a signed-out visitor, with and without the extension', async () => {
    for (const path of ['/about', '/about.html']) {
      const response = await worker.fetch(new Request(`https://higglehaven.test${path}`), served, { waitUntil() {} });
      expect(response.status, path).toBe(200);
      expect(await response.text()).toContain('Runbot LLC');
    }
  });
  it('is the one static file: it carries no script, no inline style and no call that needs a session', () => {
    expect(aboutHtml).not.toMatch(/<script/i);
    expect(aboutHtml).not.toMatch(/\sstyle=/i);
    expect(aboutHtml).not.toMatch(/\/api\//);
  });
});

describe('what the page says', () => {
  const text = aboutHtml.replace(/<[^>]+>/g, ' ').replace(/&aacute;/g, 'á').replace(/&rsquo;/g, '’').replace(/&amp;/g, '&');
  it('says what higglehaven is and who runs it, in the company\'s name', () => {
    expect(text).toContain('3D world for shopping');
    expect(text).toContain('Runbot LLC, a Washington limited liability company');
    expect(text).toContain('trade name of Runbot LLC');
    expect(text).toContain('for adults');
  });
  it('writes lándlet with its accent and never "land", "lánd", "plot" or "lot"', () => {
    expect(text).toContain('lándlet');
    expect(text).not.toMatch(/\b(land|lánd|plot|lot)\b/i);
  });
  it('has no internals, no person and no address', () => {
    expect(text).not.toMatch(/#\d{3,}|SPEC|API\.md|LEGAL_PAGES|issue|worker|D1|session/i);
    expect(text).not.toMatch(/James|\bDay\b|street|avenue|suite|@/i);
    expect(text).not.toMatch(/\b\d{5}\b/); // no postal code
  });
  it('does not name the payment processor before sign-up (#5101)', () => {
    expect(text).not.toMatch(/Stripe/i);
  });
  it('states the fee only as the code has it', () => {
    expect(creationSource).toContain('const PURCHASE_COMMISSION_RATE = 0.02');
    expect(text).toContain('2% of a sale');
  });
});

describe('where a visitor finds it', () => {
  it('is linked from the sign-in window a signed-out visitor meets, outside the sign-up form', () => {
    // #5646: the link follows the window's status line (so a refusal is read under the button, not below the link), still inside
    // the sign-in window and outside every form, and it is hidden with the signed-out forms.
    const windowHtml = indexHtml.slice(indexHtml.indexOf('id="auth-modal"'), indexHtml.indexOf('id="auth-about-link"') + 200);
    const afterStatus = windowHtml.slice(windowHtml.indexOf('id="auth-status"'));
    expect(afterStatus).toContain('href="/about"');
    expect(afterStatus).not.toContain('<form');
    // A later sibling of the signed-out forms: the stylesheet hides it when they are hidden (e2e/fake-stripe-card-step.test.mjs reads that).
    expect(indexHtml.indexOf('id="auth-logged-out"')).toBeLessThan(indexHtml.indexOf('id="auth-about-link"'));
  });
  it('opens in the same tab everywhere (#5101): the sign-in link, Help, and the way back', () => {
    const link = indexHtml.match(/<a [^>]*href="\/about"[^>]*>/)[0];
    expect(link).not.toContain('target=');
    expect(aboutHtml).not.toContain('target=');
    expect(helpSource).not.toMatch(/aboutLink\.target/);
  });
});
