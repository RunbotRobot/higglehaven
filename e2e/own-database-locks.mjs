// A walk that reads the local database by hand while its page is open (`wrangler d1 execute --local` is a second process on the
// file the server has open) can lock the file under one of the page's background requests. The server answers that one request
// 500 and says so in its own output, and the page logs the 500. That is the walk's hand on the database, not the app: it failed
// PR #5956's run twice with every money check passing, and made main red at fbe5a72 (run 52829138684, #6058).
//
// So a walk whose page parts and database reads are interleaved judges its page's errors with this: a 5xx line is set aside
// only when the server's own output says the database was locked, at most one for each time it says so; any other 5xx, or
// one more than the locks account for, still counts. (A walk whose page part ends before its first read simply judges the
// page there instead: the bank payment, held-sale and earnings walks do.)
//
// No imports, so the unit tests can run it (scripts/own-database-locks.test.mjs).

// Both sentences the local server has said for a request that failed this way; each is said once per such request.
const LOCKED = /D1_ERROR: (?:database is locked|Failed to get session commit token)/g;
const SERVER_ERROR_LINE = /Failed to load resource: the server responded with a status of 5\d\d/;
const REFUSAL_LINE = /Failed to load resource: the server responded with a status of 40[1234]/;

// `pageErrors`: what the pages logged. `serverFailures`: every 5xx a page was answered, by name (the browser's own console line
// for one carries no route). `serverLog`: the local server's output so far. Returns the errors that still count, and a note to
// print when any request was answered 5xx.
export function pageErrorsApartFromOwnLocks({ pageErrors, serverFailures = [], serverLog = '' }) {
  const lockedTimes = (String(serverLog).match(LOCKED) || []).length;
  let setAside = 0;
  const errors = pageErrors.filter((text) => {
    if (REFUSAL_LINE.test(text)) return false;
    if (SERVER_ERROR_LINE.test(text) && setAside < lockedTimes && serverFailures.length <= lockedTimes) { setAside += 1; return false; }
    return true;
  });
  const note = serverFailures.length
    ? `NOTE: ${serverFailures.length} request(s) of a page were answered 5xx (${serverFailures.join('; ')}); the server's output says the database was locked ${lockedTimes} time(s) by this walk's own reads, so ${setAside} were set aside`
    : null;
  return { errors, lockedTimes, setAside, note };
}
