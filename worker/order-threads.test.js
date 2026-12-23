// #5600 (leaf 1 of #5596): the thread of an order between its buyer and its seller. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, signupBuilder, signupSeller } from './test-helpers.js';

let seller;
let buyer;
let stranger;
let counter = 0;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('ot-seller');
  buyer = await signupBuilder('ot-buyer');
  stranger = await signupBuilder('ot-stranger');
});

const userId = async (who) => (await env.DB.prepare('SELECT user_id FROM users WHERE username = ?').bind(who).first()).user_id;
const sellerUserId = async (who = seller) => (await env.DB.prepare('SELECT user_id FROM sellers WHERE seller_id = ?').bind(who.sellerId).first()).user_id;

// An order as the real flow leaves it: a purchase row naming the buyer and the seller, with a payment behind it.
async function order({ basketOrderId = null, paid = true, sellerRef = seller, refundedAt = null, deliveredAt = null, totalCents = 500 } = {}) {
  counter += 1;
  const id = `ot-purchase-${counter}`;
  await env.DB.prepare(`
    INSERT INTO purchases (purchase_id, instance_id, template_id, seller_id, builder_id, unit_price_cents, quantity, total_cents,
      commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, buyer_user_id, seller_user_id, basket_order_id,
      product_name, seller_name, refunded_at, delivery_confirmed_at)
    VALUES (?, 'ot-i', 'ot-t', ?, ?, ?, 1, ?, 10, 5, 5, ?, ?, ?, ?, 'A kettle', 'Kettle House', ?, ?)
  `).bind(id, sellerRef.sellerId, buyer.builderId, totalCents, totalCents, paid ? `pi_ot_${counter}` : null, await userId('ot-buyer'), await sellerUserId(sellerRef),
    basketOrderId, refundedAt, deliveredAt).run();
  return id;
}
const open = (who, body) => api('/order-threads', who.session({ method: 'POST', body: JSON.stringify(body) }));
const send = (who, threadId, body) => api(`/order-threads/${threadId}/messages`, who.session({ method: 'POST', body: JSON.stringify(body) }));
const read = (who, threadId, query = '') => api(`/order-threads/${threadId}/messages${query}`, who.session());

describe('opening the thread of an order (#5600)', () => {
  it('gives the buyer and the seller the same thread, named for the other side, and creates it once', async () => {
    const purchaseId = await order();
    const fromBuyer = await open(buyer, { purchaseId });
    expect(fromBuyer.response.status, JSON.stringify(fromBuyer.body)).toBe(200);
    expect(fromBuyer.body.thread).toMatchObject({ role: 'buyer', otherPartyName: 'Kettle House', productName: 'A kettle', unreadCount: 0, closed: false, closesAt: null });
    const fromSeller = await open(seller, { purchaseId });
    expect(fromSeller.body.thread).toMatchObject({ role: 'seller', otherPartyName: 'ot-buyer' });
    expect(fromSeller.body.thread.threadId).toBe(fromBuyer.body.thread.threadId);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM order_threads WHERE purchase_id = ?').bind(purchaseId).first()).n).toBe(1);
  });

  it('answers a stranger, a missing order and a signed-out caller the same way a thread that is not theirs is answered', async () => {
    const purchaseId = await order();
    expect((await open(stranger, { purchaseId })).response.status).toBe(404);
    expect((await open(buyer, { purchaseId: 'no-such-order' })).response.status).toBe(404);
    expect((await open(stranger, { purchaseId: 'no-such-order' })).response.status).toBe(404);
    expect((await api('/order-threads', { method: 'POST', body: JSON.stringify({ purchaseId }) })).response.status).toBe(401);
    expect((await open(buyer, {})).response.status).toBe(400);
    expect((await open(buyer, { purchaseId, basketOrderId: 'b', sellerId: 's' })).response.status).toBe(400);
  });

  it('has no thread for an order that moved no money', async () => {
    const free = await order({ totalCents: 0 });
    expect((await open(buyer, { purchaseId: free })).response.status).toBe(409);
    const unpaid = await order({ paid: false });
    const refused = await open(seller, { purchaseId: unpaid });
    expect(refused.response.status).toBe(409);
    expect(refused.body.error).toContain('moved no money');
  });

  it('gives a cart order one thread per seller: both lines of one seller share it, another seller has their own', async () => {
    const other = await signupSeller('ot-seller-2');
    const first = await order({ basketOrderId: 'ot-basket-1' });
    const second = await order({ basketOrderId: 'ot-basket-1' });
    const elsewhere = await order({ basketOrderId: 'ot-basket-1', sellerRef: other });
    const a = (await open(buyer, { purchaseId: first })).body.thread.threadId;
    expect((await open(buyer, { purchaseId: second })).body.thread.threadId).toBe(a);
    expect((await open(buyer, { basketOrderId: 'ot-basket-1', sellerId: seller.sellerId })).body.thread.threadId).toBe(a);
    const b = (await open(buyer, { purchaseId: elsewhere })).body.thread;
    expect(b.threadId).not.toBe(a);
    // The first seller cannot open or read the other seller's thread of the same cart.
    expect((await open(seller, { purchaseId: elsewhere })).response.status).toBe(404);
    expect((await read(seller, b.threadId)).response.status).toBe(404);
    expect((await open(buyer, { basketOrderId: 'ot-basket-1', sellerId: seller.sellerId })).body.thread.lineCount).toBe(2);
  });
});

describe('sending and reading (#5600)', () => {
  it('delivers a message to the other person only, newest first, with unread counts and mark-read', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    const first = await send(buyer, threadId, { text: 'Which colour was the kettle?' });
    expect(first.response.status).toBe(201);
    expect(first.body.message).toMatchObject({ fromMe: true, text: 'Which colour was the kettle?', readAt: null });
    await send(seller, threadId, { text: 'Blue. It ships tomorrow.' });
    const asBuyer = await read(buyer, threadId);
    expect(asBuyer.body.messages.map((m) => [m.fromMe, m.text])).toEqual([[false, 'Blue. It ships tomorrow.'], [true, 'Which colour was the kettle?']]);
    expect(asBuyer.body.thread.unreadCount).toBe(1);
    expect((await api(`/order-threads/${threadId}/read`, buyer.session({ method: 'POST' }))).response.status).toBe(200);
    expect((await read(buyer, threadId)).body.thread.unreadCount).toBe(0);
    expect((await read(seller, threadId)).body.thread.unreadCount).toBe(1); // the buyer's message is still unread by the seller
  });

  it('pages by cursor and refuses a bad limit', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    for (let n = 1; n <= 5; n += 1) await send(buyer, threadId, { text: `m${n}` });
    const page1 = await read(buyer, threadId, '?limit=2');
    expect(page1.body.messages).toHaveLength(2);
    const page2 = await read(buyer, threadId, `?limit=2&cursor=${encodeURIComponent(page1.body.nextCursor)}`);
    const page3 = await read(buyer, threadId, `?limit=2&cursor=${encodeURIComponent(page2.body.nextCursor)}`);
    expect([...page1.body.messages, ...page2.body.messages, ...page3.body.messages].map((m) => m.text)).toEqual(['m5', 'm4', 'm3', 'm2', 'm1']);
    expect(page3.body.nextCursor).toBeNull();
    expect((await read(buyer, threadId, '?limit=0')).response.status).toBe(400);
  });

  it('refuses an empty or over-long message and treats a retry under one key as one message', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    expect((await send(buyer, threadId, { text: '   ' })).response.status).toBe(400);
    const tooLong = await send(buyer, threadId, { text: 'x'.repeat(1001) });
    expect(tooLong.response.status).toBe(400);
    expect(tooLong.body.error).toContain('1000');
    const a = await send(buyer, threadId, { text: 'once', idempotencyKey: 'retry-key-0001' });
    const b = await send(buyer, threadId, { text: 'once', idempotencyKey: 'retry-key-0001' });
    expect(b.body.message.messageId).toBe(a.body.message.messageId);
    expect((await read(buyer, threadId)).body.messages).toHaveLength(1);
  });

  it('a blocked sender spends none of the thread allowance, and a send racing under one key is one message', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    const keyed = await Promise.all([1, 2].map(() => send(buyer, threadId, { text: 'racing', idempotencyKey: 'race-key-0001' })));
    expect(keyed.map((r) => r.response.status).sort()).not.toContain(500);
    expect(new Set(keyed.map((r) => r.body.message?.messageId)).size).toBe(1);
    expect((await read(buyer, threadId)).body.messages).toHaveLength(1);
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?)').bind(await sellerUserId(), await userId('ot-buyer')).run();
    const before = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limit_events WHERE bucket_key = ?").bind(`order-message-thread:${threadId}`).first()).n;
    expect((await send(buyer, threadId, { text: 'blocked' })).response.status).toBe(403);
    const after = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limit_events WHERE bucket_key = ?").bind(`order-message-thread:${threadId}`).first()).n;
    await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_user_id = ?').bind(await sellerUserId()).run();
    expect(after).toBe(before);
  });

  it('shows a third person nothing, by any route', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await send(buyer, threadId, { text: 'private words' });
    const unknownId = 'thread-does-not-exist';
    for (const who of [stranger, seller === null ? buyer : stranger]) {
      expect((await read(who, threadId)).response.status).toBe(404);
      expect((await send(who, threadId, { text: 'let me in' })).response.status).toBe(404);
      expect((await api(`/order-threads/${threadId}/read`, who.session({ method: 'POST' }))).response.status).toBe(404);
    }
    // ...and the answer is the one a thread that does not exist gets.
    const missing = await read(stranger, unknownId);
    const notTheirs = await read(stranger, threadId);
    expect(notTheirs.response.status).toBe(missing.response.status);
    expect(notTheirs.body).toEqual(missing.body);
    // A signed-out caller gets nothing either.
    expect((await api(`/order-threads/${threadId}/messages`)).response.status).toBe(401);
    // And nothing lists threads.
    expect((await api('/order-threads', stranger.session())).response.status).toBe(404);
    expect(JSON.stringify((await read(buyer, threadId)).body)).not.toContain(await userId('ot-stranger'));
  });
});

describe('the notice of a message (#5601)', () => {
  const notices = async (who) => (await api('/notifications', who.session())).body.notifications.filter((n) => n.kind === 'order-thread');

  it('raises one notice per unread burst, naming the product and the thread, never the words', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await send(buyer, threadId, { text: 'secret words about my address' });
    await send(buyer, threadId, { text: 'and a second message' });
    const raised = (await notices(seller)).filter((n) => n.refId === threadId);
    expect(raised).toHaveLength(1);
    expect(raised[0].message).toBe('A message about your order of A kettle.');
    expect(JSON.stringify(raised[0])).not.toContain('secret words');
    expect(raised[0].readAt).toBeNull();
    // The sender gets no notice for their own message, and nobody else gets one.
    expect((await notices(buyer)).filter((n) => n.refId === threadId)).toHaveLength(0);
    expect((await notices(stranger)).filter((n) => n.refId === threadId)).toHaveLength(0);
  });

  it('clears the notice when the thread is read, so the next message raises a fresh one; a reply notifies the other side', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await send(buyer, threadId, { text: 'first' });
    expect((await api(`/order-threads/${threadId}/read`, seller.session({ method: 'POST' }))).response.status).toBe(200);
    expect((await notices(seller)).filter((n) => n.refId === threadId).every((n) => n.readAt !== null)).toBe(true);
    await send(buyer, threadId, { text: 'second after the read' });
    expect((await notices(seller)).filter((n) => n.refId === threadId && n.readAt === null)).toHaveLength(1);
    await send(seller, threadId, { text: 'the seller answers' });
    expect((await notices(buyer)).filter((n) => n.refId === threadId)).toHaveLength(1);
  });

  it('raises none for a message that was refused', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?)').bind(await sellerUserId(), await userId('ot-buyer')).run();
    expect((await send(buyer, threadId, { text: 'blocked' })).response.status).toBe(403);
    await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_user_id = ?').bind(await sellerUserId()).run();
    expect((await notices(seller)).filter((n) => n.refId === threadId)).toHaveLength(0);
  });
});

describe('the data export (#5600)', () => {
  it('lists the person\'s own threads with every message, as buyer and as seller', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await send(buyer, threadId, { text: 'for the export' });
    await send(seller, threadId, { text: 'and the answer' });
    const asBuyer = (await api('/auth/export-data', buyer.session())).body.communication.orderThreads.find((t) => t.messages.some((m) => m.text === 'for the export'));
    expect(asBuyer).toMatchObject({ role: 'buyer', otherParty: expect.any(String), product: 'A kettle' });
    expect(asBuyer.messages.map((m) => [m.from, m.text])).toEqual([['you', 'for the export'], ['them', 'and the answer']]);
    const asSeller = (await api('/auth/export-data', seller.session())).body.communication.orderThreads.find((t) => t.messages.some((m) => m.text === 'for the export'));
    expect(asSeller.role).toBe('seller');
    expect((await api('/auth/export-data', stranger.session())).body.communication.orderThreads).toEqual([]);
  });
});

describe('what stops a person writing (#5600)', () => {
  // The sender's allowance is shared by every test that sends as the buyer, so each starts with it unspent.
  beforeEach(async () => { await env.DB.prepare("DELETE FROM rate_limit_events WHERE bucket_key LIKE 'order-message-%'").run(); });

  it('refuses a message after the closing date and names the date; the thread stays readable', async () => {
    const longAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const purchaseId = await order({ deliveredAt: longAgo });
    const { threadId, closed, closesAt } = (await open(buyer, { purchaseId })).body.thread;
    expect(closed).toBe(true);
    expect(closesAt.slice(0, 10)).toBe(new Date(Date.parse(longAgo) + 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
    const refused = await send(seller, threadId, { text: 'too late' });
    expect(refused.response.status).toBe(403);
    expect(refused.body.error).toContain(closesAt.slice(0, 10));
    expect((await read(buyer, threadId)).response.status).toBe(200);
    // An order finished recently is still open.
    const recent = await order({ refundedAt: new Date().toISOString() });
    const open2 = (await open(buyer, { purchaseId: recent })).body.thread;
    expect(open2.closed).toBe(false);
    expect((await send(buyer, open2.threadId, { text: 'still open' })).response.status).toBe(201);
  });

  it('refuses a suspended account, and a closed seller account', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await env.DB.prepare('INSERT INTO closed_sellers (seller_id, user_id) VALUES (?, ?)').bind(seller.sellerId, await sellerUserId()).run();
    const closedSeller = await send(seller, threadId, { text: 'hello' });
    await env.DB.prepare('DELETE FROM closed_sellers WHERE seller_id = ?').bind(seller.sellerId).run();
    expect(closedSeller.response.status).toBe(403);
    await env.DB.prepare("INSERT INTO account_suspensions (suspension_id, user_id, admin_user_id, reason, grace_period_ends_at) VALUES ('ot-susp', ?, ?, 'test', '2999-01-01T00:00:00.000Z')")
      .bind(await userId('ot-buyer'), await userId('ot-buyer')).run();
    expect((await send(buyer, threadId, { text: 'am I suspended' })).response.status).toBe(403);
    await env.DB.prepare("DELETE FROM account_suspensions WHERE suspension_id = 'ot-susp'").run();
    expect((await send(buyer, threadId, { text: 'back again' })).response.status).toBe(201);
  });

  it('keeps a block silent: either person blocking the other stops new messages with the plain sentence, and says nothing of the order', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await send(buyer, threadId, { text: 'before the block' });
    await env.DB.prepare('INSERT INTO user_blocks (blocker_user_id, blocked_user_id) VALUES (?, ?)').bind(await sellerUserId(), await userId('ot-buyer')).run();
    const refused = await send(buyer, threadId, { text: 'after the block' });
    expect(refused.response.status).toBe(403);
    expect(refused.body.error).toBe('You can\u2019t message this person.');
    expect(refused.body.error).not.toMatch(/order|refund|ship/i);
    // The blocker is stopped the same way, and what was said stays readable to both.
    expect((await send(seller, threadId, { text: 'I blocked you' })).response.status).toBe(403);
    expect((await read(buyer, threadId)).body.messages.map((m) => m.text)).toEqual(['before the block']);
    await env.DB.prepare('DELETE FROM user_blocks WHERE blocker_user_id = ?').bind(await sellerUserId()).run();
    expect((await send(buyer, threadId, { text: 'unblocked' })).response.status).toBe(201);
  });

  it('refuses a message to someone who has left', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await env.DB.prepare("UPDATE users SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?").bind(await sellerUserId()).run();
    const refused = await send(buyer, threadId, { text: 'anyone there' });
    await env.DB.prepare('UPDATE users SET deleted_at = NULL WHERE user_id = ?').bind(await sellerUserId()).run();
    expect(refused.response.status).toBe(409);
  });

  it('limits a sender and a thread, and says when the limit lifts', async () => {
    const purchaseId = await order();
    const { threadId } = (await open(buyer, { purchaseId })).body.thread;
    await env.DB.prepare("DELETE FROM rate_limit_events WHERE bucket_key LIKE 'order-message-%'").run().catch(() => {});
    let refusal = null;
    for (let n = 1; n <= 25 && !refusal; n += 1) {
      const out = await send(buyer, threadId, { text: `burst ${n}` });
      if (out.response.status === 429) refusal = out;
    }
    expect(refusal).not.toBeNull();
    // The numbers come from the server (limit and when it lifts), never a second copy in the client.
    expect(refusal.body).toMatchObject({ limit: 20, windowSeconds: 900 });
    expect(refusal.body.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('a person who deletes their account (#5604)', () => {
  it('takes what they wrote with them; what the other person wrote stays, and a thread left empty goes', async () => {
    const leaver = await signupBuilder('ot-leaver');
    const leaverId = (await api('/auth/me', leaver.session())).body.user.userId;
    // Two orders of the leaver's as a buyer, from the fixture seller.
    async function leaverOrder() {
      counter += 1;
      const id = `ot-leaver-purchase-${counter}`;
      await env.DB.prepare(`
        INSERT INTO purchases (purchase_id, instance_id, template_id, seller_id, builder_id, unit_price_cents, quantity, total_cents,
          commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, buyer_user_id, seller_user_id, product_name, seller_name)
        VALUES (?, 'ot-i', 'ot-t', ?, ?, 500, 1, 500, 10, 5, 5, ?, ?, ?, 'A lamp', 'Kettle House')
      `).bind(id, seller.sellerId, leaver.builderId, `pi_leaver_${counter}`, leaverId, await sellerUserId()).run();
      return id;
    }
    const both = (await open(leaver, { purchaseId: await leaverOrder() })).body.thread.threadId;
    await send(leaver, both, { text: 'I am about to leave' });
    await send(seller, both, { text: 'the seller wrote this too' });
    const alone = (await open(leaver, { purchaseId: await leaverOrder() })).body.thread.threadId;
    await send(leaver, alone, { text: 'nobody answered' });
    const { cascadeDeleteAccount } = await import('./index.js');
    await cascadeDeleteAccount(env.DB, leaverId, env);
    const left = (await env.DB.prepare('SELECT text FROM order_messages WHERE thread_id = ?').bind(both).all()).results.map((r) => r.text);
    expect(left).toEqual(['the seller wrote this too']);
    expect(await env.DB.prepare('SELECT 1 AS x FROM order_threads WHERE thread_id = ?').bind(alone).first()).toBeNull();
    expect(await env.DB.prepare('SELECT 1 AS x FROM order_threads WHERE thread_id = ?').bind(both).first()).not.toBeNull();
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM order_messages WHERE sender_user_id = ?').bind(leaverId).first()).n).toBe(0);
  });
});
