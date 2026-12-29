// #2861 (follow-up from #2859/#2860): #2859 asked for real-Stripe-Elements
// e2e coverage of BOTH call sites that load real Stripe.js and mount a
// card Element -- #2860 covered the age/card-verification step
// (e2e/verify-card-real-stripe.test.mjs); this covers the other one, the
// purchase-checkout step (src/shop/productCheckout.js's runCheckoutFlow,
// worker/lib/purchase-creation.js's createPurchaseCheckout).
//
// Unlike the verify-card step, createPurchaseCheckout only activates once
// a seller has a REAL, capability-enabled Stripe Connect **test** account
// (`seller.stripe_account_id && seller.stripe_onboarding_status ===
// 'complete'`, worker/lib/purchase-creation.js's own gate) -- there's no UI
// flow this suite can drive to provision one (Connect Custom onboarding is
// a real KYC/compliance flow, not just a card number). This instead drives
// the app's own REAL `POST /api/sellers/me/stripe-account` endpoint
// (handleSellerStripeAccount, worker/lib/seller-profile.js) directly via
// fetch -- the exact same code path a real seller's own onboarding form
// submission would hit -- but with Stripe Connect's own documented
// test-mode instant-verification fixture values
// (https://docs.stripe.com/connect/testing) standing in for a real
// person's SSN/address/bank account. In Stripe TEST mode only, those exact
// values let a Custom account reach charges_enabled/payouts_enabled=true
// with no real waiting period -- NOT real personal data, and this never
// runs against a live/production Stripe account (see e2e/run-all.mjs's own
// REAL_STRIPE_TEST_FILES gate, which only ever wires E2E_STRIPE_SECRET_KEY/
// E2E_STRIPE_PUBLISHABLE_KEY -- deliberately separate test-mode-only
// secrets from the live STRIPE_SECRET_KEY/STRIPE_PUBLISHABLE_KEY Worker
// secrets).
//
// Reaching the real "Buy" click itself has the same problem one level up:
// Shop mode's tap-to-inspect is a real raycast against the product's 3D
// mesh (src/main.js's own renderer.domElement click listener), and real
// camera-driven tap accuracy is deliberately never automated in this suite
// (see e2e/product-pricing.test.mjs's own comment on why -- it's verified
// manually instead). Rather than trying to raycast a tap onto the right
// on-screen pixel, this uses one small e2e-only test hook
// (window.__testTapShopProductByInstanceId, src/main.js, added alongside
// this PR) that opens the real product-preview modal for a known
// instanceId once it's in range -- the same "always inert unless a test
// calls it" convention every other window.__test* hook in this suite
// already follows. Everything AFTER that point -- the real "Buy" click,
// the real Stripe Elements card mount, the real confirmCardPayment round
// trip, and the real finalizePurchase call -- runs for real, which is the
// actual point of this test.
//
// Skips (not fails) when E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY
// aren't set, same convention as e2e/verify-card-real-stripe.test.mjs --
// e2e/run-all.mjs only ever passes these through (via its own
// REAL_STRIPE_TEST_FILES gate) when CI's own repo secrets are configured.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchPage, emailForLabel, shopStickBox, goToMode, openAddProductLeaf, payFromCard, readPurchaseConfirmation } from './helpers.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE_MODEL_PATH = path.join(REPO_ROOT, 'public', 'models', 'crate.glb');

if (!process.env.E2E_STRIPE_SECRET_KEY || !process.env.E2E_STRIPE_PUBLISHABLE_KEY) {
  console.log('SKIP: purchase-checkout-real-stripe.test.mjs (E2E_STRIPE_SECRET_KEY/E2E_STRIPE_PUBLISHABLE_KEY not set)');
  process.exit(0);
}

const SELLER_LABEL = 'Real Stripe Checkout Seller';
const BUYER_LABEL = 'Real Stripe Checkout Buyer';
const PRODUCT_NAME = 'Real Stripe Checkout Product';

async function fetchJson(page, pathAndQuery, options) {
  return page.evaluate(async ([p, opts]) => {
    const res = await fetch(p, opts);
    return { status: res.status, body: await res.json() };
  }, [pathAndQuery, options]);
}

// Shared by both accounts below -- each one independently hits the exact
// same real age/card-verification gate (src/account/identity.js's
// requireVerification, via ensureBuilderIdentity/ensureSellerIdentity/
// ensureShopperIdentity) once real Stripe is configured for this test
// file, same as e2e/verify-card-real-stripe.test.mjs's own single account.
// Duplicated here (not imported from that file) since this suite's own
// convention is a self-contained file per test, not a shared real-Stripe
// helper in e2e/helpers.mjs.
//
// cardNumber must differ between the seller and buyer calls below -- found
// via a real CI failure (#2931): worker/lib/stripe.js's handleConfirmCard
// permanently claims the confirmed card's Stripe fingerprint for the
// confirming account (#1072, "one card, one account, permanently") and 409s
// any later account that tries to verify with the same fingerprint. Stripe
// test-mode card numbers map to a fixed, deterministic fingerprint, so
// reusing 4242424242424242 for both accounts in the same run isn't a
// harmless shortcut -- the buyer's own confirmCard call 409s for real
// (the app working as designed) and #verify-modal correctly never closes,
// which this test previously never reached (the seller's Stripe Connect
// account never got past 'action_needed' until #2927/#2928's fixes).
async function signUpAndVerifyWithRealCard(page, label, cardNumber = '4242424242424242') {
  await page.waitForSelector('#auth-modal.visible', { timeout: 15000 });
  await page.click('.auth-tab-btn[data-auth-view="signup"]');
  await page.fill('#auth-signup-username', label);
  await page.fill('#auth-signup-email', emailForLabel(label));
  await page.fill('#auth-signup-password', 'e2e-test-password-123');
  await page.check('#auth-signup-age-attest');
  const [signupResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/api/auth/signup'),
      { timeout: 300000 },
    ),
    page.click('#auth-signup-form button[type="submit"]'),
  ]);
  if (!signupResponse.ok()) throw new Error(`signup failed with HTTP ${signupResponse.status()}`);
  await page.waitForSelector('#auth-modal:not(.visible)', { state: 'attached', timeout: 10000 });

  // Real Stripe configured means verifyStripeSetup.simulated is false, so
  // #verify-card-step becomes visible with a real Stripe Elements `card`
  // Element mounted into #verify-card-element -- same real round trip
  // e2e/verify-card-real-stripe.test.mjs's own comment documents in full.
  await page.waitForSelector('#verify-modal.visible', { timeout: 15000 });
  await page.waitForSelector('#verify-card-step:not([hidden])', { timeout: 30000 });
  await page.waitForFunction(() => !document.getElementById('verify-continue-btn').disabled, null, { timeout: 30000 });

  const stripeFrame = page.frameLocator('iframe[name^="__privateStripeFrame"]').first();
  await stripeFrame.locator('[name="cardnumber"]').fill(cardNumber);
  await stripeFrame.locator('[name="exp-date"]').fill('12/34');
  await stripeFrame.locator('[name="cvc"]').fill('123');
  await stripeFrame.locator('[name="postal"]').fill('42424');

  await page.click('#verify-continue-btn');
  await page.waitForSelector('#verify-modal:not(.visible)', { state: 'attached', timeout: 60000 });
}

// --- Seller: sign up, verify, claim land, upload a priced product, then
// provision a real Stripe Connect TEST account via the app's own real
// onboarding endpoint. ---
const { browser: sellerBrowser, page: sellerPage, errors: sellerErrors } = await launchPage({ promptAnswer: SELLER_LABEL });

// N44 (see e2e/helpers.mjs's own chooseIdentity comment): a fresh page
// load already lands on Shop mode by default, which gates its own entry
// the same way Build/Sell do -- #auth-modal can already be showing before
// this click ever runs, in which case clicking the nav bar underneath it
// just times out against the still-open modal intercepting pointer events
// (found via a real CI failure on this exact line). Mirrors chooseIdentity's
// own two-part guard: skip the click if the modal's already up, then -- once
// verification clears Shop's own gate below, not necessarily Build's --
// switch into the actually-requested mode afterward.
const sellerAuthModalAlreadyShown = (await sellerPage.locator('#auth-modal.visible').count()) > 0;
if (!sellerAuthModalAlreadyShown) {
  await goToMode(sellerPage, 'build');
  await sellerPage.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
}
await signUpAndVerifyWithRealCard(sellerPage, SELLER_LABEL);
if (sellerAuthModalAlreadyShown) {
  await goToMode(sellerPage, 'build');
  await sellerPage.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
}

// Same claim-flow shape as e2e/helpers.mjs's own claimLandlet, inlined
// rather than reused since that helper assumes #auth-modal/#verify-modal
// are already past (true here too, just via the real-card path above
// instead of chooseIdentity's own simulated one) and only differs in how
// this test got to this point, not in the claim flow itself.
await sellerPage.waitForSelector('#claim-modal.visible', { timeout: 120000 });
await sellerPage.waitForFunction(
  () => document.getElementById('claim-status').textContent !== 'Loading the world…',
  null,
  { timeout: 60000 },
);
const claimCanvasBox = await sellerPage.locator('#claim-map-canvas').boundingBox();
for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.4], [0.4, 0.3], [0.5, 0.3], [0.2, 0.4], [0.1, 0.4]]) {
  await sellerPage.mouse.click(claimCanvasBox.x + claimCanvasBox.width * fx, claimCanvasBox.y + claimCanvasBox.height * fy);
  await sellerPage.waitForTimeout(250);
  const selection = await sellerPage.textContent('#claim-selection-name');
  if (selection && selection.includes('Available')) break;
}
const [claimResponse] = await Promise.all([
  sellerPage.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/api\/landlets\/[^/]+\/claim$/.test(new URL(response.url()).pathname),
    { timeout: 60000 },
  ),
  sellerPage.click('#claim-confirm-btn'),
]);
if (!claimResponse.ok()) throw new Error(`claim failed with HTTP ${claimResponse.status()}`);
await sellerPage.waitForSelector('#claim-modal:not(.visible)', { state: 'attached', timeout: 10000 });

await goToMode(sellerPage, 'sell');
await sellerPage.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
await sellerPage.waitForSelector('#seller-modal.visible', { timeout: 30000 });
await sellerPage.waitForTimeout(300);
await openAddProductLeaf(sellerPage);
await sellerPage.waitForSelector('#upload-modal.visible', { timeout: 10000 });
await sellerPage.fill('#upload-name', PRODUCT_NAME);
await sellerPage.fill('#upload-price', '19.99');
await sellerPage.setInputFiles('#upload-file-input', CRATE_MODEL_PATH);
await sellerPage.click('#upload-submit-btn');
await sellerPage.waitForFunction(() => !document.getElementById('upload-step-dimensions').hidden, null, { timeout: 30000 });
await sellerPage.waitForTimeout(300);
await sellerPage.click('#upload-submit-btn');
await sellerPage.waitForFunction(() => !document.getElementById('upload-modal').classList.contains('visible'), null, { timeout: 30000 });
await sellerPage.waitForTimeout(500);

const { templates } = (await fetchJson(sellerPage, '/api/catalog?limit=100')).body;
const template = templates.find((t) => t.name === PRODUCT_NAME);
console.log('uploaded, priced product found in catalog (should be true):', !!template);

const { builder } = (await fetchJson(sellerPage, '/api/builders/me')).body;
const { landlets } = (await fetchJson(sellerPage, `/api/landlets?status=claimed&ownerBuilderId=${builder.builderId}&limit=100`)).body;
const landlet = landlets[0];

const instanceId = 'real-stripe-checkout-instance';
// #2931 (continued): placed at the landlet-local offset that cancels out
// landlet.center -- i.e. this instance's real WORLD position is always
// (0, 0, ...), regardless of where the claim-map flow above actually
// claimed land. Found via a real CI failure: src/shop/mode.js positions
// each landlet's own content group at `record.center` (confirmed reading
// that assignment directly), so a plain x:0,y:0 instance sits exactly at
// landlet.center in world space -- correct in isolation, but this suite's
// own window.__shopFlightCeilingDebug/__testTeleportShopAvatar
// (src/shop/flightMovement.js) showed camera.position gets radius-clamped
// to the shop world's own walkable/render boundary every frame
// (clampShopRadius + shopMaxRadiusM, positionShopCamera), while a raw
// teleport (unlike real WASD/joystick movement, see clampShopRadius's own
// "otherwise only ever called from updateShopMovement, gated on actual
// movement input" comment) never clamps shopAvatarPosition at all. The
// claim-map's own candidate-click loop above can land on a landlet further
// from world origin than that walkable radius -- confirmed live (a real CI
// run's own window.__lastShopBuyHintDebug logged tappedDistance: ~85m,
// nowhere close to SIGN_INTERACT_RADIUS_M's 8m) -- in which case the
// camera parks short of the product no matter how long this waits. World
// origin is always within the walkable radius, so anchoring there instead
// of landlet.center sidesteps needing to know that radius's exact value at
// all. See #2934 for the broader question this surfaced (whether claimable
// land can legitimately end up outside Shop mode's own walkable radius for
// a real player too) -- out of scope for this test fix itself.
await fetchJson(sellerPage, '/api/instances', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    instanceId, landletId: landlet.landletId, templateId: template.templateId,
    x: -landlet.center.x, y: -landlet.center.y,
  }),
});

// Stripe Connect test-mode instant-verification fixture values
// (https://docs.stripe.com/connect/testing) -- NOT a real person's data,
// and only ever meaningful against a Stripe TEST secret key. dob
// 1902-01-01 and address.line1 "address_full_match" are Stripe's own
// documented magic values for an immediate, synchronous identity-
// verification match in test mode; ssn_last_4 "0000" is Stripe's own
// documented value for SSN-last-4 verification. routing/account
// 110000000/000123456789 are Stripe's own documented US test external
// bank account numbers for a successful payout destination. This is the
// exact same buildStripeAccountParams/handleSellerStripeAccount code
// path (worker/lib/seller-profile.js) a real seller's own onboarding form
// submission would hit -- only the input values differ. phone (#2927) is
// a plain test-mode-safe placeholder number, not a documented Stripe
// fixture value -- any validly-formatted number works for this field.
// idNumber (#2927, "000000000") is the real seller/builder onboarding
// form's own deliberate omission -- collecting a full SSN is a genuine
// privacy/compliance decision left for the owner, not something this
// suite should push into production by always sending it. buildStripeAccountParams
// accepts it only because this test supplies it: Stripe's v2 identity
// model can surface individual.id_number as a further currently_due item
// even after phone/business_profile/statement_descriptor are satisfied,
// and this suite needs a real "complete" to validate the actual
// purchase flow below, so it exercises the (optional, test-only-in-
// practice) code path rather than skip ever reaching "complete" at all.
const stripeAccountInput = {
  individual: {
    firstName: 'Test',
    lastName: 'Seller',
    dobDay: 1,
    dobMonth: 1,
    dobYear: 1902,
    ssnLast4: '0000',
    idNumber: '000000000',
    phone: '+14155550100',
    addressLine1: 'address_full_match',
    addressCity: 'San Francisco',
    addressState: 'CA',
    addressPostalCode: '94105',
    addressCountry: 'US',
  },
  externalAccount: { currency: 'usd', routingNumber: '110000000', accountNumber: '000123456789' },
};
let stripeAccountResult = await fetchJson(sellerPage, '/api/sellers/me/stripe-account', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(stripeAccountInput),
});
console.log('Stripe Connect test account created (status should be 200):', stripeAccountResult.status, stripeAccountResult.body);

// Stripe's own test-mode magic values usually resolve synchronously in the
// account-create response itself, but this polls a few times rather than
// assuming that -- same "real network/verification cost, not a bug" margin
// reasoning this suite's own real-Stripe waits already use elsewhere
// (e.g. verify-card-real-stripe.test.mjs's own #verify-modal close wait).
// Logging requirementsCurrentlyDue on every attempt is deliberate: per
// this file's own header comment, a wrong fixture value here fails with
// no other way to debug it short of live Stripe API access, so the CI log
// itself needs to carry that detail.
//
// Waiting for Stripe's test mode to finish checking the new account. Two ways of asking, because each alone has failed on CI:
// re-sending the form (what a seller's "resubmit" does) is refused once Stripe has verified the identity ("ID numbers cannot be
// changed after identity is verified"), and reading the status (`?refresh=1`, the app's own re-read from Stripe) stayed
// "pending" for a minute in nine runs of twelve on 2026-12-23 while re-sending was still reaching "complete" on main. So each
// round reads, then re-sends unless Stripe has already refused a re-send, and the log says which of the two saw it complete.
let resendRefused = false;
let completeSeenBy = stripeAccountResult.body?.status === 'complete' ? 'the first answer' : null;
for (let attempt = 0; attempt < 19 && stripeAccountResult.body?.status !== 'complete'; attempt++) {
  await sellerPage.waitForTimeout(resendRefused ? 6000 : 3000); // once only reading, Stripe has taken about a minute: wait longer between the reads the limit allows
  const read = await fetchJson(sellerPage, '/api/sellers/me/stripe-account?refresh=1');
  let line = `read ${read.status} ${read.body?.status ?? read.body?.error ?? ''}`;
  if (read.status === 200 && read.body?.status === 'complete') { stripeAccountResult = read; completeSeenBy = `the read, round ${attempt + 1}`; console.log(`seller's Stripe account, round ${attempt + 1}: ${line} (complete, seen by the read)`); break; }
  if (!resendRefused) {
    const resent = await fetchJson(sellerPage, '/api/sellers/me/stripe-account', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stripeAccountInput) });
    line += `; re-sent ${resent.status} ${resent.body?.status ?? resent.body?.error ?? ''}`;
    if (resent.status === 200) stripeAccountResult = resent;
    else if (resent.status === 400) resendRefused = true; // from here on the account is only read
    if (resent.status === 200 && resent.body?.status === 'complete') { line += ' (complete, seen by the re-send)'; completeSeenBy = `the re-send, round ${attempt + 1}`; }
  }
  console.log(`seller's Stripe account, round ${attempt + 1}: ${line}`, JSON.stringify(stripeAccountResult.body?.requirementsCurrentlyDue ?? []));
}
console.log(`NOTE: the seller's test account was ${completeSeenBy ? `complete, seen by ${completeSeenBy}` : 'never complete'}${resendRefused ? '; Stripe refused a re-send of the form' : ''}`);
const stripeAccountComplete = stripeAccountResult.body.status === 'complete';
console.log('Stripe Connect test account reached "complete" (should be true):', stripeAccountComplete);

await sellerBrowser.close();

// --- Buyer: sign up, verify, teleport to the seller's landlet, tap the
// product via the e2e-only hook above, and drive a real purchase through
// runCheckoutFlow's real Stripe Elements card entry + confirmCardPayment. ---
const { browser, page, errors } = await launchPage({ promptAnswer: BUYER_LABEL });
const dialogMessages = [];
page.on('dialog', (dialog) => { dialogMessages.push(dialog.message()); });

// Same N44 race as the seller's own build-mode entry above -- Shop is
// already the default landing mode on a fresh load, so #auth-modal can
// already be open (and intercepting this exact click) before this ever
// runs. Unlike the seller's build-mode case, no post-verification
// re-click is needed afterward: clearing Shop's own gate already *is*
// clearing the mode this test actually wants.
if ((await page.locator('#auth-modal.visible').count()) === 0) {
  await goToMode(page, 'shop');
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
}
// Distinct test card from the seller's own verification above -- see
// signUpAndVerifyWithRealCard's own comment on why reusing one number for
// both accounts 409s for real. 5555555555554444 is Stripe's own documented
// Mastercard test number (credit, same as 4242424242424242's Visa) --
// different brand/fingerprint, same "always accepted in test mode" shape.
await signUpAndVerifyWithRealCard(page, BUYER_LABEL, '5555555555554444');

await page.waitForSelector('body.shop-ready', { timeout: 10000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

// #1445: a brief real joystick deflection breaks Shop-mode's own hands-off
// spawn orbit, freeing shopAvatarPosition for the teleport hook below to
// actually drive -- same precedent as e2e/calendar-review-mount-offset.test.mjs.
const moveJoystickBox = await shopStickBox(page);
const moveCenterX = moveJoystickBox.x + moveJoystickBox.width / 2;
const moveCenterY = moveJoystickBox.y + moveJoystickBox.height / 2;
await page.mouse.move(moveCenterX, moveCenterY);
await page.mouse.down();
await page.mouse.move(moveCenterX + 25, moveCenterY, { steps: 5 });
await page.waitForTimeout(100);
await page.mouse.up();
await page.waitForTimeout(100);

// #2931/#2934 (continued): teleports to world origin, not landlet.center --
// see the product instance's own x/y comment above for why (the instance's
// x/y offset cancels landlet.center, so its real world position is origin
// too). The real cause of the original 85m tappedDistance turned out to be
// the THIRD argument omitted here: window.__testTeleportShopAvatar's own
// comment (src/shop/flightMovement.js) says passing only (x, y) leaves z
// (and shopFlightState) untouched "same as every existing caller" -- but
// Shop mode's own spawn sequence starts the shopper airborne, and nothing
// about a raw x/y teleport ever lands them. window.__lastShopBuyHintDebug's
// own tappedWorldX/Y (added investigating this) confirmed the x/y
// anchoring above worked correctly (camera within ~2m of the product
// horizontally) -- the test's own avatar-position log showed the real
// gap was entirely vertical (z: 80, not landed). Passing 0 as the third
// argument here grounds the avatar (and resets shopFlightState to
// 'grounded', per that hook's own z-handling branch) instead of leaving it
// at whatever altitude Shop mode's spawn sequence left it at.
await page.evaluate(() => {
  window.__testTeleportShopAvatar(0, 0, 0);
  window.__testForceShopProximityCheck();
});

// Polls until the instance's own landlet has loaded into shopReviews AND
// the tap succeeds (window.__testTapShopProductByInstanceId's own "always
// inert unless it can find a real match" contract, src/main.js) -- same
// teleport-then-poll shape as e2e/calendar-review-mount-offset.test.mjs's
// own window.__lastReviewSpriteDebug wait, just polling the tap itself
// instead of a separate debug hook.
await page.waitForFunction(
  (id) => window.__testTapShopProductByInstanceId(id),
  instanceId,
  { timeout: 30000 },
);
// #2931 (continued): a real CI failure here timed out with no other way to
// tell whether tappedInRange/priceCents/isTestModel was the culprit --
// window.__lastShopBuyHintDebug (src/shop/worldSprites.js's updateReviewFade)
// is logged on a timeout so the next CI run's own log carries the answer,
// same "log it so the CI log itself can carry the detail" reasoning the
// Stripe Connect poll loop above already documents.
try {
  // #5784: the card's one way to buy is Add to cart (there is no Buy button); paying is the cart's own button.
  await page.waitForFunction(() => document.getElementById('product-card-basket-btn').classList.contains('visible'), null, { timeout: 15000 });
} catch (err) {
  console.log('product-card-basket-btn never became visible -- last buy-hint debug:', await page.evaluate(() => window.__lastShopBuyHintDebug));
  // #2934: raw ground truth to settle whether the product's real world
  // position actually moved after anchoring it at landlet.center's own
  // negation (this landlet object, its own center, and the avatar's own
  // position via the existing window.__testShopAvatarPosition hook).
  console.log('landlet used for placement/teleport:', landlet.landletId, landlet.center);
  console.log('avatar position at failure:', await page.evaluate(() => window.__testShopAvatarPosition()));
  throw err;
}

// #4599: a shipped product asks for an address after the cart's pay button; fill it in when the form comes up.
async function fillShippingAddressIfAsked() {
  // Whichever comes first: the address form (a shipped product) or the payment sheet. A fixed
  // 4 s wait for the form alone lost the race on a slow CI runner and left the sheet unfilled.
  try {
    await page.waitForSelector('#shipping-address-modal.visible, #checkout-modal.visible', { timeout: 15000 });
  } catch { return; }
  if (!(await page.locator('#shipping-address-modal.visible').count())) return;
  await page.fill('#shipping-address-name', 'E2E Buyer');
  await page.fill('#shipping-address-line1', '1 Test Street');
  await page.fill('#shipping-address-city', 'Portland');
  await page.fill('#shipping-address-region', 'OR');
  await page.fill('#shipping-address-postal', '97201');
  await page.click('#shipping-address-continue-btn');
}

// #3946, #5784: a purchase that takes a card opens the one payment sheet straight from the cart's pay button -- no
// confirm first -- and the sheet says the price, the refund line and Pay with the
// amount. Closing the sheet charges nothing and leaves the product in the cart, its button armed. (This file
// still adds a dialog listener as a tripwire: the "Purchase complete" result is the in-app notice
// modal, #3249, so any native dialog here means a purchase step regressed to confirm()/alert().)
await payFromCard(page); // Add to cart, Open cart, the cart's pay button
await fillShippingAddressIfAsked();
await page.waitForSelector('#checkout-modal.visible', { timeout: 15000 });
const noConfirmBeforeSheet = (await page.locator('#confirm-modal.visible').count()) === 0;
const sheetNamesPrice = /\$\d/.test(await page.textContent('#checkout-summary'));
const sheetSaysRefund = /Refunds return 99%/.test(await page.textContent('#checkout-refund-note'));
const payNamesAmount = /^Pay \$\d/.test((await page.textContent('#checkout-pay-btn')).trim());
await page.click('#checkout-cancel-btn');
await page.waitForFunction(() => !document.getElementById('checkout-modal').classList.contains('visible'), null, { timeout: 5000 });
await page.waitForSelector('#bud-leaf-basket .basket-pay-button:not([disabled])', { timeout: 15000 });
const previewStillOpen = (await page.locator('#bud-leaf-basket .basket-row').count()) === 1;
console.log('no confirm before the sheet / sheet names a price / refund line / Pay names the amount / product still in the cart after closing:', noConfirmBeforeSheet, sheetNamesPrice, sheetSaysRefund, payNamesAmount, previewStillOpen);
await page.click('#bud-leaf-basket .basket-pay-button');
await fillShippingAddressIfAsked();
await page.waitForSelector('#checkout-modal.visible', { timeout: 15000 });
await page.waitForFunction(() => !document.getElementById('checkout-pay-btn').disabled, null, { timeout: 30000 });

const checkoutStripeFrame = page.frameLocator('#checkout-card-element iframe[name^="__privateStripeFrame"]').first();
await checkoutStripeFrame.locator('[name="cardnumber"]').fill('4242424242424242');
await checkoutStripeFrame.locator('[name="exp-date"]').fill('12/34');
await checkoutStripeFrame.locator('[name="cvc"]').fill('123');
await checkoutStripeFrame.locator('[name="postal"]').fill('42424');

await page.click('#checkout-pay-btn');
// #confirmCardPayment (real Stripe round trip) + finalizePurchase -- same
// "network-cost margin, not a click-actionability margin" reasoning
// verify-card-real-stripe.test.mjs's own #verify-modal close wait gives.
await page.waitForSelector('#checkout-modal:not(.visible)', { state: 'attached', timeout: 60000 });

// #3945: no "Thank you!" sheet follows a purchase; native dialogs stay wired as a tripwire for any purchase step regressing to one.
// #5804: the cart and the card close, and one confirmation says what was bought and what the card was charged.
const confirmation = await readPurchaseConfirmation(page, { close: false });
const cardLine = confirmation.text;
const noThankYouSheet = !(await page.evaluate(() => /Thank you/.test(document.getElementById('notice-modal-message')?.textContent ?? '') && document.getElementById('notice-modal').classList.contains('visible')));
console.log('confirmation after purchase:', cardLine, '| no "Thank you!" sheet:', noThankYouSheet, '| native dialogs (should be none):', dialogMessages);
const purchaseCompleted = /is yours\. Your card was charged \$\d/.test(cardLine) && confirmation.cartOpen === false && confirmation.cardOpen === false && confirmation.noticeOpen === false && noThankYouSheet && dialogMessages.length === 0;

// #5150: until the card step is cleared the server's adult gate answers the world's own background reads with a 403 (the
// browser logs each as "Failed to load resource"). That is the gate working while the card form is open, so those lines
// are not page errors; any other error still fails the test.
// A re-send of the payout form that Stripe refused (see the wait for the seller's account) leaves the browser's own line for that 400 on the
// seller's page. It is the one expected there; any other error still counts.
if (resendRefused) sellerErrors.splice(0, sellerErrors.length, ...sellerErrors.filter((e) => !/Failed to load resource: the server responded with a status of 400/.test(e)));
for (const list of [errors, sellerErrors]) {
  list.splice(0, list.length, ...list.filter((e) => !/Failed to load resource: the server responded with a status of 403/.test(e)));
}

const pass = stripeAccountComplete && purchaseCompleted && noConfirmBeforeSheet && sheetNamesPrice && sheetSaysRefund && payNamesAmount && previewStillOpen && errors.length === 0 && sellerErrors.length === 0;
await page.close();
await browser.close();
console.log('page errors:', errors.length || sellerErrors.length ? [...errors, ...sellerErrors] : 'none');
console.log(pass ? 'PASS: Real Stripe Elements: purchase-checkout drives a real payment via confirmCardPayment' : 'FAIL: Real Stripe Elements: purchase-checkout drives a real payment via confirmCardPayment');
process.exit(pass ? 0 : 1);
