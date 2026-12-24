// #5602 (leaf 3 of #5596): the words of an order's message thread, DOM-free so they are unit tested. The server owns every
// limit and date (the 429 and the closing date arrive in its own sentences), so nothing here repeats a number.
import { dateText } from '../dateText.js';

// "Messages: Oak Bookshelf": the thread's heading names the product the order is about (never more than the order shows).
export function orderThreadTitle(thread) {
  return thread?.productName ? `Messages: ${thread.productName}` : 'Messages about this order';
}

// Who the other side is, from the point of view of the person reading.
export function orderThreadWith(thread) {
  const name = thread?.otherPartyName;
  if (!name) return thread?.role === 'seller' ? 'With the buyer' : 'With the seller';
  return `With ${name}`;
}

// The order's other lines when a cart order carried several products from this seller.
export function orderThreadLines(thread) {
  const count = Number(thread?.lineCount) || 0;
  return count > 1 ? `${count} products in this order` : '';
}

export function orderThreadEmptyLine(thread) {
  if (thread?.closed) return 'No messages were sent about this order.';
  return thread?.role === 'seller' ? 'No messages yet. Say hello to your buyer.' : 'No messages yet. Ask your seller anything about this order.';
}

// A closed thread stays readable and says since when; an open one with a date says until when.
export function orderThreadClosedLine(thread) {
  const day = dateText(thread?.closesAt);
  if (thread?.closed) return day ? `Messages for this order closed on ${day}. What was said stays here to read.` : 'Messages for this order are closed. What was said stays here to read.';
  return '';
}

// The other person has left: what was said stays, nothing more can be sent.
export function orderThreadGoneLine(thread) {
  return thread?.otherPartyGone ? 'This person has left higglehaven, so no more messages can be sent.' : '';
}

export function canWriteToThread(thread) {
  return Boolean(thread) && !thread.closed && !thread.otherPartyGone;
}

// The label of the control that opens the thread from an order row.
export function messageButtonText(role) {
  return role === 'seller' ? 'Message the buyer' : 'Message the seller';
}

// A thread is offered for an order that moved money: a free product, or a test order, has nothing to talk about.
export function orderOffersMessages(purchase, isTest = () => false) {
  return Boolean(purchase) && Number(purchase.totalCents) > 0 && !isTest(purchase);
}
