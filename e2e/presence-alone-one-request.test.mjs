// #5676 (leaf of #5654): a person alone used to send two presence requests every three seconds, a report of where they stand
// and a question about who is near, and the answer to the second was "nobody" for as long as they were alone. Now the report
// asks the question too (`"nearby": true`), and the page sends no GET of its own until an answer names someone. This stands one
// person on a lándlet, reads what the page sends, then brings a second person in (reported through the API, standing still) and
// checks that the first sees them and goes back to the usual two requests.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL_A = 'Alone One Request A';
const LABEL_B = 'Alone One Request B';
const LANDLET_ID = 'alone-one-request-landlet';

const sessionA = await launchPage({ promptAnswer: LABEL_A });
const sessionB = await launchPage({ promptAnswer: LABEL_B });
const pageA = sessionA.page;
const pageB = sessionB.page;
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };

// One retry: under load a fetch inside the page can fail outright (see multiplayer-presence.test.mjs, #1881).
async function fetchJson(page, path, options) {
  return page.evaluate(async ([p, opts]) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetch(p, opts);
        return { status: res.status, body: await res.json() };
      } catch (err) {
        if (attempt > 0) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }, [path, options]);
}

await chooseIdentity(pageA, { mode: 'build', label: LABEL_A, isNew: true });
const builderA = (await fetchJson(pageA, '/api/builders/me')).body.builder;
const created = await fetchJson(pageA, '/api/landlets', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Alone One Request', areaM2: 1000, status: 'claimed', ownerBuilderId: builderA.builderId }),
});
check(created.status === 201, `the lándlet is made (${created.status})`);

// Every presence request A's page sends from here on.
const sent = [];
pageA.on('request', (request) => {
  if (new URL(request.url()).pathname !== '/api/presence') return;
  let asks = false;
  if (request.method() === 'POST') { try { asks = JSON.parse(request.postData() || '{}').nearby === true; } catch { /* not JSON */ } }
  sent.push({ at: Date.now(), method: request.method(), asks });
});
const since = (t) => sent.filter((r) => r.at >= t);

// A enters Shop (the same reload-and-land steps as multiplayer-presence.test.mjs) and stands alone.
await pageA.reload({ waitUntil: 'networkidle' });
await pageA.waitForSelector('body.shop-ready', { timeout: 15000 });
await pageA.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });
await pageA.evaluate(() => window.__testToggleShopFlight());
await pageA.waitForTimeout(6000); // landed, the first poll answered "nobody", and the next report has asked

const aloneFrom = Date.now();
await pageA.waitForTimeout(10000);
const alone = since(aloneFrom);
const gets = alone.filter((r) => r.method === 'GET').length;
const asking = alone.filter((r) => r.method === 'POST' && r.asks).length;
const plain = alone.filter((r) => r.method === 'POST' && !r.asks).length;
console.log(`NOTE: ten seconds standing alone: ${alone.length} presence requests (${gets} GET, ${asking} reports that ask, ${plain} plain reports)`);
check(gets === 0, `a person alone sends no poll of their own (${gets} GET in ten seconds)`);
check(asking >= 2 && asking <= 5, `their heartbeat asks who is near, about every three seconds (${asking} in ten seconds)`);
check(plain === 0, `and every report asks while they are alone (${plain} plain)`);
check(alone.length <= 5, `so ten seconds alone is at most five requests, where it was about seven (${alone.length})`);

// B arrives: a verified second account reporting a place on the same lándlet, standing still, kept fresh for a while.
await chooseIdentity(pageB, { mode: 'build', label: LABEL_B, isNew: true });
const builderB = (await fetchJson(pageB, '/api/builders/me')).body.builder;
const reportB = () => fetchJson(pageB, '/api/presence', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ x: 2, y: 2, z: 0, heading: 0, landletId: LANDLET_ID, flying: false }),
});
const arrivedAt = Date.now();
check((await reportB()).status === 200, 'the second person reports a place on the same lándlet');
const keepFresh = setInterval(() => { reportB().catch(() => {}); }, 2500);
const seen = await pageA.waitForFunction((id) => (window.__shopOtherAvatars ?? []).some((a) => a.builderId === id), builderB.builderId, { timeout: 12000 }).then(() => true).catch(() => false);
const seenAfterMs = Date.now() - arrivedAt;
check(seen, `the first person sees the second (after ${seenAfterMs} ms)`);
check(seenAfterMs <= 6000, `within about one heartbeat and its answer (${seenAfterMs} ms)`);

// With someone near, the page is back to its usual two requests: a poll a second, and plain reports.
const togetherFrom = Date.now();
await pageA.waitForTimeout(5000);
const together = since(togetherFrom);
const getsTogether = together.filter((r) => r.method === 'GET').length;
const askingTogether = together.filter((r) => r.method === 'POST' && r.asks).length;
console.log(`NOTE: five seconds with someone near: ${getsTogether} GET, ${askingTogether} reports that ask, ${together.filter((r) => r.method === 'POST' && !r.asks).length} plain reports`);
check(getsTogether >= 3, `with someone near the poll is back at its usual rate (${getsTogether} GET in five seconds)`);
check(askingTogether === 0, `and the report no longer asks (${askingTogether})`);
clearInterval(keepFresh);

const errors = [...sessionA.errors, ...sessionB.errors];
await sessionB.browser.close();
await finish(sessionA.browser, { pass, label: '#5676: a person alone asks who is near in the report itself, and sees whoever arrives', errors });
