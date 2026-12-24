// #5602 (leaf 3 of #5596, design on #5596): the messages between a buyer and a seller about one order, as a leaf of the
// bud. A seller opens it from an Orders row ("Message the buyer"), a buyer from a My purchases row ("Message the seller"),
// and a notice about a new message opens it by the thread's id. The server holds every rule (who may read, the limits and
// when they lift, the closing date, a block that stays silent), so this draws what it answers and says its words.
import { openLeaf, closeLeaf } from '../ui/bud.js';
import {
  openOrderThread, fetchOrderThreadMessages, sendOrderThreadMessage, markOrderThreadRead, reportOrderThreadMessage, blockOrderThreadPerson,
} from '../api.js';
import { dateTimeText } from '../dateText.js';
import {
  orderThreadTitle, orderThreadWith, orderThreadLines, orderThreadEmptyLine, orderThreadClosedLine, orderThreadGoneLine,
  canWriteToThread,
} from './orderThreadText.js';

export const ORDER_MESSAGE_MAX_LENGTH = 1000; // the server's limit, #5600; the box stops a person here instead of refusing afterwards

function paragraph(className, text) {
  const node = document.createElement('p');
  node.className = className;
  node.textContent = text;
  return node;
}

// `order` is { purchaseId } or { basketOrderId, sellerId } when opened from a row, or { threadId } from a notice.
// `back` is { label, open } to return to the list the person came from.
export async function openOrderThreadLeaf(order, { back = null } = {}) {
  let token = 0;
  let thread = null;
  let draftKey = null; // one key per unsent draft, so a retry after a dropped answer never sends it twice
  let nextCursor = null;

  openLeaf({
    id: 'order-thread',
    title: 'Messages',
    onClose: () => { token += 1; },
    render: (body) => { void paint(body); },
  });

  function messageRow(message) {
    const row = document.createElement('div');
    row.className = message.fromMe ? 'dm-row sent order-thread-row' : 'dm-row order-thread-row';
    const text = document.createElement('div');
    text.className = 'order-thread-text';
    text.textContent = message.text; // plain text a person can select: nothing in a message is made clickable
    const time = document.createElement('div');
    time.className = 'dm-row-time';
    time.textContent = dateTimeText(message.createdAt);
    row.append(text, time);
    // #5603: a message the other person wrote can be reported. The control is a quiet text button under it, never drawn for one's own.
    if (!message.fromMe && message.messageId) {
      const report = document.createElement('button');
      report.type = 'button';
      report.className = 'order-thread-report';
      report.textContent = 'Report';
      report.setAttribute('aria-label', 'Report this message');
      report.addEventListener('click', () => reportMessage(message, report));
      row.appendChild(report);
    }
    return row;
  }

  async function reportMessage(message, button) {
    const { confirmDestructive } = await import('../ui/confirmModal.js');
    const filed = await confirmDestructive({
      title: 'Report this message?',
      message: 'Our team will review this message and the few around it. The person is not told you reported it.',
      confirmLabel: 'Report message',
      onConfirm: async () => { await reportOrderThreadMessage(thread.threadId, message.messageId); },
      successMessage: 'Reported. Thank you.',
    });
    if (filed) { button.textContent = 'Reported'; button.disabled = true; }
  }

  async function blockPerson(blockButton) {
    const { confirmDestructive } = await import('../ui/confirmModal.js');
    const blocked = await confirmDestructive({
      title: 'Block this person?',
      message: 'They will not be able to message you, and you will not see their messages from now on. They are not told. Your order and its refund are not affected.',
      confirmLabel: 'Block',
      onConfirm: async () => { await blockOrderThreadPerson(thread.threadId); },
      successMessage: 'Blocked.',
    });
    if (blocked) { blockButton.textContent = 'Blocked'; blockButton.disabled = true; }
  }

  async function paint(body) {
    const mine = ++token;
    body.replaceChildren(paragraph('orders-note', 'Loading the messages…'));
    let page;
    try {
      const found = order.threadId ? { threadId: order.threadId } : await openOrderThread(order);
      page = await fetchOrderThreadMessages(found.threadId);
    } catch (err) {
      if (mine !== token) return;
      body.replaceChildren(paragraph('orders-note error', err.message || 'Couldn\'t open the messages.'));
      addBack(body);
      return;
    }
    if (mine !== token) return;
    thread = page.thread;
    nextCursor = page.nextCursor || null;

    const heading = document.createElement('div');
    heading.className = 'order-thread-head';
    heading.append(paragraph('order-thread-product', orderThreadTitle(thread)), paragraph('orders-note', [orderThreadWith(thread), orderThreadLines(thread)].filter(Boolean).join(' · ')));
    const status = paragraph('orders-note', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const closedLine = orderThreadClosedLine(thread) || orderThreadGoneLine(thread);
    if (closedLine) status.textContent = closedLine;
    const older = document.createElement('button');
    older.type = 'button';
    older.className = 'orders-more';
    older.textContent = 'Load older messages';
    older.hidden = !nextCursor;
    const list = document.createElement('div');
    list.className = 'order-thread-list';
    list.setAttribute('aria-label', 'Messages about this order');
    const empty = paragraph('orders-note', orderThreadEmptyLine(thread));
    empty.hidden = page.messages.length > 0;
    // Newest first from the server, read oldest first like any chat.
    for (const message of [...page.messages].reverse()) list.appendChild(messageRow(message));

    older.addEventListener('click', async () => {
      older.disabled = true;
      try {
        const more = await fetchOrderThreadMessages(thread.threadId, { cursor: nextCursor });
        if (mine !== token) return;
        const before = list.scrollHeight;
        const fragment = document.createDocumentFragment();
        for (const message of [...more.messages].reverse()) fragment.appendChild(messageRow(message));
        list.insertBefore(fragment, list.firstChild);
        list.scrollTop += list.scrollHeight - before;
        nextCursor = more.nextCursor || null;
        older.hidden = !nextCursor;
      } catch (err) {
        if (mine !== token) return;
        status.className = 'orders-note error';
        status.textContent = err.message || 'Couldn\'t load older messages.';
      } finally {
        older.disabled = false;
      }
    });

    const form = document.createElement('form');
    form.className = 'order-thread-form';
    const input = document.createElement('textarea');
    input.className = 'order-thread-input';
    input.rows = 2;
    input.maxLength = ORDER_MESSAGE_MAX_LENGTH;
    input.placeholder = 'Message…';
    input.setAttribute('aria-label', thread.role === 'seller' ? 'Message to the buyer' : 'Message to the seller');
    const send = document.createElement('button');
    send.type = 'submit';
    send.className = 'order-thread-send';
    send.textContent = 'Send';
    form.append(input, send);
    form.hidden = !canWriteToThread(thread);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text || send.disabled) return;
      if (!draftKey) draftKey = `m-${crypto.randomUUID()}`;
      send.disabled = true;
      status.className = 'orders-note';
      status.textContent = '';
      try {
        const message = await sendOrderThreadMessage(thread.threadId, text, draftKey);
        draftKey = null;
        if (mine !== token) return;
        input.value = '';
        list.appendChild(messageRow({ ...message, fromMe: true }));
        empty.hidden = true;
        list.scrollTop = list.scrollHeight;
      } catch (err) {
        if (mine !== token) return;
        status.className = 'orders-note error';
        status.textContent = err.message || 'Couldn\'t send this message.';
        // A refusal that says the thread is closed stops the box, the same as opening it closed would.
        if (err.code === 'order_thread_closed') { thread = { ...thread, closed: true }; form.hidden = true; }
      } finally {
        send.disabled = false;
      }
    });

    // #5603: blocking sits quietly below the thread, a text button like the row's Report, not a control standing on the world.
    const block = document.createElement('button');
    block.type = 'button';
    block.className = 'order-thread-block';
    block.textContent = 'Block this person';
    block.addEventListener('click', () => blockPerson(block));
    body.replaceChildren(heading, status, older, empty, list, form, block);
    addBack(body);
    list.scrollTop = list.scrollHeight;
    // Opening a thread is reading it; the notice about it clears with that call.
    try {
      await markOrderThreadRead(thread.threadId);
    } catch (err) {
      console.warn('Could not mark the order messages read:', err);
    }
  }

  function addBack(body) {
    if (!back) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'orders-more order-thread-back';
    button.textContent = back.label;
    button.addEventListener('click', () => {
      closeLeaf();
      back.open();
    });
    body.appendChild(button);
  }
}
