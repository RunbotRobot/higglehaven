// #5654, corrected 2026-12-28: the account is on the PAID Workers plan (monthly allowances, no daily cut-off for D1 or Workers; the
// sources are quoted on #5654). So what this file handles can no longer happen while the account stays on that plan: it is kept as
// a dormant guard for a lapse back to the free plan, and fires only on the free plan's own D1 sentence or, for the request limit, a
// non-JSON 429 on /api/. It does NOT cover the Workers spend limit ($15 a month, set by the owner): when that blocks usage Cloudflare
// rejects invocations before our code runs ("error 1103" for HTTP visitors, status code not documented), so nothing here can say
// anything then; static files under /assets and /models still load. See "What a visitor meets when the spend limit blocks" on #5654.
// Original note: what a person reads when the free plan's daily allowance is spent. D1 on the Workers Free plan fails every query once
// the account has read or written its day's rows ("Your account has exceeded D1's free tier daily row read limit. Upgrade to a
// paid plan or wait until tomorrow (midnight UTC) to continue."), and until now the person met a provider's sentence or a bare
// "Internal server error" (see "A provider's words never reach a person" and "A message that limits or refuses an action states
// the limit and when it lifts"). The Worker maps that one error to a 503 with the code below and the moment the allowance
// resets; the page says it in the person's own time. The moment comes from the server, never a second copy of the rule here.
export const DAILY_LIMIT_CODE = 'daily_limit';
export const DAILY_LIMIT_HEADER = 'x-daily-limit-reopens';

const DAILY_LIMIT_PATTERN = /exceeded D1's free tier daily row (?:read|write) limit/i;

export function isDailyLimitMessage(message) {
  return typeof message === 'string' && DAILY_LIMIT_PATTERN.test(message);
}

// The allowance resets at 00:00 UTC; this is the next one after `now`.
export function nextMidnightUtc(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

// The reader's own clock time for that moment ("4:00 PM"), or '' for a value that is not a real moment.
export function reopensAtText(reopensAt, locale) {
  const date = new Date(reopensAt);
  if (!reopensAt || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

// `now` is a parameter so a test can fix it. Past the moment it still reads true: the person may be holding an old answer.
export function dailyLimitMessage(reopensAt, { now = new Date(), locale } = {}) {
  const time = reopensAtText(reopensAt, locale);
  if (!time) return 'higglehaven is full for today. Everything already saved is safe. It opens again tomorrow.';
  const day = new Date(reopensAt).toDateString() === now.toDateString() ? 'today' : 'tomorrow';
  return `higglehaven is full for today. Everything already saved is safe. It opens again ${day} at ${time}.`;
}

// #5660 (the free plan only; on the paid plan there is no daily request limit): the day's 100,000 Worker requests is a limit Cloudflare answers itself, before any of our code runs: a 429 on an /api/ call
// whose body is a page and not our JSON (our own 429s, the rate limits, are JSON with their numbers). Read as the same state: the next
// midnight UTC. Returns that moment as an ISO string, or null when the response is anything else.
export function spentRequestsReopensAt(response, now = new Date()) {
  if (!response || response.status !== 429) return null;
  const type = response.headers?.get?.('content-type') ?? '';
  if (/json/i.test(type)) return null;
  try {
    if (!new URL(response.url, 'https://x.invalid').pathname.startsWith('/api/')) return null;
  } catch {
    return null;
  }
  return nextMidnightUtc(now).toISOString();
}
