// #4754: a calendar day that is written into a stored or mailed message, or is a deadline, where the reader's own zone
// is not known (the server makes the text) or must not move the day. Always the same form, UTC, with the month spelt out
// so "12/3" is never read as 12 March in one country and 3 December in another. A day a person reads on a screen in
// their own zone comes from src/dateText.js instead.
export function utcDayText(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
