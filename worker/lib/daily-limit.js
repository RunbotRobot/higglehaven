// #5654: the Worker's half of shared/daily-limit.js: turn D1's spent-allowance error into one plain 503 on every way in.
import { HttpError, json } from './http.js';
import { errorMessages } from './validation.js';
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
