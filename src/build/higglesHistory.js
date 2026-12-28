// #5912: Settings > Build > Higgles and auctions lists every change to a builder's higgle balance, newest first, twenty at a
// time: what changed it, the amount (with its sign), the balance after, and the day. The lines start the day the history did;
// nothing before it is invented, and the empty note says so.
import { fetchMyHigglesHistory } from '../api.js';
import { formatHiggles } from '../main.js';
import { formatCentsExact, SHARE_UNITS_PER_CENT } from '../../shared/money.js';
import { dateText } from '../dateText.js';

// What a line says happened, by the kind the server names. A kind this build does not know (a later site, or none named yet)
// reads as a plain balance change.
export function historyWhat(change) {
  const product = change.productName || 'a product';
  switch (change.kind) {
    case 'sale': return `Sale of ${product}`;
    case 'sale_released': return 'A held commission became yours';
    case 'refund': return `Refund of ${product}`;
    case 'dispute': return 'Taken back for a card dispute';
    case 'reinstatement': return 'Put back on your balance';
    case 'redemption': return 'Cashed out';
    case 'redemption_returned': return 'A cash-out came back to your balance';
    case 'bid_held': return 'Held for your bid';
    case 'bid_returned': return 'Your bid was returned';
    case 'auction_sale': return 'An auction you ran paid out';
    case 'admin_grant': return 'Added by higglehaven';
    default: return 'Balance change';
  }
}

// One line: what happened, the signed amount (exact, so a small sale reads what it gave), the balance after, the day.
export function historyLineText(change) {
  const units = change.deltaUnits || 0;
  const amount = `${units > 0 ? '+' : ''}${formatCentsExact(units, SHARE_UNITS_PER_CENT)}`;
  return `${historyWhat(change)}: ${amount} · balance ${formatHiggles(change.balanceAfterCents || 0)} · ${dateText(change.createdAt)}`;
}

export async function renderHigglesHistoryField(host, { fetchPage = fetchMyHigglesHistory, isCurrent = () => true } = {}) {
  const field = document.createElement('div');
  field.className = 'settings-field higgles-history-field';
  const label = document.createElement('span');
  label.textContent = 'Balance history';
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
    note.textContent = error?.message || 'Couldn\'t load your balance history.';
    note.classList.add('error');
    return;
  }
  if (!isCurrent()) return;
  if (first.changes.length === 0) {
    note.textContent = 'Nothing yet. Each change to your balance from now on is listed here.';
    return;
  }
  note.remove();
  const list = document.createElement('ul');
  list.className = 'higgles-earnings-list higgles-history-list';
  const add = (change) => {
    const item = document.createElement('li');
    item.textContent = historyLineText(change);
    list.appendChild(item);
    return item;
  };
  first.changes.forEach(add);
  field.appendChild(list);
  let cursor = first.nextCursor;
  if (!cursor) return;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'higgles-earnings-more higgles-history-more';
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
      const added = page.changes.map(add);
      cursor = page.nextCursor;
      if (cursor) more.disabled = false; else more.remove();
      // Pressing Show more disabled the button, which dropped keyboard focus (#4750 for the list beside it): it goes to the
      // first new line and the result is said.
      if (added[0]) {
        added[0].tabIndex = -1;
        added[0].focus();
      }
      status.textContent = added.length ? `${added.length} more shown.` : 'Nothing more to show.';
    } catch (error) {
      status.textContent = error?.message || 'Couldn\'t load more.';
      status.classList.add('error');
      more.disabled = false;
      more.focus();
    }
  });
  field.append(more, status);
}
