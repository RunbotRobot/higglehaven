// #3651 (leaf 3/9 of #3648, the bud): the card of a tapped product.
//
// Tapping a product in Shop makes a small card bloom BESIDE it (anchored to the
// product in the scene: it follows the product as the view moves and stays on
// screen), arriving through fog. It carries the name and price, any disclosure
// the buyer must see before buying (digital good, ships to the United States
// only, no returns, animation compatibility, test model), and one yellow Buy
// petal. A "More" petal opens Rate this product and Return policy, so the card
// never becomes a wall of controls. Tapping anywhere else in the world, the
// close button or Escape folds it away.
//
// It replaced #shop-product-preview-modal, which dimmed the world, locked the
// page behind it and drew a second 3D copy of the product. Nothing here is a
// modal: no focus trap, no scrim, and the world keeps moving behind it.
//
// #5784 (owner, 2026-12-26: "I'd like to get rid of the Buy button"): the card has
// one way to buy, Add to cart, and Open cart beside it once something is in it;
// paying is the cart's own button (src/shop/basketLeaf.js). Nothing about money
// lives in this file, and the card never says money has moved: that notice is
// the checkout's own, after the server has said so.
//
// Layout arithmetic is pure and unit-tested (productCardLayout.js). This file
// is the DOM and the projection: one project() per frame while a card is open,
// and a style write only when the placement actually changes.
import * as THREE from 'three';
import { meshDimensions, createMeshForInstance, disposeObject } from '../world/models.js';
import { createWorldCard } from '../ui/worldCard.js';
import { productInfoParts, setShopTappedProduct, shopReviews } from './worldSprites.js';
import { camera, renderer } from '../world/scene.js';
import { createCardView } from './cardView.js'; // #5495: the card's own turning view of the product
import { placementRotation } from '../build/placementRotation.js';
import { groupNearby, stepNearby, nearbyAnnouncement, distanceWords, directionWords, nameWithCount, NO_NEARBY_PRODUCTS } from './nearbyProducts.js';
import { turnViewToward } from './viewTurn.js';
import { productCardState, sellerLine, isSceneryProduct } from './productCardLayout.js';
import { currentAuthUser, requireLogin } from '../account/auth.js';
import { addInstanceToBasket, openBasketLeaf } from './basketLeaf.js';
import { BUD_PANEL_OPENED } from '../ui/budPanels.js';
import { yieldPurchaseConfirmation } from './purchaseConfirmationPanel.js'; // #5804
import { noteProductCardOpened, noteProductCardClosed } from './cardAttention.js'; // #4390: engaged, timing only
import { basketCheckoutEnabled, onBasketConfig, retryBasketConfig } from './basketConfig.js'; // #4664
import { fetchSellerSummaries, fetchShippingDestination, reportProduct, fetchProductReviews, reportProductReview, getPurchasePriceForMe } from '../api.js';
import { loadShippingConfig } from '../catalog/shippingCostSwitch.js'; // #4958
import { learnBankPriceModel } from './basketConfig.js'; // #5813
import { cardPriceText, createCardPriceGate, withBankPrice, withTabPrice } from './cardPrice.js'; // #4958
import { onSavedAddressesChange } from './addressChange.js'; // #4958
import { formatPriceCents } from '../main.js';
import { promptReportReason } from '../ui/reportReasonModal.js';
import { loadShippingDestination, doesNotShipToMe, onShippingDestinationChange } from './shippingDestination.js';
import { loadOwnedProducts, isOwnedProduct } from './ownedProducts.js';
import { loadUnratedOrders, hasUnratedOrder } from './unratedOrders.js';
import { clearCardPhotos, showCardPhotos } from './productPhotos.js'; // #5286
import { fillSellerText, isCutShort, showFullDescription } from './sellerText.js'; // #5258

const cardEl = document.getElementById('product-card');
const nameEl = document.getElementById('product-card-name');
const priceEl = document.getElementById('product-card-price');
const sellerEl = document.getElementById('product-card-seller');
const notesEl = document.getElementById('product-card-notes');
const descriptionEl = document.getElementById('product-card-description'); // #5258
const detailsEl = document.getElementById('product-card-details');
const descriptionFullEl = document.getElementById('product-card-description-full');
const specsEl = document.getElementById('product-card-specs');
const stateEl = document.getElementById('product-card-state');
const basketBtn = document.getElementById('product-card-basket-btn'); // #4612
const openCartBtn = document.getElementById('product-card-opencart-btn'); // #5784: shown after Add to cart
const moreBtn = document.getElementById('product-card-more-btn');
const moreEl = document.getElementById('product-card-more');
const reviewBtn = document.getElementById('product-card-review-btn');
const returnPolicyBtn = document.getElementById('product-card-return-policy-btn');
const reportBtn = document.getElementById('product-card-report-btn'); // #4690
const reportReviewBtn = document.getElementById('product-card-report-review-btn'); // #4767
const closeBtn = document.getElementById('product-card-close-btn');
const viewCanvas = document.getElementById('product-card-view');
// #5495: drawn by the page's one renderer; every product stands as its seller stood it (the same angles a fresh placement takes).
const cardView = createCardView({ canvas: viewCanvas, keyElement: cardEl, renderer, createMesh: createMeshForInstance, disposeObject, standingFor: placementRotation });

// The projection, the placement writes and the bloom are the shared world-card
// mechanism (src/ui/worldCard.js, #3689): Build's item card uses the same one.
const card = createWorldCard(cardEl);
const scratchWorld = new THREE.Vector3();

let openReview = null;

export function productCardReviewButton() {
  return reviewBtn;
}

export function productCardReturnPolicyButton() {
  return returnPolicyBtn;
}

export function isProductCardOpen() {
  return openReview !== null;
}

// #3680: seller storefront names already looked up (sellerId -> name, or null
// when the lookup found none), so tapping a second product of the same seller
// costs no request, and a card never waits on one: it opens at once and the line
// fills in when the answer arrives.
const sellerNames = new Map();
const sellerLookups = new Map();

function loadSellerName(sellerId) {
  if (!sellerId) return Promise.resolve(null);
  if (sellerNames.has(sellerId)) return Promise.resolve(sellerNames.get(sellerId));
  if (!sellerLookups.has(sellerId)) {
    sellerLookups.set(sellerId, fetchSellerSummaries([sellerId])
      .then((summaries) => {
        sellerNames.set(sellerId, summaries[sellerId] ?? null);
        return sellerNames.get(sellerId);
      })
      // A failed lookup is not remembered as "no name": the next tap tries again.
      .catch(() => null)
      .finally(() => sellerLookups.delete(sellerId)));
  }
  return sellerLookups.get(sellerId);
}

function fillSellerLine(review) {
  const sellerId = review.mesh.userData.template?.sellerId;
  sellerEl.textContent = sellerLine(sellerNames.get(sellerId)?.label, sellerNames.get(sellerId));
  if (!sellerId || sellerNames.has(sellerId)) return;
  loadSellerName(sellerId).then((name) => {
    if (review !== openReview) return; // folded away, or another product opened meanwhile
    sellerEl.textContent = sellerLine(name?.label, name);
    card.markDirty();
  });
}

// #3681: the last range the world reported for the open card, so the card can be
// worked out again when the owned list arrives after it opened.
let lastInRange = false;

// Read once per page load (and again after a purchase); the card opens at once and
// says "You already own this." when the answer arrives, never waiting on it.
function refreshOwnedState(review, { force = false } = {}) {
  Promise.all([loadOwnedProducts({ force }), loadUnratedOrders({ force }), (currentAuthUser ? loadShippingDestination(fetchShippingDestination, { force }) : null)]).then(() => {
    if (review === openReview) syncProductCardActions(review, lastInRange);
  });
}

// #4602: the switch or the country changed in Settings; a card that is open says what is now true.
onShippingDestinationChange(() => { if (openReview) syncProductCardActions(openReview, lastInRange); });
// #4664: the answer about baskets arrived after a card was already open.
onBasketConfig(() => { if (openReview) syncProductCardActions(openReview, lastInRange); });

// Called by the Buy flow once a purchase has finished, so a card that is still
// open says so for what was just bought.
export function refreshOwnedAfterPurchase() {
  if (openReview) refreshOwnedState(openReview, { force: true });
  else { loadOwnedProducts({ force: true }); loadUnratedOrders({ force: true }); }
}

// #3775: after a rating is saved, the order it used is no longer unrated.
export function refreshRatedOrders() {
  if (openReview) refreshOwnedState(openReview, { force: true });
  else loadUnratedOrders({ force: true });
}

// #5258: what the seller wrote (src/shop/sellerText.js). The first two lines show on the card itself (cut by the stylesheet); More shows
// all of it and the detail rows.
function fillSellerTextOnCard(template) {
  fillSellerText({ description: descriptionEl, full: descriptionFullEl, specs: specsEl, details: detailsEl }, template);
}

function fillCard(review) {
  const { name, priceText, notes } = productInfoParts(review.mesh.userData.template);
  nameEl.textContent = name;
  priceEl.textContent = isSceneryProduct(review.mesh.userData.template) ? '' : priceText ?? ''; // #5160 (d): scenery shows no price
  fillSellerLine(review);
  refreshOwnedState(review);
  notesEl.textContent = notes.map((note) => `(${note})`).join(' ');
  fillSellerTextOnCard(review.mesh.userData.template);
  cardEl.setAttribute('aria-label', name);
  viewCanvas.setAttribute('aria-label', `Turning view of ${name}. Swipe it, or press the left or right arrow key on the card, to turn it.`); // #5495
  // #3824, #5784: the one buying button names what it adds and for how much; the visible words "Add to cart" stay first.
  basketBtn.setAttribute('aria-label', `Add to cart: ${name}${priceText ? `, ${priceText}` : ''}`);
  stateEl.textContent = '';
  for (const btn of [basketBtn, openCartBtn, reviewBtn, returnPolicyBtn]) btn.classList.remove('visible');
  moreEl.hidden = true;
  viewCanvas.hidden = false; // #5495
  clearCardPhotos();
  moreBtn.setAttribute('aria-expanded', 'false');
  card.markDirty();
}

// Which petals show, and what the card says when it offers nothing. Called by
// updateReviewFade (worldSprites.js) whenever the tapped product or whether the
// shopper stands next to it changes. The decision itself is productCardState.
// #3945 (part of #3934): the card's own line after a purchase, in place of a "Thank you!" sheet.
// It lasts while this card stays open on this product.
let justBoughtReview = null;
let justBoughtLine = 'Yours now.';
// `line` replaces "Yours now." for a purchase with more to say (#5135: a tab purchase that carried sales tax names it here, once).
export function markProductJustBought(review, line = undefined) {
  justBoughtReview = review;
  justBoughtLine = typeof line === 'string' && line ? line : 'Yours now.';
  if (review && review === openReview) syncProductCardActions(review, lastInRange);
}

export function syncProductCardActions(review, inRange) {
  if (!review || review !== openReview) return;
  lastInRange = inRange;
  const template = review.mesh.userData.template;
  const state = productCardState({ template, inRange, owned: isOwnedProduct(template?.templateId), hasUnratedOrder: hasUnratedOrder(template?.templateId), unshippable: doesNotShipToMe(template), basketEnabled: basketCheckoutEnabled() });
  basketBtn.classList.toggle('visible', !!state.canAddToBasket);
  reviewBtn.classList.toggle('visible', state.canReview);
  returnPolicyBtn.classList.toggle('visible', state.canReturnPolicy);
  // More is always there: Report this product (#4690) and Report a review (#4767) sit in it whatever else applies, so
  // hiding it when neither Rate nor Return policy applied left the reports out of reach.
  moreBtn.hidden = false;
  // A purchase that has more to say than "Yours now." (#5135: the sales tax a tab purchase carried) keeps saying it while its card stays open:
  // for an avatar the owned line arrives a moment after the Buy and would otherwise replace the one place the tax is named.
  const justBought = review === justBoughtReview;
  stateEl.textContent = justBought && justBoughtLine !== 'Yours now.' ? justBoughtLine : (state.stateText || (justBought ? justBoughtLine : ''));
  card.markDirty();
}

// #4958: with shipping costs switched on, a signed-in shopper whose saved address the product is sent to sees the one price (shipping
// included) on the card, the same figure the payment sheet and the order carry; the goods price stands until it arrives and wherever
// there is nothing to add. The card never waits on it.
const cardPriceGate = createCardPriceGate();
function refreshShippingIncludedPrice(review) {
  if (!currentAuthUser) return;
  const ticket = cardPriceGate.begin();
  const paint = (quote) => {
    if (!cardPriceGate.accepts(ticket, review, openReview)) return;
    const template = review.mesh.userData.template;
    const { name, priceText } = productInfoParts(template);
    // Repainted to whatever the latest answer says: the marked figure, or the goods price when there is none to add.
    const text = withTabPrice(withBankPrice(cardPriceText(priceText, quote, formatPriceCents), quote, formatPriceCents), quote, formatPriceCents); // #5813: the bank price, or what goes on a tab, beside it while the model is on
    priceEl.textContent = text ?? '';
    basketBtn.setAttribute('aria-label', `Add to cart: ${name}${text ? `, ${text}` : ''}`);
    card.markDirty();
  };
  // Asked when shipping costs are on, or (#5813) when the price model is, which adds the bank price beside the card price.
  Promise.all([loadShippingConfig(), learnBankPriceModel()]).then(([on, bankModel]) => {
    if (!(on || bankModel === true) || !cardPriceGate.accepts(ticket, review, openReview)) return null;
    const instanceId = review.mesh.userData.instanceId;
    if (!instanceId || review.mesh.userData.template?.priceCents == null) return null;
    return getPurchasePriceForMe(instanceId).then(paint, () => paint(null)); // no answer: the goods price
  }).catch(() => { /* nothing to repaint */ });
}

// #4958: the shopper's saved addresses changed (Settings > Addresses), so which address Buy starts on may be another one: an open card asks again.
onSavedAddressesChange(() => { if (openReview) refreshShippingIncludedPrice(openReview); });

export function openProductCard(review) {
  yieldPurchaseConfirmation(); // #5804: a new card takes the place of the last purchase's confirmation
  const reopened = review === openReview;
  openReview = review;
  if (!reopened) {
    noteProductCardOpened(performance.now());
    // #5784: the cart is the one way to buy; a card that opens while the page does not know the cart can be paid for asks again.
    if (!basketCheckoutEnabled()) void retryBasketConfig();
    fillCard(review);
    cardView.open(review.mesh.userData.template);
    refreshShippingIncludedPrice(review);
    card.resetPlacement();
    // Place it before it is shown, so it never flashes at the corner.
    cardEl.hidden = false;
    updateProductCard();
    // Restart the bloom for a different product, even when a card was open.
    card.bloom();
  }
}

export function closeProductCard() {
  if (openReview === null && cardEl.hidden) return;
  openReview = null;
  cardView.close();
  noteProductCardClosed();
  justBoughtReview = null;
  card.close();
}

// A panel opened from the flower stands alone on the world: an open card goes (see budPanels.js).
document.addEventListener(BUD_PANEL_OPENED, () => { setShopTappedProduct(null); closeProductCard(); });

// #3824: the key way to a product. Opens the card of the next nearest product (or the previous with
// `direction` -1), says its name and place in the list in a polite live region, and puts keyboard
// focus on the card so Tab reaches its buttons and Escape folds it (focus goes back to the page).
// Returns false when no product is near.
const nearbyStatusEl = document.getElementById('shop-nearby-status');
const scratchNearby = new THREE.Vector3();
const scratchForward = new THREE.Vector3();
// #4049: one entry per product (a wall of one product is one entry, with a count), nearest first.
const productKey = (review) => { const t = review.mesh.userData.template; return t?.templateId ?? t?.name ?? review; };
const nearbyGroups = () => groupNearby(shopReviews, (review) => review.mesh.getWorldPosition(scratchNearby).distanceTo(camera.position), productKey);
const nearbyList = () => nearbyGroups().map((g) => g.item);

// Opens one product's card the way a tap does, with the same focus and announcement as N.
function showNearbyProduct(review, position, total) {
  setShopTappedProduct(review);
  openProductCard(review);
  if (nearbyStatusEl) nearbyStatusEl.textContent = nearbyAnnouncement(nameEl.textContent, position, total);
  cardEl.focus({ preventScroll: true });
}

export function stepToNearbyProduct(direction = 1) {
  const list = nearbyList();
  const step = stepNearby(list, openReview, direction);
  if (!step) {
    if (nearbyStatusEl) nearbyStatusEl.textContent = NO_NEARBY_PRODUCTS;
    return false;
  }
  showNearbyProduct(step.item, step.position, step.total);
  return true;
}

// The Nearby leaf (src/shop/nearbyLeaf.js): the same nearest-first products N steps through, as rows
// a screen reader can reach by name. `choose()` opens that product's card.
export function nearbyProductChoices() {
  const groups = nearbyGroups();
  const list = groups.map((g) => g.item);
  const forward = camera.getWorldDirection(scratchForward);
  return groups.map(({ item: review, count }, at) => {
    const world = review.mesh.getWorldPosition(scratchNearby);
    const x = world.x;
    const y = world.y;
    const metres = world.distanceTo(camera.position);
    return {
      name: nameWithCount(productInfoParts(review.mesh.userData.template).name, count),
      distance: distanceWords(metres),
      // #4044: which way it is from where the person is looking (plain words, no compass).
      direction: directionWords({ x: forward.x, y: forward.y }, { x: x - camera.position.x, y: y - camera.position.y }),
      // Turns the view to face it first (never moves the avatar), then opens the card where it now is.
      choose: () => {
        turnViewToward(x, y);
        showNearbyProduct(review, at + 1, list.length);
      },
    };
  });
}

// A shopper folding the card away themselves (the close button, Escape): the
// tapped product is forgotten too, so its highlight and its Rate/Buy gating go.
function dismissProductCard() {
  // #3824: focus on the card goes back to the page with it, not to nothing. #4594: blur() leaves it on the body, so the
  // next Tab started at the top of the page; the world is the place a person was, and the canvas is a tab stop.
  if (cardEl.contains(document.activeElement)) {
    const world = document.getElementById('app');
    if (world) world.focus({ preventScroll: true });
    else document.activeElement.blur();
  }
  setShopTappedProduct(null);
  closeProductCard();
}

// Per frame while a card is open (src/shop/flightMovement.js, right after the
// camera has been positioned for this frame).
export function updateProductCard() {
  if (!openReview || cardEl.hidden) return;
  const mesh = openReview.mesh;
  const world = mesh.getWorldPosition(scratchWorld);
  const dims = meshDimensions(mesh);
  card.place(world, 0.5 * Math.max(dims.width, dims.depth, dims.height, 0.05));
  cardView.tick(performance.now()); // #5495: one frame of the card's own view (it runs no loop of its own)
}

moreBtn.addEventListener('click', () => {
  const opening = moreEl.hidden;
  moreEl.hidden = !opening;
  viewCanvas.hidden = opening; // #5495: More takes the room the view had, so every control in it stays reachable on a phone
  // #5258: the whole description is under More only when the face's two lines cut it short (measured now, with the face laid out).
  if (opening) showFullDescription({ full: descriptionFullEl, specs: specsEl, details: detailsEl }, isCutShort(descriptionEl));
  moreBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
  card.markDirty();
  // #5286: the seller's own photos, if this product has any; fetched once per product, and the card re-measures when they arrive.
  if (opening && openReview) {
    const review = openReview;
    const template = review.mesh.userData.template;
    if (!isSceneryProduct(template)) {
      showCardPhotos(template?.templateId, productInfoParts(template).name, () => review === openReview && !moreEl.hidden)
        .then((shown) => { if (shown) card.markDirty(); });
    }
  }
});
// #4612: "Add to basket" says in the card's own line what happened, and a refusal stays until the card changes.
basketBtn.addEventListener('click', async () => {
  const review = openReview;
  if (!review) return;
  if (!currentAuthUser && !(await requireLogin('signup', 'Log in or sign up to keep a cart.'))) return;
  basketBtn.disabled = true;
  try {
    stateEl.textContent = await addInstanceToBasket(review.mesh.userData.instanceId, review.mesh.userData.template?.priceCents); // #5969: the price the card showed
    if (review === openReview) openCartBtn.classList.add('visible'); // #5784
  } catch (err) {
    if (review === openReview) stateEl.textContent = err.message || 'That did not work. Try again.';
  } finally {
    basketBtn.disabled = false;
    card.markDirty();
  }
});
// #5784: Open cart, shown after Add to cart. The card keeps what it said; the cart opens over the world like any leaf.
openCartBtn.addEventListener('click', () => { openBasketLeaf(); });
// #4690: Report this product. The reason is optional; the outcome is said on the card's own line, and it never says whether
// the listing was hidden or tells the seller (a report is invisible to the reported). Limits arrive in the server's words.
reportBtn.addEventListener('click', async () => {
  const review = openReview;
  const templateId = review?.mesh.userData.template?.templateId;
  if (!templateId) return;
  if (!currentAuthUser && !(await requireLogin('signup', 'Log in or sign up to report a product.'))) return;
  const answer = await promptReportReason({ title: 'Report this product as counterfeit or against the rules?' });
  if (answer === null) return;
  reportBtn.disabled = true;
  let line;
  try {
    await reportProduct(templateId, answer.reason);
    line = 'Report sent. Thank you.';
  } catch (err) {
    line = err?.status === 409 ? 'You have already reported this product.' : `Couldn't send the report. ${err?.message || 'Try again.'}`;
  } finally {
    reportBtn.disabled = false;
  }
  if (review === openReview) {
    stateEl.textContent = line;
    card.markDirty();
  }
});
// #4767: Report a review. The reviews other people wrote on this product (the newest five) are listed in the report dialog,
// none chosen; the outcome is said on the card's own line and never tells the author or says anything was hidden.
reportReviewBtn.addEventListener('click', async () => {
  const review = openReview;
  const templateId = review?.mesh.userData.template?.templateId;
  if (!templateId) return;
  if (!currentAuthUser && !(await requireLogin('signup', 'Log in or sign up to report a review.'))) return;
  reportReviewBtn.disabled = true;
  let others = [];
  let line = '';
  try {
    const { reviews } = await fetchProductReviews(templateId);
    others = reviews.filter((entry) => entry.userId && entry.userId !== currentAuthUser?.userId).slice(-5).reverse();
    if (!others.length) line = 'There are no reviews by other people to report.';
  } catch (err) {
    line = `Couldn't load the reviews. ${err?.message || 'Try again.'}`;
  }
  reportReviewBtn.disabled = false;
  if (!line) {
    const answer = await promptReportReason({
      title: 'Which review do you want to report?',
      choices: others.map((entry) => ({ id: entry.reviewId, label: `${entry.authorLabel}, ${entry.rating} ${entry.rating === 1 ? 'star' : 'stars'}${entry.text ? `: ${entry.text}` : ''}` })),
    });
    if (answer === null) return;
    reportReviewBtn.disabled = true;
    try {
      await reportProductReview(templateId, answer.choice, answer.reason);
      line = 'Report sent. Thank you.';
    } catch (err) {
      line = `Couldn't send the report. ${err?.message || 'Try again.'}`;
    } finally {
      reportReviewBtn.disabled = false;
    }
  }
  if (review === openReview) {
    stateEl.textContent = line;
    card.markDirty();
  }
});
closeBtn.addEventListener('click', dismissProductCard);
// Escape folds the card, unless a modal has just used that same Escape (the
// shared modal handler in src/ui/modal.js calls preventDefault when it does):
// cancelling the Buy confirmation must not also fold the card behind it.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && openReview && !event.defaultPrevented) dismissProductCard();
});

// e2e-only (same window.__test* convention as the rest of Shop): where the
// last frame put the tapped product on screen, so a test can check the card
// sits beside it and follows it. null when no card is open. Inert otherwise.
window.__testProductCardAnchor = () => card.anchor();
