// #5164 B (owner, 2026-12-08, on a phone): "let's make it switch to the next date of birth box after typing the proper number of
// digits in an earlier box. For example, for a birthdate of 01/31/1988, I type 01 in the month, it jumps to date, I type 31, it
// jumps to year, and I type 1988." One shared control for the three date-of-birth boxes, wherever a date of birth is asked: a box
// hands over to the next once what is typed cannot grow into a longer valid entry (so a 3 for March moves on at once, a 1 waits for
// a second digit), Backspace in an empty box goes back to the one before, and a pasted or autofilled whole date fills all three.
// Nothing typed here is stored or logged; this only moves focus and copies what the person typed.

// A month starting 2 to 9, or a day starting 4 to 9, can only be one digit; otherwise two digits end it.
export function shouldAdvance(box, text) {
  const digits = String(text ?? '').replace(/\D/g, '');
  if (box === 'month') return digits.length >= 2 || (digits.length === 1 && digits >= '2');
  if (box === 'day') return digits.length >= 2 || (digits.length === 1 && digits >= '4');
  return false; // the year is the last box
}

// "01/31/1988", "1-31-1988", "1 31 1988", "01311988", or "1988-01-31" -> { month, day, year } as digit strings; anything else is null,
// so a paste that is not a whole date is left for the box to take as an ordinary paste.
export function parseDobPaste(text) {
  const raw = String(text ?? '').trim();
  let match = /^(\d{4})[\s./-]+(\d{1,2})[\s./-]+(\d{1,2})$/.exec(raw);
  if (match) return { month: match[2], day: match[3], year: match[1] };
  match = /^(\d{1,2})[\s./-]+(\d{1,2})[\s./-]+(\d{4})$/.exec(raw);
  if (match) return { month: match[1], day: match[2], year: match[3] };
  match = /^(\d{2})(\d{2})(\d{4})$/.exec(raw);
  if (match) return { month: match[1], day: match[2], year: match[3] };
  return null;
}

function focusEnd(input) {
  input.focus();
  try { input.select(); } catch { /* a number box that will not select is still focused */ }
}

// Wires the three boxes. `onChange` is called after a paste fills them (a box's own `input` event already fires for typing).
export function attachDobAutoAdvance({ month, day, year }) {
  month.autocomplete = 'bday-month';
  day.autocomplete = 'bday-day';
  year.autocomplete = 'bday-year';
  month.addEventListener('input', () => { if (shouldAdvance('month', month.value)) focusEnd(day); });
  day.addEventListener('input', () => { if (shouldAdvance('day', day.value)) focusEnd(year); });
  day.addEventListener('keydown', (event) => {
    if (event.key === 'Backspace' && day.value === '') { event.preventDefault(); focusEnd(month); }
  });
  year.addEventListener('keydown', (event) => {
    if (event.key === 'Backspace' && year.value === '') { event.preventDefault(); focusEnd(day); }
  });
  const onPaste = (event) => {
    const parsed = parseDobPaste(event.clipboardData?.getData('text'));
    if (!parsed) return;
    event.preventDefault();
    month.value = parsed.month;
    day.value = parsed.day;
    year.value = parsed.year;
    for (const box of [month, day, year]) box.dispatchEvent(new Event('input', { bubbles: true }));
    year.focus();
  };
  for (const box of [month, day, year]) box.addEventListener('paste', onPaste);
}
