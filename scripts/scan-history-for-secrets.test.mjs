// #5290: the history scan names the pattern and never the value, and finds what it is for. Every sample is assembled from pieces
// at run time so this file holds no secret-shaped string itself (the scan would flag it).
import { describe, expect, it } from 'vitest';
import { scanLine, PATTERNS } from './secret-patterns-lib.mjs';

const names = (text) => scanLine(text).map((hit) => hit.name);
const filler = (n, ch = 'a') => ch.repeat(n);

describe('scripts/scan-history-for-secrets.mjs', () => {
  it('finds each kind of secret it names, from a sample built here', () => {
    expect(names(`key = ${'sk_' + 'live_'}${filler(24)}`)).toContain('stripe_live_secret');
    expect(names(`${'whsec' + '_'}${filler(30)}`)).toContain('stripe_webhook_secret');
    expect(names(`${'AK' + 'IA'}${filler(16, 'A')}`)).toContain('aws_access_key');
    expect(names(`${'-----BEGIN ' + 'RSA PRIVATE KEY-----'}`)).toContain('private_key_block');
    expect(names(`${'gh' + 'p_'}${filler(40)}`)).toContain('github_token');
    expect(names(`${'ey' + 'J'}${filler(12)}.${'ey' + 'J'}${filler(12)}.${filler(12)}`)).toContain('jwt');
    expect(names(`CLOUDFLARE_API_TOKEN=${filler(40)}`)).toContain('cloudflare_token_assignment');
    expect(names(`const password = '${filler(24)}';`)).toContain('named_secret_assignment');
    expect(names(`${'post' + 'gres'}://user:${filler(10)}@host/db`)).toContain('url_with_credentials');
  });
  it('leaves ordinary code, the names of variables and short or templated values alone', () => {
    expect(scanLine('const total = items.map((item) => item.price).reduce((a, b) => a + b, 0);')).toEqual([]);
    expect(scanLine("{ id: 'stripe', secret: 'STRIPE_WEBHOOK_SECRET', inUse: (env) => !!env.STRIPE_SECRET_KEY },")).toEqual([]);
    expect(scanLine("const password = 'short';")).toEqual([]);
    expect(scanLine('const password = `${prefix}-${stamp}`;')).toEqual([]);
    expect(scanLine(filler(5000) + ' password = "x"')).toEqual([]);
  });
  it('reports a name and a length and never the text it matched', () => {
    const value = `${filler(12, 'Z')}${filler(12, 'q')}`;
    const hits = scanLine(`const apiKey = '${value}';`);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(Object.keys(hit).sort()).toEqual(['length', 'name']);
      expect(JSON.stringify(hit)).not.toContain(value);
    }
    expect(Object.keys(PATTERNS).length).toBeGreaterThan(15);
  });
});
