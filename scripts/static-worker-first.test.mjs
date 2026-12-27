// #5660 (part of #5654): wrangler.jsonc's `run_worker_first` sends every request through the Worker (the adult gate, the admin files' gate,
// the pages that follow a switch, the 404 page, the security headers) EXCEPT the paths it names with a "!": a request for those is served
// by the assets service and is not one of the free plan's 100,000 Worker requests a day. A path may leave the Worker only if nothing there
// is gated and the headers the Worker would have added are set by public/_headers instead. This pins both halves so a later edit of either
// file cannot quietly drop a header, put a gated path outside the Worker, or leave the Worker for something it was never meant to.
import { describe, it, expect } from 'vitest';
import wranglerText from '../wrangler.jsonc?raw';
import headersText from '../public/_headers?raw';
import { SECURITY_HEADERS } from '../worker/index.js';

const wrangler = JSON.parse(wranglerText.replace(/^\s*\/\/.*$/gm, ''));
const patterns = wrangler.assets.run_worker_first;
const skipped = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1));

function parseHeaders(source) {
  const rules = [];
  let current = null;
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { current = { path: line.trim(), headers: {} }; rules.push(current); continue; }
    const at = line.indexOf(':');
    current.headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return rules;
}
const rules = parseHeaders(headersText);

// Everything the Worker serves behind a check, or by a rule of its own, must stay on the Worker.
const MUST_STAY_ON_THE_WORKER = [
  '/', '/index.html', '/api/auth/me', '/uploads/models/x.glb', '/admin/dashboard', '/admin-dashboard.html', '/admin-dashboard-0.js', '/admin-control-room.js',
  '/admin-action-log.css', '/about', '/about.html', '/terms', '/terms.html', '/privacy', '/privacy.html', '/not-found.html', '/viewport-refresh.js', '/bud-switch.js',
  '/manifest.webmanifest', '/wordmark.png', '/__access/login', '/does-not-exist',
];
const covers = (pattern, path) => (pattern.endsWith('/*') ? path.startsWith(pattern.slice(0, -1)) : pattern === path);

describe('wrangler.jsonc run_worker_first (#5660)', () => {
  it('is a list that starts with everything and names its exceptions', () => {
    expect(Array.isArray(patterns)).toBe(true);
    expect(patterns[0]).toBe('/*');
    for (const pattern of patterns.slice(1)) expect(pattern.startsWith('!')).toBe(true);
  });

  it('leaves only the hashed build files and the built-in models off the Worker', () => {
    expect([...skipped].sort()).toEqual(['/assets/*', '/models/*']);
  });

  it('leaves no gated, switched or dynamic path off the Worker', () => {
    for (const path of MUST_STAY_ON_THE_WORKER) {
      expect(skipped.filter((pattern) => covers(pattern, path)), path).toEqual([]);
    }
  });

  it('gives every path that skips the Worker the Worker\'s four security headers, with the same values, in public/_headers', () => {
    for (const pattern of skipped) {
      const rule = rules.find((r) => r.path === pattern);
      expect(rule, pattern).toBeTruthy();
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(rule.headers[name], `${pattern} ${name}`).toBe(value);
    }
  });

  it('does not set a Content-Security-Policy from _headers: documents stay on the Worker, which sets it', () => {
    for (const rule of rules) expect(Object.keys(rule.headers)).not.toContain('content-security-policy');
  });
});
