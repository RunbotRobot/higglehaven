// Land acquisition auctions (docs/SPEC.md §5, docs/API.md's "Land
// acquisition auctions") — Settings' Build tab, alongside Land Cap. Two independent
// browser pages stand in for two different builders, the same pattern
// e2e/bundle-sharing.test.mjs already uses, since bidding is inherently a
// two-party interaction. Covers starting a voluntary auction, placing a
// bid, and the seller's resulting new-bid notification, all through the
// real UI end to end. Resolution itself (ownership
// transfer, dállers payout, greenbelt release) is NOT covered here — every
// path requires the auction to actually be past its end time, and the
// shortest duration the API accepts is 1 hour (matching the spec's own
// 24-hour default), so waiting for a real one isn't practical in an e2e
// run. That's covered instead by worker/commerce.test.js, which can set
// ends_at into the past directly via the D1 test binding.
import { launchPage, chooseIdentity, claimLandlet, openAccountMenu, finish, createGreenbeltLandletAsAdmin, grantLandCapHeadroomAsAdmin, grantHigglesAsAdmin } from './helpers.mjs';

const SELLER = 'Auction Seller';
const BIDDER = 'Auction Bidder';

const sellerSession = await launchPage({ promptAnswer: SELLER });
const bidderSession = await launchPage({ promptAnswer: BIDDER });

// --- Seller: claim a landlet, start an auction with a custom starting bid. ---
const sellerPage = sellerSession.page;
await chooseIdentity(sellerPage, { mode: 'build', label: SELLER, isNew: true });
await claimLandlet(sellerPage);

await openAccountMenu(sellerPage);
await sellerPage.click('#settings-btn');
await sellerPage.waitForSelector('#settings-modal.visible', { timeout: 5000 });
// #2437 -> #2547: this panel's render (renderAuctionSection, src/main.js)
// involves two sequential awaited round-trips (fetchAllLandlets then
// fetchAuctions, both via the local wrangler dev worker) before
// .auction-start-form appears -- a flat margin on the form's own
// visibility was bumped once already (10000ms -> 30000ms by #2437) and
// still wasn't enough under current CI load (#2547), the same
// repeat-offender shape #2400/#2499/#2544 already converted elsewhere in
// this suite. Waiting directly on the GET /auctions response that
// immediately precedes the form's (synchronous) DOM append covers both
// round-trips' real latency with one long, contention-tolerant margin --
// whatever fetchAllLandlets itself took, this wait simply hasn't resolved
// yet. `landletId=` in the query distinguishes this fetchAuctions call
// (renderForLandlet, scoped to one landlet) from the sibling
// fetchAllAuctions call renderAuctionList fires concurrently for the
// Active Auctions list below (world-wide, no landletId).
// #2593: 60000ms stopped being enough under further CI-load growth --
// timed out on an entirely unrelated PR (#2572) and passed clean on a
// local re-run of the exact same commit, confirming a load-dependent
// margin issue rather than a real claim/auction-flow regression. Widened
// to 120000ms, same mitigation shape as #2570/#2589's own margin bumps
// for this fleet's well-established runner-load-margin flakes.
const [auctionsForLandletResponse] = await Promise.all([
  sellerPage.waitForResponse(
    (response) => response.request().method() === 'GET' &&
      response.url().includes('/auctions') && response.url().includes('landletId='),
    { timeout: 120000 },
  ),
  sellerPage.click('.settings-tab-btn[data-section="build"]'),
]);
if (!auctionsForLandletResponse.ok()) {
  throw new Error(`land-auctions: auctions-for-landlet fetch failed (${auctionsForLandletResponse.status()})`);
}
const startForm = sellerPage.locator('.auction-start-form');
await startForm.waitFor({ timeout: 5000 });
await startForm.locator('input').nth(0).fill('10'); // starting bid $10
await startForm.locator('input').nth(1).fill('1'); // duration 1 hour
await sellerPage.click('.auction-start-btn');
// #2607: .auction-row alone is ambiguous -- the sibling Active Auctions
// list (listField) also renders plain .auction-row elements for every
// site-wide active auction. .auction-row-mine is the picker's own
// "your auction is live" row's own, distinct class.
await sellerPage.waitForFunction(
  () => document.querySelector('.auction-row-mine')?.textContent.includes('Your auction is live'),
  null,
  { timeout: 30000 },
);
// #4897: the line under Sell your lándlet only says it is live; its numbers are in the seller's own Active auctions row.
await sellerPage.waitForFunction(() => document.querySelector('.auction-list .auction-row')?.textContent.includes('$10.00'), null, { timeout: 30000 });
const sellerOwnAuctionText = (await sellerPage.locator('.auction-row-mine').first().textContent()) + ' | ' + (await sellerPage.locator('.auction-list .auction-row').first().textContent());
console.log('seller\'s own auction row (should mention "Your auction is live" and "$10.00"):', sellerOwnAuctionText);

// Reopening Start doesn't offer a second form — the landlet already has
// an active auction.
const startFormGoneAfterStarting = await sellerPage.locator('.auction-start-form').count();
console.log('start form gone once an auction is already live (should be 0):', startFormGoneAfterStarting);

await sellerPage.click('#settings-close-btn');
await sellerPage.waitForTimeout(300);

// --- Bidder: a completely separate builder with their own landlet — owning
// land doesn't stop you from bidding on someone else's auction. ---
const bidderPage = bidderSession.page;
await chooseIdentity(bidderPage, { mode: 'build', label: BIDDER, isNew: true });
await claimLandlet(bidderPage);

// #489: land cap now gates auction bidding — the bidder here already owns
// their own claimed landlet (the whole point of this test being "owning
// land doesn't stop you from bidding"), so bidding on the seller's landlet
// too now needs real headroom first (see grantLandCapHeadroomAsAdmin's own
// comment); not what this suite is actually testing. #629: bidding also
// now needs the bidder to actually hold enough higgles to cover their bid
// — a fresh builder starts at 0, so the same "not what this suite is
// testing" fixture grant applies to balance too.
const bidderBuilderId = await bidderPage.evaluate(() => fetch('/api/builders/me').then((r) => r.json()).then((body) => body.builder.builderId));
await grantLandCapHeadroomAsAdmin(bidderBuilderId);
await grantHigglesAsAdmin(bidderBuilderId);

await openAccountMenu(bidderPage);
await bidderPage.click('#settings-btn');
await bidderPage.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await bidderPage.click('.settings-tab-btn[data-section="build"]');
// Sell your lándlet is itself gated behind an async fetch (a "Loading…"
// placeholder until it resolves — see renderStartSection in src/main.js) —
// wait for the actual form rather than guessing a fixed delay, the same
// class of flake fixed elsewhere in this suite earlier this session.
await bidderPage.waitForSelector('.auction-start-form', { timeout: 10000 });

// The bidder's OWN landlet has no auction on it — Sell your lándlet should
// offer the start form, not show a live auction.
const bidderOwnStartFormVisible = await bidderPage.locator('.auction-start-form').count();
console.log('bidder sees their own start form (no auction on their landlet yet, should be 1):', bidderOwnStartFormVisible);

const auctionsListItems = bidderPage.locator('.auction-list .auction-row');
await auctionsListItems.first().waitFor({ timeout: 10000 });
const listedAuctionText = await auctionsListItems.first().textContent();
console.log('auction as seen by the bidder (should mention $10.00 starting bid, no bids yet):', listedAuctionText);

const bidInput = auctionsListItems.first().locator('.auction-row-bid-input');
// #4897: the row's controls are as tall as every other button (44 px), so a thumb can hit them.
const auctionControlHeights = await auctionsListItems.first().evaluate((row) => Object.fromEntries(
  ['.auction-row-bid-input', '.auction-bid-btn', '.auction-refresh-btn', '.auction-bid-history-btn']
    .map((sel) => [sel, row.querySelector(sel)?.getBoundingClientRect().height ?? null]),
));
console.log('auction row control heights (each should be at least 44):', auctionControlHeights);
const auctionControlsTouchSized = Object.values(auctionControlHeights).every((h) => h === null || h >= 43.5)
  && auctionControlHeights['.auction-bid-btn'] !== null && auctionControlHeights['.auction-refresh-btn'] !== null;

// A negative bid input used to silently no-op the Place Bid click — no
// status text, no alert, nothing (#443). Note an actually-EMPTY input
// doesn't hit this path at all: Number('') is 0, which is finite and
// non-negative, so it sails through to the server (and gets rejected
// there instead, going through the existing catch-block alert below) —
// '-5' is a value <input type="number"> actually accepts (unlike
// non-numeric text, which the browser itself blanks out before it ever
// reaches this handler) that genuinely fails the client-side
// Number.isFinite/< 0 check. #3359: it reports in the row itself (an inline
// status), not a native alert() a suppressing browser would drop. The dialog
// listener only proves no native dialog fires any more.
let nativeDialogCount = 0;
bidderPage.on('dialog', () => { nativeDialogCount += 1; });
const rowStatus = () => auctionsListItems.first().locator('.inline-action-status').textContent();
await bidInput.fill('-5');
await auctionsListItems.first().locator('.auction-bid-btn').click();
await bidderPage.waitForTimeout(300);
const negativeBidStatus = await rowStatus();
console.log('inline status for a negative bid input (should mention "zero or more"):', negativeBidStatus);
const invalidBidAlertOk = negativeBidStatus === 'Enter a bid amount of zero or more.';

await bidInput.fill('15');
await auctionsListItems.first().locator('.auction-bid-btn').click();
await bidderPage.waitForFunction(
  () => document.querySelector('.auction-list .auction-row')?.textContent.includes('$15.00'),
  null,
  { timeout: 30000 },
);
const afterBidText = await auctionsListItems.first().textContent();
console.log('auction after bidding (should say your bid leads at $15.00, 1 bid (#4897)):', afterBidText);

// A bid lower than the current high bid is now rejected client-side
// (#1921) against the same minCents already used for the input's min/
// placeholder — confirms the alert names the real minimum rather than a
// raw server error string, and that the displayed high bid stays at
// $15.00 rather than the rejected $12.00 taking effect.
await bidInput.fill('12');
await auctionsListItems.first().locator('.auction-bid-btn').click();
await bidderPage.waitForTimeout(500);
const lowBidStatus = await rowStatus();
console.log('inline status for a too-low bid (should mention "at least $15.01"):', lowBidStatus);
const lowBidAlertOk = lowBidStatus === 'Enter a bid of at least $15.01.';
const noNativeDialogForBids = nativeDialogCount === 0;
console.log('native dialogs fired for the bid validation messages (should be 0):', nativeDialogCount);
const afterRejectedBidText = await auctionsListItems.first().textContent();
console.log('auction after a too-low bid attempt (should still say $15.00, not $12.00):', afterRejectedBidText);

// --- Bid history toggle (#736) -- added in 6388d46 with no test coverage
// of its own until now: expand/collapse, a re-expand (the handler always
// re-fetches on expand rather than caching -- confirms that still works
// on a second pass, not just the first), and the error-state render when
// the bids fetch genuinely fails. ---
const bidHistoryBtn = auctionsListItems.first().locator('.auction-bid-history-btn');
await bidHistoryBtn.waitFor({ timeout: 5000 });
const bidHistoryLabelBeforeExpand = await bidHistoryBtn.textContent();
console.log('bid history toggle label before expanding (should say "View bids (1)"):', bidHistoryLabelBeforeExpand);

await bidHistoryBtn.click();
await auctionsListItems.first().locator('.auction-bid-history-row').first().waitFor({ timeout: 5000 });
const bidHistoryRowText = await auctionsListItems.first().locator('.auction-bid-history-row').first().textContent();
console.log('bid history row after expanding (should mention $15.00 and the bidder):', bidHistoryRowText);
const bidHistoryLabelAfterExpand = await bidHistoryBtn.textContent();
console.log('bid history toggle label after expanding (should say "Hide bids (1)"):', bidHistoryLabelAfterExpand);

await bidHistoryBtn.click();
const bidHistoryHiddenAfterCollapse = await auctionsListItems.first().locator('.auction-bid-history').first().isHidden();
console.log('bid history list hidden after collapsing (should be true):', bidHistoryHiddenAfterCollapse);
const bidHistoryLabelAfterCollapse = await bidHistoryBtn.textContent();
console.log('bid history toggle label reverts after collapsing (should say "View bids (1)"):', bidHistoryLabelAfterCollapse);

await bidHistoryBtn.click();
await auctionsListItems.first().locator('.auction-bid-history-row').first().waitFor({ timeout: 5000 });
const bidHistoryRowTextOnReExpand = await auctionsListItems.first().locator('.auction-bid-history-row').first().textContent();
console.log('bid history row still correct on re-expand (should mention $15.00 again):', bidHistoryRowTextOnReExpand);
await bidHistoryBtn.click();
await bidderPage.waitForTimeout(200);

// Simulate the bids fetch genuinely failing (network-level, not just a
// non-2xx) -- same route.abort('failed') idiom as
// e2e/connectivity-indicator.test.mjs -- and confirm the toggle's own
// catch branch renders an error note instead of leaving the "Loading…"
// placeholder stuck or throwing an unhandled rejection.
await bidderPage.route('**/api/auctions/*/bids', (route) => route.abort('failed'));
await bidHistoryBtn.click();
await bidderPage.waitForFunction(
  () => document.querySelector('.auction-bid-history .settings-empty-note') !== null
    && !document.querySelector('.auction-bid-history .settings-empty-note').textContent.includes('Loading'),
  null,
  { timeout: 30000 },
);
const bidHistoryErrorText = await auctionsListItems.first().locator('.auction-bid-history').first().textContent();
console.log('bid history shows an error note when the bids fetch fails (should not be a real bid row):', bidHistoryErrorText);
const bidHistoryToggleReenabledAfterError = await bidHistoryBtn.isEnabled();
console.log('bid history toggle re-enabled after a failed fetch (should be true):', bidHistoryToggleReenabledAfterError);

// --- Back to the seller: confirm the bid shows up on their own view too. ---
await openAccountMenu(sellerPage);
await sellerPage.click('#settings-btn');
await sellerPage.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await sellerPage.click('.settings-tab-btn[data-section="build"]');
// #2607: .auction-row-mine, not the ambiguous .auction-row (see the
// earlier occurrence of this same comment above).
await sellerPage.waitForFunction(
  () => document.querySelector('.auction-list .auction-row')?.textContent.includes('$15.00'),
  null,
  { timeout: 30000 },
);
const sellerSeesBidText = await sellerPage.locator('.auction-list .auction-row').first().textContent();
console.log('seller\'s own view after the bid (should mention $15.00):', sellerSeesBidText);

// The bid also fired a real builder-facing notification (see
// notifyOfNewBid in worker/index.js) — reuses the existing notifications
// system/UI wholesale (a plain message, no templateId), so this closes
// the loop on the actual end-user-visible surface, not just the API.
await sellerPage.click('#settings-close-btn');
await sellerPage.waitForTimeout(300);
await openAccountMenu(sellerPage);
await sellerPage.click('#notifications-btn');
await sellerPage.waitForSelector('#notifications-modal.visible', { timeout: 5000 });
await sellerPage.waitForFunction(
  () => document.querySelector('.notification-row')?.textContent.includes('New bid of $15.00'),
  null,
  { timeout: 30000 },
);
const sellerNoticeText = await sellerPage.locator('.notification-row').first().textContent();
console.log('seller\'s notification for the new bid (should mention "New bid of $15.00"):', sellerNoticeText);

await bidderSession.browser.close();

// --- Seller claims a SECOND landlet — #199 already freed their "one
// claimed landlet" slot the moment the bidder's $15 bid landed above
// (any starting bid becomes a commitment to sell once a bid exists, not
// just a $0 one) — and confirms Sell your lándlet's picker (#249) lists
// both, defaults to the one they're actually in Build mode on (their
// first, which still has the live auction), and switches to the other
// landlet's own start form when reselected. ---
await sellerPage.click('#notifications-close-btn');
await sellerPage.waitForTimeout(300);
const SECOND_LANDLET_ID = 'auction-picker-second-landlet';
await createGreenbeltLandletAsAdmin(SECOND_LANDLET_ID);
const secondClaimStatus = await sellerPage.evaluate(
  (landletId) => fetch(`/api/landlets/${landletId}/claim`, { method: 'POST' }).then((r) => r.status),
  SECOND_LANDLET_ID,
);
console.log('claiming a second landlet after the first bid landed (should be 200):', secondClaimStatus);

await openAccountMenu(sellerPage);
await sellerPage.click('#settings-btn');
await sellerPage.waitForSelector('#settings-modal.visible', { timeout: 5000 });
await sellerPage.click('.settings-tab-btn[data-section="build"]');
await sellerPage.waitForSelector('.landlet-picker select', { timeout: 10000 });
const pickerOptionCount = await sellerPage.locator('.landlet-picker select option').count();
console.log('landlet picker option count now that the seller owns 2 claimed landlets (should be 2):', pickerOptionCount);

// #2607: .auction-row-mine, not the ambiguous .auction-row (see the
// earlier occurrences of this same comment above).
const defaultPickerText = await sellerPage.locator('.auction-row-mine').first().textContent().catch(() => '');
console.log('default picker selection still shows the live auction on the Build-mode landlet (should mention "Your auction is live"):', defaultPickerText);

await sellerPage.selectOption('.landlet-picker select', SECOND_LANDLET_ID);
await sellerPage.waitForSelector('.auction-start-form', { timeout: 10000 });
const secondLandletFormVisible = await sellerPage.locator('.auction-start-form').count();
console.log('second (unauctioned) landlet shows its own start form once selected (should be 1):', secondLandletFormVisible);

// Assembled here, after every interaction has happened, rather than at
// launch time -- #2735: a spread copy taken right after launchPage() would
// freeze on the still-empty source arrays and never see a real error.
// #2735 follow-up: the deliberate route.abort('failed') above (simulating a
// genuine network failure on purpose, to exercise the bid-history toggle's
// own error-note branch) makes Chromium log a real "Failed to load
// resource: net::ERR_FAILED" console error independent of this page's own
// handling -- the same established, expected side effect
// admin-dashboard-landlet-panel-auction-conflict-cents.test.mjs and others
// already filter for their own deliberate non-2xx responses.
const errors = [...sellerSession.errors, ...bidderSession.errors]
  .filter((e) => !e.includes('net::ERR_FAILED'));
const pass = sellerOwnAuctionText.includes('Your auction is live') && sellerOwnAuctionText.includes('$10.00') &&
  startFormGoneAfterStarting === 0 &&
  bidderOwnStartFormVisible === 1 &&
  listedAuctionText.includes('$10.00') &&
  invalidBidAlertOk &&
  afterBidText.includes('your bid leads at $15.00') && afterBidText.includes('1 bid') &&
  lowBidAlertOk &&
  noNativeDialogForBids &&
  auctionControlsTouchSized &&
  afterRejectedBidText.includes('$15.00') && !afterRejectedBidText.includes('$12.00') &&
  bidHistoryLabelBeforeExpand.includes('View bids (1)') &&
  bidHistoryRowText.includes('$15.00') && bidHistoryRowText.includes(BIDDER) &&
  bidHistoryLabelAfterExpand.includes('Hide bids (1)') &&
  bidHistoryHiddenAfterCollapse &&
  bidHistoryLabelAfterCollapse.includes('View bids (1)') &&
  bidHistoryRowTextOnReExpand.includes('$15.00') &&
  !bidHistoryErrorText.includes('$15.00') && bidHistoryErrorText.length > 0 &&
  bidHistoryToggleReenabledAfterError &&
  sellerSeesBidText.includes('$15.00') &&
  sellerNoticeText.includes('New bid of $15.00') &&
  secondClaimStatus === 200 &&
  pickerOptionCount === 2 &&
  defaultPickerText.includes('Your auction is live') &&
  secondLandletFormVisible === 1 &&
  errors.length === 0;
await finish(sellerSession.browser, { pass, label: 'Land acquisition auctions: start + bid through the real UI, and a multi-landlet Sell your lándlet picker (#249)', errors });
