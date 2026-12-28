// #5143 (part of #5126): the About page and the Terms say what a sale costs and what a refund returns, and both change the
// moment the payment switch does. The pages carry both wordings and the Worker sends the one in force
// (worker/lib/payment-choice-pages.js), so the switch is one variable and no page can be left saying the old thing.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from './index.js';
import aboutHtml from '../public/about.html?raw';
import termsHtml from '../public/terms.html?raw';
import privacyHtml from '../public/privacy.html?raw';
import indexHtml from '../index.html?raw';
import { REFUND_NOTE, REFUND_NOTE_PAYMENT_CHOICE } from '../shared/payment-copy.js';
import { commissionShareLine } from '../shared/payment-copy.js';
import { LIVE_COMMISSION, THREE_SHARE_COMMISSION, commissionRatesFor } from './lib/purchase-creation.js';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const FILES = { about: aboutHtml, terms: termsHtml, privacy: privacyHtml };
// The assets binding as the Worker meets it: the page for its path, with the headers a static file carries. Every request
// it is sent is kept.
function assets() {
  const asked = [];
  return {
    asked,
    fetch: async (request) => {
      asked.push(request);
      const name = new URL(request.url).pathname.replace(/^\//, '').replace(/\.html$/, '');
      if (request.headers.get('if-none-match')) return new Response(null, { status: 304, headers: { etag: '"file-1"' } });
      return new Response(FILES[name] ?? 'nothing', { status: FILES[name] ? 200 : 404, headers: { 'content-type': 'text/html; charset=utf-8', etag: '"file-1"', 'cache-control': 'public, max-age=0, must-revalidate' } });
    },
  };
}
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&aacute;/g, 'á').replace(/&rsquo;/g, '’').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
async function page(path, switchValue, headers = {}) {
  const bound = assets();
  const response = await worker.fetch(new Request(`https://higglehaven.test${path}`, { headers }),
    { ...env, ASSETS: bound, LEGAL_PAGES_PUBLIC: 'true', PAYMENT_CHOICE_ENABLED: switchValue }, { waitUntil() {} });
  return { response, html: await response.text(), asked: bound.asked };
}

describe('the About page says what is kept from a sale, as the switch has it', () => {
  it('with the switch off, says what is charged today and nothing of the three shares', async () => {
    for (const value of [undefined, 'false', 'yes']) {
      const { response, html } = await page('/about', value);
      expect(response.status).toBe(200);
      const text = plain(html);
      expect(LIVE_COMMISSION.commissionRate).toBe(0.02);
      expect(commissionRatesFor({ PAYMENT_CHOICE_ENABLED: value })).toBe(LIVE_COMMISSION);
      expect(text).toContain('higglehaven’s fee is 2% of a sale, and half of it goes to the builder whose lándlet the sale came from.');
      expect(text).not.toMatch(/3%|three equal|by bank/);
    }
  });

  it('with the switch on, tells the three equal shares in the checkout\'s own sentence, and the 2% is gone', async () => {
    const { response, html } = await page('/about', 'true');
    expect(response.status).toBe(200);
    const text = plain(html);
    const percent = Math.round(THREE_SHARE_COMMISSION.commissionRate * 100);
    expect(commissionRatesFor({ PAYMENT_CHOICE_ENABLED: 'true' })).toBe(THREE_SHARE_COMMISSION);
    expect(text).toContain(commissionShareLine(percent)); // "Out of each sale, 3% goes to three equal partners: ..."
    // #5816: worded so that it is true whether the bank saves the card companies' whole charge (today) or the part of it a card adds (the price model).
    expect(text).toContain('Every product has one price. Paying by bank costs less than paying by card, because a card payment carries the card companies’ charge and a bank payment does not.');
    expect(text).not.toMatch(/2%|half of it|fee/);
  });

  it('sends neither the marker nor a hidden paragraph, in either state', async () => {
    for (const value of ['false', 'true']) {
      for (const path of ['/about', '/terms']) {
        const { html } = await page(path, value);
        expect(html, `${path} ${value}`).not.toMatch(/data-payment-choice|<[^>]*\shidden[\s>=]/); // the attribute, not the word in the Terms' own prose
      }
    }
  });
});

describe('the Terms say what a refund returns, as the switch has it', () => {
  it('with the switch off, read as the owner approved them', async () => {
    const text = plain((await page('/terms', 'false')).html);
    expect(text).toContain('The price you see is the price you pay. Shipping, when a product ships, is already inside it. A refund returns 99% of what you were charged.');
    expect(text).not.toMatch(/by bank|card companies/);
  });
  it('with the switch on, say the one price, the bank\'s lower cost and that the card companies\' charge is not returned', async () => {
    const text = plain((await page('/terms', 'true')).html);
    expect(text).toContain('Every product has one price, and shipping, when a product ships, is already inside it. That price is what you pay by card.');
    // #5795: under the price model the saving is the part of the card companies' charge a card adds (70 cents of their 90 on $20.00 by bank),
    // so the Terms say that; this clause changes in the same pull request that switches the model on, which is the owner's to merge.
    expect(text).toContain('Paying by bank costs less, by the part of the card companies’ charge that a card adds to the payment.');
    expect(text).toContain('A refund returns 99% of what the same purchase costs by bank. If you paid by card, what the card companies charged on the payment is not returned.');
    expect(text).not.toContain('99% of what you were charged');
    expect(text).not.toMatch(/\bfee\b|favou?r|discount/i);
  });
});

describe('a browser\'s kept copy cannot outlive the switch', () => {
  it('asks for the file without the browser\'s conditions and sends no ETag, so the page is never confirmed as unchanged', async () => {
    const { response, html, asked } = await page('/about', 'true', { 'if-none-match': '"file-1"', 'if-modified-since': 'Mon, 01 Dec 2026 00:00:00 GMT' });
    expect(asked).toHaveLength(1);
    expect(asked[0].headers.get('if-none-match')).toBeNull();
    expect(asked[0].headers.get('if-modified-since')).toBeNull();
    expect(response.status).toBe(200);
    expect(plain(html)).toContain('three equal partners');
    expect(response.headers.get('etag')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('content-type')).toContain('text/html');
  });
  it('leaves the Privacy page, which says nothing the switch changes, to the file as it is', async () => {
    const { response } = await page('/privacy', 'true', { 'if-none-match': '"file-1"' });
    expect(response.status).toBe(304);
  });
});

// The guard: outside a paragraph marked for one state of the switch, neither page states the share kept from a sale or what
// a refund returns. A sentence added later that says "2%" or "99% of what you were charged" in the open fails here, because
// it would be sent in both states and be wrong in one.
describe('no figure the switch changes is written outside a marked paragraph', () => {
  const unmarked = (html) => plain(html.replace(/<(\w+)[^>]*\sdata-payment-choice="(?:on|off)"[^>]*>[\s\S]*?<\/\1>/g, ' '));
  it('in the About page and the Terms', () => {
    for (const [name, html] of [['about', aboutHtml], ['terms', termsHtml]]) {
      const text = unmarked(html);
      expect(text, name).not.toMatch(/\b[23]%|\b9[79]%|half of it|three equal|card companies|by bank/);
    }
  });
  it('and every marked paragraph is for a state, with the "on" ones hidden in the file', () => {
    for (const html of [aboutHtml, termsHtml]) {
      const marks = [...html.matchAll(/<p\s([^>]*data-payment-choice="(on|off)"[^>]*)>/g)];
      expect(marks.length).toBeGreaterThanOrEqual(2);
      expect(marks.some((m) => m[2] === 'off')).toBe(true);
      for (const mark of marks) expect(/\shidden\b/.test(` ${mark[1]}`), mark[0]).toBe(mark[2] === 'on');
      expect([...html.matchAll(/data-payment-choice=/g)].length).toBe(marks.length); // none on anything but a <p>
    }
  });
});

// The app itself (index.html): the Refund policy window carries both wordings and the page shows the one in force
// (src/shop/productCheckout.js, from GET /api/basket-config); the payment sheet's line is empty in the file and filled from
// shared/payment-copy.js. So nothing in the file states what a refund returns outside a marked paragraph.
describe('the app says what a refund returns only in wording marked for a state of the switch', () => {
  const unmarked = (html) => plain(html.replace(/<(\w+)[^>]*\sdata-payment-choice="(?:on|off)"[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' '));
  const policy = indexHtml.slice(indexHtml.indexOf('id="refund-policy-modal"'), indexHtml.indexOf('id="checkout-modal"'));
  it('the Refund policy window has one paragraph for each state, the "on" one hidden in the file', () => {
    const marks = [...policy.matchAll(/<p\s([^>]*data-payment-choice="(on|off)"[^>]*)>([\s\S]*?)<\/p>/g)];
    expect(marks.map((m) => m[2]).sort()).toEqual(['off', 'on']);
    for (const mark of marks) expect(/\shidden\b/.test(` ${mark[1]}`), mark[2]).toBe(mark[2] === 'on');
    const text = Object.fromEntries(marks.map((m) => [m[2], m[3].replace(/\s+/g, ' ').trim()]));
    expect(text.off).toBe("When you return a purchase, you'll get back 99% of what you paid — not the full 100%.");
    expect(text.on).toBe('When you return a purchase, you get back 99% of what it costs by bank, not the full 100%. If you paid by card, what the card companies charged on the payment is not returned either: they keep it whether or not the purchase is returned.');
    expect(text.on).not.toMatch(/\bfee\b|favou?r|discount|\$/i);
    expect(policy).toMatch(/<p id="refund-policy-not-loaded" hidden><\/p>/);
  });
  it('the payment sheet\'s refund line is empty in the file and its two wordings are the shared ones', () => {
    expect(indexHtml).toMatch(/<p id="checkout-refund-note" hidden><\/p>/);
    expect(REFUND_NOTE).toBe('Refunds return 99% of the price.');
    expect(REFUND_NOTE_PAYMENT_CHOICE).toContain('99% of what this costs by bank');
  });
  it('and nowhere else in the file is a figure the switch changes', () => {
    const text = unmarked(indexHtml);
    expect(text).not.toMatch(/99% of (what you paid|what you were charged|the price|what it costs)|Refunds return 99%|card companies|\b[23]% of a sale/);
  });
});
