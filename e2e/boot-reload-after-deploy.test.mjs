// #6055: a page opened in the minute after a deploy can be the previous build's page, naming build files the new deploy
// no longer holds. They answer 404 and nothing of the app runs; the opening screen used to stand still for good. The head
// script (public/viewport-refresh.js) now says so and asks for the page again by itself, at most twice, then offers Try
// again. This answers the real built page's own files with 404, as a deploy does, and reads what a person is shown:
//   1. the main script gone once: the notice, one reload by itself, and the app opens;
//   2. the script and the stylesheet gone for good: two reloads, then one sentence with Try again, readable with no
//      stylesheet at all; Try again opens the app once the files are back.
import { launchPage, finish } from './helpers.mjs';

const { browser, page, errors } = await launchPage({ promptAnswer: 'Boot Reload Tester', viewport: { width: 390, height: 844 } });
let pass = true;
const check = (ok, msg) => { if (!ok) { pass = false; console.log(`FAIL check: ${msg}`); } };
const origin = new URL(page.url()).origin;

const html = await (await page.request.get(origin + '/')).text();
const entry = html.match(/<script type="module"[^>]*src="(\/assets\/[^"]+\.js)"/)?.[1];
const stylesheet = html.match(/<link rel="stylesheet"[^>]*href="(\/assets\/[^"]+\.css)"/)?.[1];
check(Boolean(entry) && Boolean(stylesheet), `the page names its main script and its stylesheet (${entry}, ${stylesheet})`);

const GETTING = 'higglehaven was updated a moment ago. Getting the new version.';
const COULD_NOT = 'higglehaven was updated a moment ago, and this page could not get the new version. Try again in a minute.';
// The app has run when its main script has left its first start-up mark (src/ui/startupMarks.js) in a document that
// shows no notice. (Signed out, the opening screen itself stays up behind the sign-in sheet, so it is no sign.)
const appOpened = () => page.waitForFunction(() => !document.getElementById('boot-notice')
  && performance.getEntriesByType('mark').some((mark) => mark.name.startsWith('hh:')), null, { timeout: 45000 }).then(() => true, () => false);
const noticeNow = () => page.evaluate(() => {
  const notice = document.getElementById('boot-notice');
  if (!notice) return null;
  const box = notice.getBoundingClientRect();
  const style = getComputedStyle(notice);
  return {
    text: document.getElementById('boot-notice-text')?.textContent ?? null,
    retry: Boolean(document.getElementById('boot-notice-retry')),
    covers: box.left <= 0 && box.top <= 0 && box.right >= innerWidth && box.bottom >= innerHeight,
    background: style.backgroundColor,
    onTop: document.elementFromPoint(innerWidth / 2, 20) === notice || notice.contains(document.elementFromPoint(innerWidth / 2, 20)),
  };
});
const documents = [];
page.on('response', (response) => {
  if (response.request().resourceType() === 'document' && new URL(response.url()).pathname === '/') documents.push(Date.now());
});

// 1. The main script answers 404 once (the page a person was given is the previous build's), then is there.
let scriptFailuresLeft = 1;
await page.route(`${origin}${entry}`, (route) => {
  if (scriptFailuresLeft > 0) { scriptFailuresLeft -= 1; return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }); }
  return route.continue();
});
documents.length = 0;
await page.goto(origin, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#boot-notice', { timeout: 10000 }).catch(() => {});
const once = await noticeNow();
check(once?.text === GETTING && once.retry === false, `with its main script gone the page says it is getting the new version, with no button (${JSON.stringify(once)})`);
check(once?.covers === true && once.onTop === true, `the notice covers the screen, above the opening screen (${JSON.stringify(once)})`);
const openedAfterOne = await appOpened();
check(openedAfterOne, 'the page asked for itself again and the app opened, with nothing tapped');
check(documents.length === 2, `exactly one reload was made (documents asked for: ${documents.length})`);
if (documents.length === 2) check(documents[1] - documents[0] >= 3500, `the reload waited about four seconds (${documents[1] - documents[0]} ms)`);
await page.unroute(`${origin}${entry}`);

// 2. The script and the stylesheet are gone for good. A fresh tab's count: the first case left one reload on record.
await page.evaluate(() => sessionStorage.removeItem('higglehaven.bootReload'));
let gone = true;
const goneHandler = (route) => (gone ? route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }) : route.continue());
await page.route(`${origin}${entry}`, goneHandler);
await page.route(`${origin}${stylesheet}`, goneHandler);
documents.length = 0;
await page.goto(origin, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#boot-notice', { timeout: 10000 }).catch(() => {});
const first = await noticeNow();
check(first?.text === GETTING && first.retry === false, `first try: getting the new version (${JSON.stringify(first)})`);
check(first?.covers === true && first.background === 'rgb(238, 244, 224)', `with no stylesheet the notice still covers the screen in the page's own pale green (${JSON.stringify(first)})`);
// Two reloads by itself (4 s, then 12 s), then it stops and offers Try again.
await page.waitForSelector('#boot-notice-retry', { timeout: 40000 }).catch(() => {});
const stopped = await noticeNow();
check(stopped?.text === COULD_NOT && stopped.retry === true, `after two reloads it says it could not, and offers Try again (${JSON.stringify(stopped)})`);
check(documents.length === 3, `two reloads were made, no more (documents asked for: ${documents.length})`);
await page.waitForTimeout(15000);
check(documents.length === 3, `and it does not reload again while it waits to be asked (documents asked for: ${documents.length})`);
// The files are back (the new page names files that exist): Try again opens the app.
gone = false;
await page.click('#boot-notice-retry');
const openedAfterRetry = await appOpened();
check(openedAfterRetry, 'Try again opens the app once the files are there');
check(documents.length === 4, `Try again asked for the page once (documents asked for: ${documents.length})`);

// The 404s this test answered with are logged by the browser; anything else is a real page error.
const expected = (message) => /Failed to load resource: the server responded with a status of 404/.test(message);
const unexpected = errors.filter((message) => !expected(message));
console.log(`NOTE: the browser logged ${errors.length - unexpected.length} "404" lines for the files this test took away`);
await finish(browser, {
  pass: pass && unexpected.length === 0,
  label: '#6055: a page whose build files are gone says so, reloads by itself at most twice, then offers Try again',
  errors: unexpected,
});
