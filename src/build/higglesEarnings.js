// #4709: Settings > Build > Higgles and auctions lists where a builder's higgles came from (each sale, auction payout or
// grant, newest first, twenty at a time) and the commissions still held with the day each becomes theirs.
import { fetchMyHigglesEarnings } from '../api.js';
import { formatHiggles } from '../main.js';
import { formatCentsExact, SHARE_UNITS_PER_CENT } from '../../shared/money.js'; // #5248
import { dateText } from '../dateText.js';

const dayOf = (iso) => dateText(iso);

// One line for an earnings event: what happened, the amount, the day.
export function earningLineText(event) {
  const product = event.productName || 'a product';
  const what = event.source === 'sale' ? `Sale of ${product}`
    : event.source === 'auction' ? 'An auction you ran paid out'
      : event.source === 'grant' ? 'Added by higglehaven'
        : 'Earned';
  // #5248: a sale's earning can be finer than a cent, and reads as what it gave ("$0.005"), not $0.00.
  const amount = formatCentsExact((event.amountCents || 0) * SHARE_UNITS_PER_CENT + (event.amountUnits || 0), SHARE_UNITS_PER_CENT);
  return `${what}: ${amount} · ${dayOf(event.createdAt)}`;
}

// One line for a commission still held: the amount, the product, the day it becomes available.
export function holdLineText(hold) {
  const product = hold.productName ? ` from ${hold.productName}` : '';
  return `${formatHiggles(hold.amountCents)}${product} · becomes available ${dayOf(hold.releaseAt)}`;
}

function listOf(lines, className) {
  const list = document.createElement('ul');
  list.className = className;
  for (const text of lines) {
    const item = document.createElement('li');
    item.textContent = text;
    list.appendChild(item);
  }
  return list;
}

// Builds the field and fills it; resolves once the first page is shown (or the failure is said). `host` receives the field.
export async function renderHigglesEarningsField(host, { fetchPage = fetchMyHigglesEarnings, isCurrent = () => true } = {}) {
  const field = document.createElement('div');
  field.className = 'settings-field higgles-earnings-field';
  const label = document.createElement('span');
  label.textContent = 'Where your higgles came from';
  field.appendChild(label);
  const note = document.createElement('div');
  note.className = 'settings-empty-note';
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  note.textContent = 'Loading…';
  field.appendChild(note);
  host.appendChild(field);

  let first;
  try {
    first = await fetchPage({});
  } catch (error) {
    if (!isCurrent()) return;
    note.textContent = error?.message || 'Couldn\'t load your earnings.';
    note.classList.add('error');
    return;
  }
  if (!isCurrent()) return;
  if (first.earnings.length === 0 && first.holds.length === 0) {
    note.textContent = 'Nothing yet. When someone buys a product from your lándlet, the sale shows up here.';
    return;
  }
  note.remove();
  if (first.holds.length > 0) {
    const heading = document.createElement('div');
    heading.className = 'higgles-earnings-heading';
    heading.textContent = 'Held for now';
    field.append(heading, listOf(first.holds.map(holdLineText), 'higgles-earnings-list higgles-holds-list'));
  }
  if (first.earnings.length > 0) {
    const list = listOf(first.earnings.map(earningLineText), 'higgles-earnings-list');
    field.appendChild(list);
    let cursor = first.nextCursor;
    if (cursor) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'higgles-earnings-more';
      more.textContent = 'Show more';
      const status = document.createElement('div');
      status.className = 'settings-empty-note';
      status.setAttribute('role', 'status');
      more.addEventListener('click', async () => {
        more.disabled = true;
        status.textContent = '';
        status.classList.remove('error');
        try {
          const page = await fetchPage({ cursor });
          let firstNew = null;
          for (const event of page.earnings) {
            const item = document.createElement('li');
            item.textContent = earningLineText(event);
            list.appendChild(item);
            firstNew ??= item;
          }
          cursor = page.nextCursor;
          if (cursor) more.disabled = false; else more.remove();
          // #4750: pressing Show more disabled the button, which dropped keyboard focus; it goes to the first new line
          // (so reading continues from there) and the result is said.
          if (firstNew) {
            firstNew.tabIndex = -1;
            firstNew.focus();
          }
          status.textContent = page.earnings.length ? `${page.earnings.length} more shown.` : 'Nothing more to show.';
        } catch (error) {
          status.textContent = error?.message || 'Couldn\'t load more.';
          status.classList.add('error');
          more.disabled = false;
          more.focus();
        }
      });
      field.append(more, status);
    }
  }
}
