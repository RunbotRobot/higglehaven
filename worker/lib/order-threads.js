// #5600 (leaf 1 of #5596): a thread per order between that order's buyer and that order's seller. Design on #5596 (the comment dated
// 2026-12-23); the standing decisions it applies: "A block is silent", "Anything about a person as a person keys on the account",
// "A message that limits or refuses an action states the limit and when it lifts", "Parity across sibling surfaces" (rate limit,
// block, suspension, as direct messages have) and "Government ID is the gate for what happens between users" (the one stretch: an
// order thread asks no government ID, because both people are already past the card-or-ID door and are parties to one sale; undo
// is one check in `sendMessage` requiring id_verified on both sides, as direct messages do).
//
//   POST /api/order-threads { purchaseId } | { basketOrderId, sellerId }   open (or find) the thread of an order, for its buyer or seller
//   GET  /api/order-threads/:id/messages?limit&cursor                       newest first, for the thread's two people only
//   POST /api/order-threads/:id/messages { text, idempotencyKey? }          send
//   POST /api/order-threads/:id/read                                        mark what the other person sent as read
//   POST /api/order-threads/:id/report { messageId, reason? }               report the other person's message (#5603): a copy of it and the few around it goes to the admin
//   POST /api/order-threads/:id/block                                       block the other person, silently (#5603)
//
// Anyone who is not the thread's buyer or seller gets the same 404 as for a thread that does not exist: no oracle on whether an order
// or a thread exists. Nothing here moves money, writes a notice (#5601), or lets an admin read a thread (#5603 copies reported messages).
import { json, HttpError } from './http.js';
import { readJson, stringValue, queryLimit, encodeCursor, decodeCursor } from './validation.js';
import { checkRateLimit } from './rate-limit.js';
import { requireVerifiedSession, requireAdmin } from './auth.js';
import { blockUser } from './blocks.js';
import { fileConductReport } from './social.js';

export const ORDER_MESSAGE_MAX_CHARS = 1000;
export const ORDER_MESSAGE_SEND_RATE_LIMIT_MAX = 20; // per sender, per rate-limit window
export const ORDER_THREAD_RATE_LIMIT_MAX = 60; // per thread, both people together, per window: a thread cannot be filled in an afternoon
export const ORDER_THREAD_OPEN_RATE_LIMIT_MAX = 60;
export const ORDER_THREAD_REPORT_RATE_LIMIT_MAX = 20;
const REPORT_COPY_BEFORE = 3; // the reported message plus up to five around it: three before, two after
const REPORT_COPY_AFTER = 2;
export const ORDER_THREAD_CLOSE_AFTER_DAYS = 60; // the same window a bank payment can be taken back in
const DAY_MS = 24 * 60 * 60 * 1000;

const NOT_FOUND = () => new HttpError('Not found', 404);

function isoNow() { return new Date().toISOString(); }

// The lines of one order that belong to one thread: a single purchase is itself; a cart order's lines of one seller are one thread.
async function linesOf(db, { purchaseId, basketOrderId, sellerId }) {
  if (purchaseId) {
    const { results } = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(purchaseId).all();
    const first = results[0];
    if (first?.basket_order_id) {
      const { results: siblings } = await db.prepare('SELECT * FROM purchases WHERE basket_order_id = ? AND seller_id IS ?').bind(first.basket_order_id, first.seller_id).all();
      return { lines: siblings, key: { basketOrderId: first.basket_order_id, sellerId: first.seller_id } };
    }
    return { lines: results, key: { purchaseId } };
  }
  const { results } = await db.prepare('SELECT * FROM purchases WHERE basket_order_id = ? AND seller_id = ?').bind(basketOrderId, sellerId).all();
  return { lines: results, key: { basketOrderId, sellerId } };
}

// When the order is finished (every line refunded or delivered) plus the closing window; null while it is still going.
export function closesAtFor(lines, storedClosesAt = null) {
  if (storedClosesAt) return storedClosesAt;
  if (!lines.length) return null;
  let latest = 0;
  for (const line of lines) {
    const ended = line.refunded_at || line.delivery_confirmed_at;
    if (!ended) return null;
    latest = Math.max(latest, Date.parse(ended));
  }
  return Number.isFinite(latest) && latest > 0 ? new Date(latest + ORDER_THREAD_CLOSE_AFTER_DAYS * DAY_MS).toISOString() : null;
}

async function threadFor(db, threadId, user) {
  const thread = await db.prepare('SELECT * FROM order_threads WHERE thread_id = ?').bind(threadId).first();
  if (!thread || (thread.buyer_user_id !== user.user_id && thread.seller_user_id !== user.user_id)) throw NOT_FOUND();
  return thread;
}

async function threadLines(db, thread) {
  if (thread.purchase_id) {
    const { results } = await db.prepare('SELECT * FROM purchases WHERE purchase_id = ?').bind(thread.purchase_id).all();
    return results;
  }
  const { results } = await db.prepare('SELECT * FROM purchases WHERE basket_order_id = ? AND seller_id IS ?').bind(thread.basket_order_id, thread.seller_id).all();
  return results;
}

async function threadView(db, thread, user) {
  const lines = await threadLines(db, thread);
  const iAmBuyer = thread.buyer_user_id === user.user_id;
  const otherUserId = iAmBuyer ? thread.seller_user_id : thread.buyer_user_id;
  const other = await db.prepare('SELECT username, deleted_at FROM users WHERE user_id = ?').bind(otherUserId).first();
  const unread = await db.prepare('SELECT COUNT(*) AS count FROM order_messages WHERE thread_id = ? AND sender_user_id != ? AND read_at IS NULL').bind(thread.thread_id, user.user_id).first();
  const closesAt = closesAtFor(lines, thread.closes_at);
  const first = lines[0];
  return {
    threadId: thread.thread_id,
    role: iAmBuyer ? 'buyer' : 'seller',
    // The other person is named the way the order already names them to this side: the seller's storefront name on the order,
    // the buyer's username. Never more than the order shows.
    otherPartyName: iAmBuyer ? (first?.seller_name || other?.username || null) : (other?.username || null),
    otherPartyGone: Boolean(other?.deleted_at),
    productName: first?.product_name || null,
    lineCount: lines.length,
    openedAt: thread.opened_at,
    lastMessageAt: thread.last_message_at,
    unreadCount: unread?.count || 0,
    closesAt,
    closed: closesAt !== null && Date.parse(closesAt) <= Date.now(),
  };
}

function messageView(row, user) {
  return {
    messageId: row.message_id,
    fromMe: row.sender_user_id === user.user_id,
    text: row.text,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

async function openThread(request, db) {
  const user = await requireVerifiedSession(request, db);
  const input = await readJson(request);
  await checkRateLimit(db, `order-thread-open:${user.user_id}`, ORDER_THREAD_OPEN_RATE_LIMIT_MAX);
  const purchaseId = input.purchaseId == null ? null : stringValue(input.purchaseId, 'purchaseId');
  const basketOrderId = input.basketOrderId == null ? null : stringValue(input.basketOrderId, 'basketOrderId');
  const sellerId = input.sellerId == null ? null : stringValue(input.sellerId, 'sellerId');
  if (!purchaseId && !(basketOrderId && sellerId)) throw new HttpError('Name the order: a purchaseId, or a basketOrderId with its sellerId.', 400);
  if (purchaseId && (basketOrderId || sellerId)) throw new HttpError('Name the order with a purchaseId, or with a basketOrderId and sellerId, not both.', 400);
  const { lines, key } = await linesOf(db, { purchaseId, basketOrderId, sellerId });
  const first = lines[0];
  // Only the order's own buyer or seller; anyone else (and an order that does not exist) is the same 404.
  if (!first || (first.buyer_user_id !== user.user_id && first.seller_user_id !== user.user_id)) throw NOT_FOUND();
  if (!first.buyer_user_id || !first.seller_user_id || first.buyer_user_id === first.seller_user_id) {
    throw new HttpError('There is no thread for this order.', 409);
  }
  // An order that moved no money (a free product, a test purchase) has nothing to fulfil.
  // (#5814: an order sold on a tab moved money at the sale, to its seller, before any payment exists.)
  if (!lines.some((line) => (line.payment_intent_id || line.tab_id) && line.total_cents > 0)) throw new HttpError('There is no thread for an order that moved no money.', 409);
  const column = key.purchaseId ? 'purchase_id = ?' : 'basket_order_id = ? AND seller_id = ?';
  const binds = key.purchaseId ? [key.purchaseId] : [key.basketOrderId, key.sellerId];
  let thread = await db.prepare(`SELECT * FROM order_threads WHERE ${column}`).bind(...binds).first();
  if (!thread) {
    const threadId = `thread-${crypto.randomUUID()}`;
    await db.prepare(`
      INSERT OR IGNORE INTO order_threads (thread_id, basket_order_id, purchase_id, seller_id, buyer_user_id, seller_user_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(threadId, key.basketOrderId || null, key.purchaseId || null, first.seller_id || null, first.buyer_user_id, first.seller_user_id).run();
    thread = await db.prepare(`SELECT * FROM order_threads WHERE ${column}`).bind(...binds).first();
  }
  return json({ thread: await threadView(db, thread, user) });
}

async function listMessages(request, db, threadId, url) {
  const user = await requireVerifiedSession(request, db);
  const thread = await threadFor(db, threadId, user);
  const limit = queryLimit(url.searchParams.get('limit'), 50);
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const conditions = ['thread_id = ?'];
  const binds = [thread.thread_id];
  if (cursor) {
    conditions.push('(created_at < ? OR (created_at = ? AND message_id < ?))');
    binds.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const { results } = await db.prepare(`
    SELECT * FROM order_messages WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC, message_id DESC LIMIT ?
  `).bind(...binds, limit + 1).all();
  const page = results.slice(0, limit);
  const last = page.at(-1);
  return json({
    thread: await threadView(db, thread, user),
    messages: page.map((row) => messageView(row, user)),
    nextCursor: results.length > limit ? encodeCursor(last.created_at, last.message_id) : null,
  });
}

// What stops a person writing, in the order a person could meet it. Each refusal says whose it is and, for a limit, when it lifts.
async function sendMessage(request, db, threadId) {
  const input = await readJson(request);
  const user = await requireVerifiedSession(request, db); // a suspended account is refused here
  await checkRateLimit(db, `order-message-send:${user.user_id}`, ORDER_MESSAGE_SEND_RATE_LIMIT_MAX);
  const thread = await threadFor(db, threadId, user);
  const text = stringValue(input.text, 'text');
  if (text.length > ORDER_MESSAGE_MAX_CHARS) throw new HttpError(`A message can be up to ${ORDER_MESSAGE_MAX_CHARS} characters.`, 400);
  const lines = await threadLines(db, thread);
  const closesAt = closesAtFor(lines, thread.closes_at);
  if (closesAt !== null && Date.parse(closesAt) <= Date.now()) {
    const day = closesAt.slice(0, 10);
    throw new HttpError(`This order's messages closed on ${day}. What was said stays here to read.`, 403, { code: 'order_thread_closed', closedOn: day });
  }
  const iAmSeller = thread.seller_user_id === user.user_id;
  if (iAmSeller && thread.seller_id) {
    const closedSeller = await db.prepare('SELECT 1 AS closed FROM closed_sellers WHERE seller_id = ?').bind(thread.seller_id).first();
    if (closedSeller) throw new HttpError('This seller account is closed, so it can no longer send messages.', 403);
  }
  const otherUserId = iAmSeller ? thread.buyer_user_id : thread.seller_user_id;
  const other = await db.prepare('SELECT deleted_at FROM users WHERE user_id = ?').bind(otherUserId).first();
  if (!other || other.deleted_at) throw new HttpError('The other person has left, so there is no one to message.', 409);
  // A block is silent: the same plain sentence a stranger gets, and it says nothing about the order.
  const blockedMessage = 'You can\u2019t message this person.';
  const blocked = await db.prepare(`SELECT 1 AS hit FROM user_blocks WHERE (blocker_user_id = ?1 AND blocked_user_id = ?2) OR (blocker_user_id = ?2 AND blocked_user_id = ?1)`)
    .bind(user.user_id, otherUserId).first();
  if (blocked) throw new HttpError(blockedMessage, 403);
  // After the block check, so a blocked sender spends none of the thread's shared allowance.
  await checkRateLimit(db, `order-message-thread:${thread.thread_id}`, ORDER_THREAD_RATE_LIMIT_MAX);
  // A retry of a send that landed finds it here instead of delivering twice (the same text only: a different message under a reused key is new).
  const key = typeof input.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(input.idempotencyKey) ? input.idempotencyKey : null;
  const messageId = key ? `order-message-${thread.thread_id}-${user.user_id}-${key}` : `order-message-${crypto.randomUUID()}`;
  const existing = key ? await db.prepare('SELECT * FROM order_messages WHERE message_id = ?').bind(messageId).first() : null;
  if (existing && existing.text === text) return json({ message: messageView(existing, user) });
  const finalId = existing ? `order-message-${crypto.randomUUID()}` : messageId;
  // The block is checked again inside the write, so one made between the read above and this insert still stops it.
  const inserted = await db.prepare(`
    INSERT OR IGNORE INTO order_messages (message_id, thread_id, sender_user_id, text)
    SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
      SELECT 1 FROM user_blocks WHERE (blocker_user_id = ?3 AND blocked_user_id = ?5) OR (blocker_user_id = ?5 AND blocked_user_id = ?3)
    )
  `).bind(finalId, thread.thread_id, user.user_id, text, otherUserId).run();
  if (inserted.meta.changes === 0) {
    // Nothing was written: either a block landed meanwhile, or a send under the same key won the race a moment ago (the key is the id).
    const raced = key ? await db.prepare('SELECT * FROM order_messages WHERE message_id = ?').bind(finalId).first() : null;
    if (raced && raced.text === text) return json({ message: messageView(raced, user) });
    throw new HttpError(blockedMessage, 403);
  }
  await db.prepare('UPDATE order_threads SET last_message_at = ? WHERE thread_id = ?').bind(isoNow(), thread.thread_id).run();
  await noticeOfMessage(db, thread, otherUserId, lines[0]?.product_name || null);
  const row = await db.prepare('SELECT * FROM order_messages WHERE message_id = ?').bind(finalId).first();
  return json({ message: messageView(row, user) }, 201);
}

// #5601: one notice for the other person per unread burst. It names the order's product and opens the thread; the words of the message are
// never in it. While that notice is still unread no further one is raised (replies do not each raise a notice), and reading the thread
// clears it, so the next message after that raises a fresh one. Best effort, after the message it is about: it never fails the send.
async function noticeOfMessage(db, thread, recipientUserId, productName) {
  try {
    const recipient = await db.prepare('SELECT builder_id FROM builders WHERE user_id = ?').bind(recipientUserId).first();
    if (!recipient) return;
    await db.prepare(`
      INSERT INTO notifications (notification_id, builder_id, message, kind, ref_id)
      SELECT ?1, ?2, ?3, 'order-thread', ?4 WHERE NOT EXISTS (
        SELECT 1 FROM notifications WHERE builder_id = ?2 AND kind = 'order-thread' AND ref_id = ?4 AND read_at IS NULL
      )
    `).bind(`notification-${crypto.randomUUID()}`, recipient.builder_id,
      productName ? `A message about your order of ${productName}.` : 'A message about your order.', thread.thread_id).run();
  } catch (error) {
    console.error('order message notice not raised', thread.thread_id, error);
  }
}

async function markRead(request, db, threadId) {
  const user = await requireVerifiedSession(request, db);
  const thread = await threadFor(db, threadId, user);
  await db.prepare(`
    UPDATE order_messages SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE thread_id = ? AND sender_user_id != ? AND read_at IS NULL
  `).bind(thread.thread_id, user.user_id).run();
  // Reading the thread clears its notice, so the next message after it raises a new one.
  await db.prepare(`
    UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE kind = 'order-thread' AND ref_id = ? AND read_at IS NULL AND builder_id IN (SELECT builder_id FROM builders WHERE user_id = ?)
  `).bind(thread.thread_id, user.user_id).run();
  return json({ ok: true });
}

// #5603: a report from inside a thread. It copies the reported message and up to five around it at this moment (the reporter's own act),
// files one conduct report and one Control Room card per reporter and reported pair like its siblings, and tells the reported person
// nothing. An admin reads only the copy on the card and in the report row, never the live thread. The reporter may be blocked or past
// the thread's closing: protection is never refused for those reasons. Only the other person's messages can be reported.
async function reportMessage(request, db, threadId) {
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `order-message-report:${user.user_id}`, ORDER_THREAD_REPORT_RATE_LIMIT_MAX);
  const thread = await threadFor(db, threadId, user);
  const input = await readJson(request);
  const messageId = stringValue(input.messageId, 'messageId');
  const reason = input.reason === undefined || input.reason === null || input.reason === '' ? null : stringValue(input.reason, 'reason');
  if (reason && reason.length > 280) throw new HttpError('reason must be 280 characters or fewer', 400);
  const reportedUserId = thread.buyer_user_id === user.user_id ? thread.seller_user_id : thread.buyer_user_id;
  const target = await db.prepare('SELECT * FROM order_messages WHERE message_id = ? AND thread_id = ? AND sender_user_id = ?')
    .bind(messageId, thread.thread_id, reportedUserId).first();
  if (!target) throw new HttpError('Choose a message the other person wrote in this thread.', 404);
  const { results: before } = await db.prepare(`
    SELECT * FROM order_messages WHERE thread_id = ?1 AND (created_at < ?2 OR (created_at = ?2 AND message_id < ?3))
    ORDER BY created_at DESC, message_id DESC LIMIT ?4
  `).bind(thread.thread_id, target.created_at, target.message_id, REPORT_COPY_BEFORE).all();
  const { results: after } = await db.prepare(`
    SELECT * FROM order_messages WHERE thread_id = ?1 AND (created_at > ?2 OR (created_at = ?2 AND message_id > ?3))
    ORDER BY created_at ASC, message_id ASC LIMIT ?4
  `).bind(thread.thread_id, target.created_at, target.message_id, REPORT_COPY_AFTER).all();
  const copy = [...before.reverse(), target, ...after].map((row) => ({
    from: row.sender_user_id === user.user_id ? 'reporter' : 'reported',
    reported: row.message_id === target.message_id,
    text: row.text,
    createdAt: row.created_at,
  }));
  const reportedRow = await db.prepare('SELECT username FROM users WHERE user_id = ?').bind(reportedUserId).first();
  const reportedName = reportedRow?.username || 'unknown';
  const now = isoNow();
  const reportId = `order-message-report-${crypto.randomUUID()}`;
  // The Control Room card is read by every coding session, so it carries no message text: only the ids, the reason and where the copy is.
  // An admin reads the copy through GET /api/auth/admin-order-message-report (full admin only, closed to the look-only role).
  const noteLines = [
    `Reported account: ${reportedUserId} — username "${reportedName}"`,
    ...(reason ? [`Reason: ${reason}`] : []),
    `Reported from an order thread (${thread.thread_id}). The report holds a copy of the reported message and the few around it, made by the reporter at the moment of the report. The card holds none of the text: a full admin reads the copy at GET /api/auth/admin-order-message-report?reportId=${reportId}. Nobody opens the live thread.`,
  ];
  const storedReportId = await fileConductReport(db, {
    table: 'order_message_reports', kind: 'order-message-report', reportId,
    reporterUserId: user.user_id, reportedUserId, reason,
    title: `Order message conduct report against "${reportedName}"`, noteLines, now,
    repeatDetail: `A new copy of ${copy.length} messages was added to the report (report id ${reportId})`,
  });
  // Each report of a pair adds its own copy to the one row, oldest first: {madeAt, threadId, messageId, lines}.
  const rowNow = await db.prepare('SELECT copy FROM order_message_reports WHERE report_id = ?').bind(storedReportId).first();
  let copies = [];
  try { copies = rowNow?.copy ? JSON.parse(rowNow.copy) : []; } catch { copies = []; }
  copies.push({ madeAt: now, threadId: thread.thread_id, messageId: target.message_id, lines: copy });
  await db.prepare('UPDATE order_message_reports SET thread_id = COALESCE(thread_id, ?), message_id = COALESCE(message_id, ?), copy = ? WHERE report_id = ?')
    .bind(thread.thread_id, target.message_id, JSON.stringify(copies), storedReportId).run();
  return json({ reportId: storedReportId }, 201);
}

// #5603: block the other person from inside the thread, without the page ever being handed their account id. The same block as
// POST /api/blocks (one function), so it is silent: nobody is told, and the order, its refund and the seller's duty to ship are untouched.
async function blockOther(request, db, threadId) {
  const user = await requireVerifiedSession(request, db);
  await checkRateLimit(db, `block-mutate:${user.user_id}`, 20);
  const thread = await threadFor(db, threadId, user);
  const otherUserId = thread.buyer_user_id === user.user_id ? thread.seller_user_id : thread.buyer_user_id;
  await blockUser(db, user.user_id, otherUserId);
  return json({ blocked: true }, 201);
}

export async function handleOrderThreads(request, db, route, url) {
  if (route.length === 1 && request.method === 'POST') return openThread(request, db);
  if (route.length === 3 && route[2] === 'messages' && request.method === 'GET') return listMessages(request, db, route[1], url);
  if (route.length === 3 && route[2] === 'messages' && request.method === 'POST') return sendMessage(request, db, route[1]);
  if (route.length === 3 && route[2] === 'read' && request.method === 'POST') return markRead(request, db, route[1]);
  if (route.length === 3 && route[2] === 'report' && request.method === 'POST') return reportMessage(request, db, route[1]);
  if (route.length === 3 && route[2] === 'block' && request.method === 'POST') return blockOther(request, db, route[1]);
  return json({ error: 'Not found' }, 404);
}

// #5603: a full admin reads the copy a reporter made, and nothing else of the thread. Closed to the look-only role (requireAdmin) because
// it is private message text; the Control Room card names this route and holds none of the words.
export async function handleAdminOrderMessageReport(request, db, url) {
  await requireAdmin(request, db);
  if (request.method !== 'GET') throw new HttpError('Method not allowed', 405);
  const reportId = stringValue(url.searchParams.get('reportId'), 'reportId');
  const row = await db.prepare('SELECT * FROM order_message_reports WHERE report_id = ?').bind(reportId).first();
  if (!row) throw new HttpError('Not found', 404);
  let copies = [];
  try { copies = row.copy ? JSON.parse(row.copy) : []; } catch { copies = []; }
  return json({
    reportId: row.report_id, reporterUserId: row.reporter_user_id, reportedUserId: row.reported_user_id, reason: row.reason,
    createdAt: row.created_at, copies,
  });
}
