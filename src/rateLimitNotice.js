// #3258 (owner decision: a message that refuses or limits an action says how
// much and until when). Builds player-facing sentences from the numbers a
// rate-limit 429 carries ({ limit, windowSeconds, retryAfterSeconds }, see
// worker/lib/rate-limit.js), so no client hard-codes a limit the server owns.
// DOM-free so it can be unit tested. Each builder returns null when the
// response carried no numbers, so the caller keeps its static fallback text.
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function windowText(rateLimit) {
  // #6043: a limit counted per day says "day", not 1,440 minutes.
  if (rateLimit.windowSeconds >= 86400 && rateLimit.windowSeconds % 86400 === 0) return rateLimit.windowSeconds === 86400 ? 'day' : plural(rateLimit.windowSeconds / 86400, 'day');
  return plural(Math.max(1, Math.round(rateLimit.windowSeconds / 60)), 'minute');
}

function waitText(rateLimit) {
  if (rateLimit.retryAfterSeconds < 60) return 'in under a minute';
  return `in about ${plural(Math.ceil(rateLimit.retryAfterSeconds / 60), 'minute')}`;
}

// #4072: the limit alone, with no wait ("You can collect up to 20 orbs every 15 minutes."), for a
// card that explains the limit before anyone has reached it. Null when no numbers are known.
export function rateLimitCapText(noun, rateLimit) {
  if (!rateLimit || typeof rateLimit.limit !== 'number' || typeof rateLimit.windowSeconds !== 'number') return null;
  return `You can collect up to ${rateLimit.limit} ${noun} every ${windowText(rateLimit)}.`;
}

// A notice about one specific thing, e.g. "orbs".
export function rateLimitNoticeText(noun, rateLimit) {
  if (!rateLimit) return null;
  return `${rateLimitCapText(noun, rateLimit)} Try again ${waitText(rateLimit)}.`;
}

// #3275: the same decision for every other place a player can hit a limit.
// apiError (src/api.js) uses this as the message of any 429 that carries the
// numbers, so each caller that shows `err.message` already reads right without
// a hard-coded sentence of its own.
export function rateLimitMessage(rateLimit) {
  if (!rateLimit) return null;
  return `You've reached the limit for this (${rateLimit.limit} every ${windowText(rateLimit)}). Try again ${waitText(rateLimit)}.`;
}
