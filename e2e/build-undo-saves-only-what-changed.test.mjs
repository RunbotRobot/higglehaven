// #5594 (owner: "It looks like build mode has only a single undo possible in its history"). The history was fifty steps deep all
// along. What made it read as one: every Undo and Redo sent every product on the lándlet back to the server, a hundred to a
// request, and both buttons stayed greyed until the last request returned. On a lándlet of nine hundred bricks that is nine
// requests in a row, and a second tap on Undo in that time did nothing. Undo and Redo now save only what the jump changes.
// This places three products, walks the history back and forward, and reads every save the page sends while it does. 390x844.
import { launchPage, chooseIdentity, claimLandlet, finish } from './helpers.mjs';

const LABEL = 'Undo Saves Only What Changed';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL, viewport: { width: 390, height: 844 } });
await chooseIdentity(page, { mode: 'build', label: LABEL, isNew: true });
await claimLandlet(page);
await page.waitForTimeout(800);

let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const placedCount = () => page.evaluate(() => window.__testProductScreenPositions().length);
const undoState = () => page.evaluate(() => ({ undo: !document.getElementById('undo-btn').disabled, redo: !document.getElementById('redo-btn').disabled }));

const place = async (x, y) => {
  await page.click('#add-item-btn');
  await page.waitForSelector('#catalog-picker.visible', { timeout: 10000 });
  await page.locator('#catalog-picker-grid button').filter({ hasText: 'Tree' }).click();
  await page.waitForTimeout(300);
  await page.mouse.click(x, y);
  await page.waitForTimeout(900);
};
await place(120, 380);
await place(270, 380);
await place(195, 560);
check((await placedCount()) === 3, `three products are placed (${await placedCount()})`);
await page.waitForTimeout(1500); // their own saves have gone

// Every save from here on: which route, and how many products it carried.
const saves = [];
page.on('request', (request) => {
  const url = new URL(request.url());
  if (!url.pathname.startsWith('/api/instances') || request.method() === 'GET') return;
  let carried = 1;
  try { carried = JSON.parse(request.postData() || '{}').instances?.length ?? JSON.parse(request.postData() || '{}').instanceIds?.length ?? 1; } catch { /* a body that is not JSON carries one */ }
  saves.push({ method: request.method(), path: url.pathname, carried });
});

// Three taps on Undo, each as soon as the button is lit again, take the three placements back one at a time.
for (let step = 1; step <= 3; step += 1) {
  await page.waitForFunction(() => !document.getElementById('undo-btn').disabled, null, { timeout: 5000 });
  await page.click('#undo-btn');
  await page.waitForFunction((want) => window.__testProductScreenPositions().length === want, 3 - step, { timeout: 5000 }).catch(() => {});
  check((await placedCount()) === 3 - step, `Undo ${step} takes one placement back (${await placedCount()} left)`);
}
await page.waitForFunction(() => document.getElementById('undo-btn').disabled && !document.getElementById('redo-btn').disabled, null, { timeout: 5000 }).catch(() => {});
check(JSON.stringify(await undoState()) === JSON.stringify({ undo: false, redo: true }), `after three Undos, Undo is greyed and Redo is lit (${JSON.stringify(await undoState())})`);

for (let step = 1; step <= 3; step += 1) {
  await page.waitForFunction(() => !document.getElementById('redo-btn').disabled, null, { timeout: 5000 });
  await page.click('#redo-btn');
  await page.waitForFunction((want) => window.__testProductScreenPositions().length === want, step, { timeout: 5000 }).catch(() => {});
  check((await placedCount()) === step, `Redo ${step} puts one placement back (${await placedCount()} placed)`);
}
await page.waitForTimeout(1500);

// What was sent: each Undo removes one product and each Redo makes one again. A product the jump left as it stood is never
// sent. Before #5594 each of these six jumps also sent a PUT /instances/batch naming every product still standing.
const updates = saves.filter((save) => save.method === 'PUT');
check(updates.length === 0, `no product that an Undo or Redo left as it stood was saved again (${JSON.stringify(updates)})`);
const removals = saves.filter((save) => save.method === 'DELETE' || save.path.endsWith('/batch-delete'));
const creations = saves.filter((save) => save.method === 'POST' && !save.path.endsWith('/batch-delete'));
check(removals.length === 3 && removals.every((save) => save.carried === 1), `three removals of one product each (${JSON.stringify(removals)})`);
check(creations.length === 3 && creations.every((save) => save.carried === 1), `three creations of one product each (${JSON.stringify(creations)})`);
console.log('NOTE: saves sent by three Undos and three Redos:', JSON.stringify(saves));

// ---- Three quick taps, on a slow connection: none is lost ----
// Every save now takes 700 ms to reach the server. The buttons used to be greyed for the length of a save, and a greyed button
// takes no tap, so three taps a fifth of a second apart undid one step. Now a tap that arrives during a save waits its turn, and
// the taps that arrived meanwhile are taken in one jump. The taps are raw touches on the button's own place, not Playwright's
// click, which would politely wait for the button to be lit.
await page.route('**/api/instances/batch', async (route) => {
  await new Promise((resolve) => setTimeout(resolve, 700));
  await route.continue().catch(() => {});
});
const centreOf = (selector) => page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, selector);
const tapThrice = async (selector) => {
  const at = await centreOf(selector);
  for (let i = 0; i < 3; i += 1) {
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(200);
  }
};
saves.length = 0;
await tapThrice('#undo-btn');
const allBack = await page.waitForFunction(() => window.__testProductScreenPositions().length === 0, null, { timeout: 8000 }).then(() => true).catch(() => false);
check(allBack, `three quick taps on Undo take all three placements back (${await placedCount()} left)`);
await page.waitForFunction(() => document.getElementById('undo-btn').disabled && !document.getElementById('redo-btn').disabled, null, { timeout: 8000 }).catch(() => {});
check(JSON.stringify(await undoState()) === JSON.stringify({ undo: false, redo: true }), `then Undo is greyed and Redo lit (${JSON.stringify(await undoState())})`);
await page.waitForTimeout(2500); // the delayed saves have landed
const quickRemovals = saves.filter((save) => save.method === 'DELETE');
check(quickRemovals.reduce((sum, save) => sum + save.carried, 0) === 3 && quickRemovals.length <= 2, `the three removals went in at most two saves: the first tap's, then the two that waited as one (${JSON.stringify(quickRemovals)})`);

await tapThrice('#redo-btn');
const allAgain = await page.waitForFunction(() => window.__testProductScreenPositions().length === 3, null, { timeout: 8000 }).then(() => true).catch(() => false);
check(allAgain, `three quick taps on Redo put all three back (${await placedCount()} placed)`);
await page.waitForTimeout(3000);
await page.unroute('**/api/instances/batch');
console.log('NOTE: saves sent by three quick Undos and three quick Redos on a slow connection:', JSON.stringify(saves));

// The server holds what the page shows: asked directly, as the page would ask on its next load.
const stored = await page.evaluate(async () => {
  const getJson = async (path) => (await fetch(path, { credentials: 'same-origin' })).json();
  const me = (await getJson('/api/builders/me')).builder ?? (await getJson('/api/builders/me'));
  const lands = await getJson(`/api/landlets?status=claimed&ownerBuilderId=${encodeURIComponent(me.builderId)}&limit=100`);
  const landletId = (lands.landlets ?? lands)[0]?.landletId;
  const list = await getJson(`/api/instances?landletId=${encodeURIComponent(landletId)}`);
  return { landletId, count: (list.instances ?? []).length };
});
check(stored.count === 3, `the server holds all three products (${JSON.stringify(stored)})`);

await finish(browser, { pass, label: '#5594: Undo and Redo save only what they change, so the next tap is answered at once', errors });
