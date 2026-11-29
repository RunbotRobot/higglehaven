// #4754: the admin pages' copy of src/dateText.js's dateTimeText (they are plain scripts and cannot import it). A stored
// timestamp is shown in the reader's own zone, and anything that is not a real moment is '' (callers write `|| '—'`), never a
// raw ISO string, "Invalid Date" or 1 January 1970 for a null. Loaded before the dashboard's own scripts; src/dateText.test.js
// runs both over the same values and fails if they ever differ.
window.hhDateTime = function (value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};
