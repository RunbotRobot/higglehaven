// #5602 (leaf 3 of #5596): an order's messages are a leaf of the bud. The Orders leaf offers "Message the buyer" on an order
// that moved money (not on a free one); the thread opens as the next leaf, shows what was said oldest first as plain text,
// sends a new line, says the server's own words when it refuses, hides the box once the thread is closed, and Back returns
// to Orders. The API is mocked here: the real routes are walked by worker/order-threads.test.js.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Order Thread Tester';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
await page.waitForSelector('#account-menu-toggle', { state: 'visible', timeout: 30000 });

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
await page.route('**/api/purchases?mine=seller', (route) => json(route, {
  totalCount: 2,
  nextCursor: null,
  purchases: [
    { purchaseId: 'p-paid', productName: 'Garden Gnome', buyerLabel: 'Ada', quantity: 1, totalCents: 1500, builderShareCents: 100, createdAt: '2026-11-18T12:00:00Z', refundedAt: null, paidOutAt: null, paymentIntentId: null, isDigitalGood: false },
    { purchaseId: 'p-free', productName: 'Free Pebble', buyerLabel: 'Grace', quantity: 1, totalCents: 0, builderShareCents: 0, createdAt: '2026-11-17T12:00:00Z', refundedAt: null, paidOutAt: null, paymentIntentId: null, isDigitalGood: false },
  ],
}));
const thread = { threadId: 't1', role: 'seller', otherPartyName: 'Ada', otherPartyGone: false, productName: 'Garden Gnome', lineCount: 1, openedAt: '2026-11-18T12:05:00Z', lastMessageAt: '2026-11-18T12:06:00Z', unreadCount: 1, closesAt: null, closed: false };
const sent = [];
let readCalls = 0;
let refuseNext = 'The seller account is closed.';
await page.route('**/api/order-threads', (route) => json(route, { thread }));
await page.route('**/api/order-threads/t1/messages', async (route) => {
  if (route.request().method() === 'GET') {
    return json(route, { thread, messages: [
      { messageId: 'm2', fromMe: true, text: 'It ships tomorrow.', createdAt: '2026-11-18T12:06:00Z', readAt: null },
      { messageId: 'm1', fromMe: false, text: 'Is it <b>painted</b>? https://example.com', createdAt: '2026-11-18T12:05:00Z', readAt: '2026-11-18T12:06:00Z' },
    ], nextCursor: null });
  }
  const body = route.request().postDataJSON();
  sent.push(body);
  if (refuseNext) {
    const message = refuseNext;
    refuseNext = null;
    return json(route, { error: message, code: 'order_thread_closed' }, 403);
  }
  return json(route, { message: { messageId: 'm3', fromMe: true, text: body.text, createdAt: '2026-11-18T12:07:00Z', readAt: null } }, 201);
});
const reported = [];
let blockCalls = 0;
await page.route('**/api/order-threads/t1/report', (route) => { reported.push(route.request().postDataJSON()); return json(route, { reportId: 'r1' }, 201); });
await page.route('**/api/order-threads/t1/block', (route) => { blockCalls += 1; return json(route, { blocked: true }, 201); });
await page.route('**/api/order-threads/t1/read', (route) => { readCalls += 1; return json(route, { ok: true }); });

async function openOrders() {
  const expanded = await page.evaluate(() => document.getElementById('account-menu-panel')?.classList.contains('expanded'));
  if (!expanded) await page.click('#account-menu-toggle');
  await page.click('#bud-petal-sell-orders');
  await page.waitForSelector('#bud-leaf-orders .product-sale-row', { timeout: 15000 });
}
await openOrders();
const buttons = await page.locator('#bud-leaf-orders .product-sale-row-message-btn').count();
console.log('Message buttons (should be 1, only on the paid order):', buttons);
await page.click('#bud-leaf-orders .product-sale-row-message-btn');
await page.waitForSelector('#bud-leaf-order-thread .order-thread-row', { timeout: 10000 });
const texts = await page.locator('#bud-leaf-order-thread .order-thread-text').allInnerTexts();
const asText = await page.locator('#bud-leaf-order-thread .order-thread-text b').count();
const mine = await page.locator('#bud-leaf-order-thread .order-thread-row.sent').count();
const heading = await page.locator('#bud-leaf-order-thread .order-thread-product').innerText();
console.log('Messages oldest first (should be the buyer\'s then mine):', texts, '; markup drawn as tags (should be 0):', asText, '; mine (should be 1):', mine, '; heading:', heading);
await page.waitForFunction(() => true);
console.log('Marked read (should be 1):', readCalls);

await page.fill('#bud-leaf-order-thread .order-thread-input', 'Thanks, one more question.');
await page.click('#bud-leaf-order-thread .order-thread-send');
await page.waitForSelector('#bud-leaf-order-thread .orders-note.error', { timeout: 5000 });
const refusal = await page.locator('#bud-leaf-order-thread .orders-note.error').innerText();
const stillThere = await page.inputValue('#bud-leaf-order-thread .order-thread-input');
const formHidden = await page.locator('#bud-leaf-order-thread .order-thread-form').isHidden();
console.log('Refusal shows the server\'s words (should read "The seller account is closed."):', refusal, '; draft kept (should be true):', stillThere === 'Thanks, one more question.', '; closed refusal hides the box (should be true):', formHidden);

await page.click('#bud-leaf-order-thread .order-thread-back');
await page.waitForSelector('#bud-leaf-orders .product-sale-row', { timeout: 10000 });
await page.click('#bud-leaf-orders .product-sale-row-message-btn');
await page.waitForSelector('#bud-leaf-order-thread .order-thread-row', { timeout: 10000 });
await page.fill('#bud-leaf-order-thread .order-thread-input', 'Second try.');
await page.click('#bud-leaf-order-thread .order-thread-send');
await page.waitForFunction(() => document.querySelectorAll('#bud-leaf-order-thread .order-thread-row').length === 3, null, { timeout: 5000 });
const cleared = await page.inputValue('#bud-leaf-order-thread .order-thread-input');
const fits = await page.locator('#bud-leaf-order-thread').evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight;
});
console.log('Sent text', sent.map((s) => s.text), '; keys all valid (should be true):', sent.every((s) => /^[A-Za-z0-9_-]{8,100}$/.test(s.idempotencyKey)), '; box cleared (should be true):', cleared === '', '; leaf fits the screen (should be true):', fits);

// #5603: Report is offered only under the other person's message, and Block under the thread; each is confirmed in the in-app modal.
const reportButtons = await page.locator('#bud-leaf-order-thread .order-thread-report').count();
await page.click('#bud-leaf-order-thread .order-thread-report');
await page.waitForSelector('#confirm-modal.visible', { timeout: 5000 });
await page.click('#confirm-modal-confirm-btn');
await page.waitForFunction(() => document.querySelector('#bud-leaf-order-thread .order-thread-report')?.disabled === true, null, { timeout: 8000 });
const reportedWords = await page.locator('#bud-leaf-order-thread .order-thread-report').innerText();
await page.waitForSelector('#confirm-modal.visible', { state: 'hidden', timeout: 8000 }).catch(() => {});
await page.click('#bud-leaf-order-thread .order-thread-block');
await page.waitForSelector('#confirm-modal.visible', { timeout: 5000 });
await page.click('#confirm-modal-confirm-btn');
await page.waitForFunction(() => document.querySelector('#bud-leaf-order-thread .order-thread-block')?.disabled === true, null, { timeout: 8000 });
console.log('Report buttons (should be 1, under the buyer\'s line only):', reportButtons, '; reported', reported, '; word', reportedWords, '; block calls (should be 1):', blockCalls);

const pass = buttons === 1 && reportButtons === 1 && reported.length === 1 && reported[0].messageId === 'm1' && reportedWords === 'Reported' && blockCalls === 1 && texts.join('|') === 'Is it <b>painted</b>? https://example.com|It ships tomorrow.' && asText === 0 && mine === 1
  && /Garden Gnome/.test(heading) && readCalls >= 1 && refusal === 'The seller account is closed.' && stillThere === 'Thanks, one more question.' && formHidden
  && sent.length === 2 && sent[1].text === 'Second try.' && sent.every((s) => /^[A-Za-z0-9_-]{8,100}$/.test(s.idempotencyKey)) && cleared === '' && fits && errors.length === 0;
await finish(browser, { pass, label: '#5602: an order\'s messages are a leaf, opened from Orders', errors });
