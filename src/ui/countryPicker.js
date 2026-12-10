// #5164 note A (owner, 2026-12-08 and 2026-12-09): where a country is really chosen (the shipping address at Buy, the saved addresses
// in Settings) it is a picker: a tap opens the whole list, a search box at its top narrows it as the person types ("type to jump"),
// choosing closes it, and the field itself holds no free text, so nothing but a listed country is ever sent. One shared control, so
// the two places look and work the same ("Parity across sibling surfaces"). The native <select> stays in the form as the value the form
// reads and writes (and the way a script or a test sets it); it is drawn as nothing, and a button and a listbox take its place.
//
// The pure part (which countries a typed query narrows to) is filterCountries; the rest is the control.

// Lower case, accents removed, so "cote d'ivoire" finds "Côte d'Ivoire" and a capital never matters.
function plain(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// What a typed query narrows the list to, best match first: an exact two-letter code, then names that begin with it, then names
// that contain it. An empty query is the whole list, in the order given.
export function filterCountries(options, query) {
  const typed = plain(query);
  if (!typed) return options;
  const scored = [];
  for (const option of options) {
    const name = plain(option.name);
    let rank = -1;
    if (option.code.toLowerCase() === typed) rank = 0;
    else if (name.startsWith(typed)) rank = 1;
    else if (name.split(' ').some((word) => word.startsWith(typed))) rank = 2;
    else if (name.includes(typed)) rank = 3;
    if (rank >= 0) scored.push({ option, rank });
  }
  return scored.sort((a, b) => a.rank - b.rank).map((entry) => entry.option);
}

const PLACEHOLDER = 'Choose a country';

// Turns `select` into the picker. Returns the button that opens it. Idempotent for one select.
export function attachCountryPicker(select) {
  if (select.dataset.countryPicker) return select.nextElementSibling;
  select.dataset.countryPicker = 'true';
  select.classList.add('country-picker-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  // A tap on the label's words reaches the select first (a label's control is its first control); it hands the focus to the button.
  select.addEventListener('focus', () => select.nextElementSibling?.focus());

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'country-picker-control';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  select.after(button);

  const panel = document.createElement('div');
  panel.className = 'country-picker-panel';
  panel.hidden = true;
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'country-picker-search';
  search.placeholder = 'Search countries';
  search.setAttribute('aria-label', 'Search countries');
  search.autocomplete = 'off';
  search.setAttribute('autocapitalize', 'none');
  const list = document.createElement('ul');
  list.className = 'country-picker-list';
  list.setAttribute('role', 'listbox');
  list.id = `country-picker-list-${Math.random().toString(36).slice(2, 8)}`;
  button.setAttribute('aria-controls', list.id);
  const empty = document.createElement('p');
  empty.className = 'country-picker-empty';
  empty.textContent = 'No country matches.';
  empty.hidden = true;
  panel.append(search, list, empty);
  button.after(panel);

  const optionsNow = () => [...select.options].filter((option) => option.value).map((option) => ({ code: option.value, name: option.textContent }));
  const nameOf = (code) => [...select.options].find((option) => option.value === code)?.textContent || '';
  const refresh = () => {
    const name = nameOf(select.value);
    button.textContent = name || PLACEHOLDER;
    button.classList.toggle('country-picker-empty-value', !name);
    button.setAttribute('aria-label', `Country: ${name || 'none chosen'}`);
  };
  // The form sets .value from script (filling a saved address, a seller's limited list), which fires no event: refresh then too.
  const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(select, 'value', {
    configurable: true,
    get() { return proto.get.call(this); },
    set(next) { proto.set.call(this, next); refresh(); },
  });
  select.addEventListener('change', refresh);

  let shown = [];
  let active = -1;
  const setActive = (index) => {
    active = shown.length ? Math.max(0, Math.min(index, shown.length - 1)) : -1;
    [...list.children].forEach((item, i) => {
      item.classList.toggle('active', i === active);
      item.setAttribute('aria-selected', String(item.dataset.code === select.value));
    });
    if (active >= 0) list.children[active].scrollIntoView?.({ block: 'nearest' });
    if (active >= 0) search.setAttribute('aria-activedescendant', list.children[active].id);
    else search.removeAttribute('aria-activedescendant');
  };
  const render = () => {
    shown = filterCountries(optionsNow(), search.value);
    list.replaceChildren(...shown.map((country, i) => {
      const item = document.createElement('li');
      item.setAttribute('role', 'option');
      item.id = `${list.id}-${i}`;
      item.dataset.code = country.code;
      item.textContent = country.name;
      return item;
    }));
    empty.hidden = shown.length > 0;
    const chosen = shown.findIndex((country) => country.code === select.value);
    setActive(search.value ? 0 : chosen);
  };
  const close = (refocus) => {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (refocus) button.focus();
  };
  const choose = (code) => {
    select.value = code;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    close(true);
  };
  const open = () => {
    search.value = '';
    render();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    search.focus();
  };

  button.addEventListener('click', () => (panel.hidden ? open() : close(true)));
  search.addEventListener('input', render);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(active + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(active - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); if (active >= 0) choose(shown[active].code); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
  });
  list.addEventListener('click', (event) => {
    const item = event.target.closest('li');
    if (item) choose(item.dataset.code);
  });
  // A tap anywhere else puts the list away.
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && event.target !== button) close(false);
  });
  refresh();
  return button;
}
