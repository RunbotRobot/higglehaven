// #5654: the Worker's half of shared/daily-limit.js: turn D1's spent-allowance error into one plain 503 on every way in.
import { HttpError, json } from './http.js';
import { errorMessages } from './validation.js';
// #5654: dormant on the paid Workers plan (no daily D1 or Workers cut-off; see shared/daily-limit.js). Kept for a lapse to the free plan.
import { DAILY_LIMIT_CODE, DAILY_LIMIT_HEADER, isDailyLimitMessage, nextMidnightUtc } from '../../shared/daily-limit.js';

export function isDailyLimitError(error) {
  return isDailyLimitMessage(errorMessages(error));
}

// Our sentence, never Cloudflare's. `retryAfterSeconds` is what a client or a crawler may wait; `reopensAt` is what the page shows.
export function dailyLimitHttpError(now = new Date()) {
  const reopensAt = nextMidnightUtc(now);
  return new HttpError('higglehaven is full for today. It opens again at midnight UTC.', 503, {
    code: DAILY_LIMIT_CODE,
    reopensAt: reopensAt.toISOString(),
    retryAfterSeconds: Math.max(60, Math.ceil((reopensAt.getTime() - now.getTime()) / 1000)),
  });
}

// The response itself: the body carries the code and the moment; the header lets the page read the moment without opening the body.
export function dailyLimitResponse(now = new Date()) {
  const error = dailyLimitHttpError(now);
  return json({ error: error.message, ...error.extra }, error.status, {
    [DAILY_LIMIT_HEADER]: error.extra.reopensAt,
    'retry-after': String(error.extra.retryAfterSeconds),
  });
}

// #5654 item 3 (the part that needs no new credential): the operator is told the first time the day's allowance is found spent,
// not by a person. It cannot be told "70% used": the Worker has no figure for what the day has used (that is Cloudflare's own analytics,
// which needs a token the owner would enter), so this says the day has closed, within a minute of the first refused call.
// D1 is what failed, so nothing here reads it: the address is OPS_ALERT_EMAIL (the same optional secret as the migration-drift alert) and "once a
// day" is a marker in the edge cache, per data centre (a second email on a second data centre is acceptable; a missed one is not). Best effort.
export async function reportDailyLimit(env, now = new Date(), send) {
  try {
    if (!env.OPS_ALERT_EMAIL) return false;
    const key = new Request(`https://daily-limit.invalid/${now.toISOString().slice(0, 10)}`);
    if (await caches.default.match(key)) return false;
    await caches.default.put(key, new Response('1', { headers: { 'cache-control': 'max-age=86400' } }));
    const sendIt = send ?? (await import('../index.js')).sendEmail;
    const text = `The free plan's daily allowance is spent (found at ${now.toISOString().slice(11, 16)} UTC). Until midnight UTC people see "higglehaven is full for today". Upgrading the plan ends it within minutes; waiting ends it at midnight UTC.`;
    return await sendIt(env, { to: env.OPS_ALERT_EMAIL, subject: 'higglehaven: full for today', text, html: `<p>${text}</p>` });
  } catch (error) {
    console.error('daily limit report failed', error);
    return false;
  }
}
