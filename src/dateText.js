// #4754: the one place a stored timestamp becomes text a person reads. Twenty places used to do this by hand, and
// the ones that skipped the guard showed "Invalid Date" (or 1 January 1970 for a null) on a bad or missing value.
// A date or time is shown in the reader's own zone and language; anything that is not a real moment is '' so the
// caller can leave the line out. A deadline that must not shift with the reader's zone (saleDispute's due date, UTC
// on purpose) formats itself and does not come through here.

// A Date or an ISO string or a number of milliseconds, or null. null, undefined and '' are "no value", not epoch 0.
export function toDateOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// "11/29/2026" in a US reader's locale; '' when there is no real date.
export function dateText(value) {
  const date = toDateOrNull(value);
  return date ? date.toLocaleDateString() : '';
}

// "11/29/2026, 3:04:05 AM"; '' when there is no real moment.
export function dateTimeText(value) {
  const date = toDateOrNull(value);
  return date ? date.toLocaleString() : '';
}

// "in about 7 minutes", "in about 3 hours", "in about 2 days"; "now" when it is already past or under a minute.
// `now` is a parameter so a test can fix it. Built from the stored moment, never a second copy of a limit.
export function untilText(value, now = new Date()) {
  const date = toDateOrNull(value);
  if (!date) return '';
  const minutes = Math.ceil((date.getTime() - now.getTime()) / 60000);
  if (minutes <= 0) return 'now';
  const unit = (n, word) => `in about ${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return unit(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 36) return unit(hours, 'hour');
  return unit(Math.round(hours / 24), 'day');
}
