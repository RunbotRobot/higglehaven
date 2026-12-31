// #2627 (leaf of #2563, itself part of #2504/#2500's src/main.js module
// split -- see #2503's design comment and #2563's own breakdown comment
// for the full dependency map): Shop mode's proximity-faded sign-post/
// calendar-event/product-review sprite rendering -- the community sign and
// calendar text-sprite stacks, product reviews, the shared per-frame fade
// loops for all three, and the tap-to-inspect preview's own info-text
// builder and raycast-resolution helper.
//
// Depends on shop/presenceAndContent.js (#2626, already landed) --
// registerShopSign/registerShopCalendar/registerShopReview here are called
// FROM that module's loadShopLandletInstances as each sign/calendar/review
// instance loads in; that module's own import now points here instead of
// main.js. Also depends on shop/avatar.js (#2623)/shop/flightMovement.js
// (#2624) only indirectly, via the shared camera this module reads for
// distance-based fade -- no direct import from either.
//
// Deliberately NOT included here, even though it was declared and called
// right alongside this module's own functions in main.js before -- a
// genuinely different concern: the product-preview modal, checkout/Stripe
// flow, confetti, and the buy/review-button click handlers now live in
// src/shop/productCheckout.js (#2628). The single tap-to-inspect click
// listener that sets shopTappedProduct and opens/closes the preview modal
// stays in main.js, which calls findTappedShopProduct forward from here --
// this module doesn't own that listener. spawnConfettiBurst (productCheckout.js's
// own territory) is called forward from checkScheduledCalendarEvents below
// the same way, now imported from there instead of main.js.
//
// shopTappedProduct/shopReviewHintsVisible/shopReviewHintsProduct/
// shopHighlightedProduct move here (updateReviewFade's own primary state --
// it's the only function that recomputes them every frame), along with
// nearestActiveSign/nearestActiveCalendar (updateSignFade's/
// updateCalendarFade's own equivalent). main.js's tap-to-inspect click
// listener and unloadShopLandletInstances (the claimed-landlet counterpart
// to presenceAndContent.js's own loadShopLandletInstances, staying in
// main.js for the same forward-import reason that module's own header
// comment gives) both need to reset one or more of these on a tap/unload --
// an ES import binding is read-only from the importing side, so main.js
// gets setShopTappedProduct/setShopReviewHintsVisible/
// setShopReviewHintsProduct/setShopHighlightedProduct/setNearestActiveSign/
// setNearestActiveCalendar setters rather than reassigning directly, same
// shape shop/avatar.js's own setShopAvatar/shop/presenceAndContent.js's own
// setShopBuilderLabel(s) already established. shopSigns/shopCalendars/
// shopReviews move here too, but need no setters -- main.js only ever
// mutates them in place (.push()/.splice()), never reassigns the array
// itself.
//
// shopEquippedAvatarSkeletonSignature stays in main.js (set elsewhere,
// during avatar equip/swap, not sprite-rendering's own concern) -- exported
// there, read here by productInfoText, never reassigned by this module.
// Same for formatPriceCents/DIGITAL_GOOD_DISCLAIMER_TEXT (already exported).
// animationCompatibility/animationCompatibilityLabel moved to ./mode.js
// (#2565) -- imported from there instead now; a circular import with that
// module (which itself imports several things back from this one), same
// shape every other extracted leaf here already uses.
import { digitalNoticeText } from './digitalNotice.js';
import { loadWhileInScene } from './loadWhileInScene.js';
import { makeSignSurface } from './signSurface.js';
import { postsKey, refreshDue, shouldApplyRefresh } from './signRefresh.js'; // #6047
import { SHIPPING_ZONE_IDS, shippingNote, shippingZonesOf } from '../../shared/shipping-zones.js';
import * as THREE from 'three';
import { camera } from '../world/scene.js';
import { builderId } from '../world/state.js';
import { meshDimensions } from '../world/models.js';
import { handleForInstanceHit } from './instanceBatching.js';
import { addSelectionOutline, removeSelectionOutline } from '../build/scene.js';
import {
  fetchSignPosts, fetchCalendarEvents, triggerCalendarEvent, fetchProductReviews,
} from '../api.js';
import { createReviewCache, REVIEW_FAILURE_BACKOFF_MS } from './reviewCache.js';
import {
  shopEquippedAvatarSkeletonSignature, formatPriceCents, DIGITAL_GOOD_DISCLAIMER_TEXT,
} from '../main.js';
import { animationCompatibility, animationCompatibilityLabel } from './mode.js';
// #2628: spawnConfettiBurst now lives in src/shop/productCheckout.js.
import { spawnConfettiBurst } from './productCheckout.js';
// #3651: the tapped product's card (replacing the old preview modal's own
// buttons) is told here, every time the range/priced gate changes, which of
// its petals to show.
import { syncProductCardActions } from './productCard.js';

const shopSignHintEl = document.getElementById('shop-sign-hint');
const shopCalendarHintEl = document.getElementById('shop-calendar-hint');

// Community signs (docs/SPEC.md §6, docs/API.md's "Community signs") --
// shopper-authored posts fade in as the camera approaches a sign and back
// out past it, rather than a hard show/hide cutoff, the same
// proximity-as-opacity idea the spec's own in-world social feed calls for
// generally ("size/opacity as a function of distance"). SIGN_INTERACT_RADIUS_M
// is deliberately much tighter than the fade radius — close enough to
// plausibly be able to read the sign at all before "Leave a note" appears.
const SIGN_FADE_NEAR_M = 4; // fully opaque at/within this distance
const SIGN_FADE_FAR_M = 20; // fully transparent at/beyond this distance
const SIGN_INTERACT_RADIUS_M = 8;
const SIGN_MAX_VISIBLE_POSTS = 5;
// Community calendar (docs/SPEC.md §6, docs/API.md's "Community
// calendar") reuses the SIGN_FADE_NEAR_M/SIGN_FADE_FAR_M/
// SIGN_INTERACT_RADIUS_M/SIGN_MAX_VISIBLE_POSTS constants above directly
// rather than declaring near-duplicate CALENDAR_* ones — they're generic
// "how far can you read floating in-world text" thresholds, not anything
// specific to signs, so there's nothing calendar-specific to tune
// separately (unlike the backend's own deliberately-separate table/flag).

// Every currently-loaded community-sign instance: { mesh, group, instanceId,
// posts, sprites }. Populated/torn down alongside its landlet's own
// objects (see loadShopLandletInstances/unloadShopLandletInstances) rather
// than kept in its own load radius — a sign is exactly as "loaded" as the
// rest of its landlet.
export const shopSigns = [];
export let nearestActiveSign = null; // whichever sign #shop-sign-hint currently targets, or null
export function setNearestActiveSign(value) {
  nearestActiveSign = value;
}
// Same shape/lifecycle as shopSigns above, for community-calendar instances.
export const shopCalendars = [];
export let nearestActiveCalendar = null;
export function setNearestActiveCalendar(value) {
  nearestActiveCalendar = value;
}
// Same shape/lifecycle as shopSigns above, for every placed instance's
// reviews (no opt-in flag — see registerShopReview) — a
// {mesh, group, templateId, reviews, sprites} entry per loaded one, with
// `reviews` populated once rather than re-fetched.
export const shopReviews = [];
// The product preview modal's own content/visibility is driven by this
// (see main.js's own tap handler) — showing it the instant a shopper
// wanders near anything read as noisy/intrusive, closer to a tooltip stuck
// to the cursor than an intentional "what is this." Requiring a tap makes
// seeing it a deliberate choice.
//
// Owner (Control Room, N42): the buy/review hints used to be purely
// proximity-driven (visible whenever nearest-in-range, no tap needed) —
// "walking near a product should not make the buttons appear... they
// should only appear after the user taps the product." Now shares this
// same tapped-product state instead of its own nearest-by-distance
// tracking, so a shopper has to deliberately tap before either button can
// show. Still range-gated on top of that (see updateReviewFade below) —
// walking away from a tapped product hides its buttons again, the same
// physical-interaction requirement every other in-world hint (signs,
// calendar events) already enforces.
export let shopTappedProduct = null;
export function setShopTappedProduct(value) {
  shopTappedProduct = value;
}
export let shopReviewHintsVisible = false;
export function setShopReviewHintsVisible(value) {
  shopReviewHintsVisible = value;
}
// #994: which product shopReviewHintsVisible/canBuy were last computed for
// -- updateReviewFade's own change-detection used to key purely off
// tappedInRange, so retapping a *different* product without ever leaving
// SIGN_INTERACT_RADIUS_M (two nearby items on the same shelf, say) left
// the Buy/Return-Policy hints showing the previous product's priced state.
export let shopReviewHintsProduct = null;
export function setShopReviewHintsProduct(value) {
  shopReviewHintsProduct = value;
}
// #1810: which product's mesh currently carries addSelectionOutline's
// highlight -- mirrors shopReviewHintsProduct's own "last computed for"
// role, so updateReviewFade can tell a highlight change from a no-op on
// the same product it's already applied to.
export let shopHighlightedProduct = null;
export function setShopHighlightedProduct(value) {
  shopHighlightedProduct = value;
}

// A sign starts with no posts loaded — fetched once, here, right as it
// enters the world (rather than re-fetched on every proximity tick), then
// kept in sync locally by main.js's own promptLeaveNote-equivalent click
// handler's optimistic append. If the fetch loses the race with the
// landlet being unloaded again (camera wandered off before it resolved),
// the `shopSigns.includes` check drops the result on the floor rather than
// resurrecting sprites for a sign that's no longer in the scene.
export function registerShopSign(mesh, entry) {
  const sign = { mesh, group: entry.group, instanceId: mesh.userData.instanceId, posts: [], sprites: [] };
  shopSigns.push(sign);
  loadWhileInScene({
    fetch: () => fetchSignPosts(sign.instanceId),
    isInScene: () => shopSigns.includes(sign),
    onResult: ({ posts }) => {
      sign.posts = posts;
      rebuildSignSprites(sign);
    },
  });
}

export function disposeSignSprites(sign) {
  for (const surface of sign.sprites) {
    sign.group.remove(surface);
    surface.material.map?.dispose();
    surface.material.dispose();
    surface.geometry?.dispose?.();
  }
  sign.sprites = [];
}

// #5026 leaf a: a sign's notes are written on a face of the item itself (src/shop/signSurface.js), newest first, in place
// of the floating text that used to stand above it. `sign.sprites` keeps its name and holds the one panel (or nothing),
// so the per-frame fade and the disposal on unload still reach it. Opacity starts at 0 and is driven entirely by
// updateSignFade() every frame, not set here. A sign with no notes draws nothing in Shop.
export function rebuildSignSprites(sign) {
  disposeSignSprites(sign);
  const surface = makeSignSurface(sign.mesh, sign.posts.map((post) => post.text));
  if (surface) {
    sign.group.add(surface.panel);
    sign.sprites.push(surface.panel);
  }
  // e2e-only hook (the same "expose computed state purely for verification" convention as before, #1594): what was
  // drawn and where, so a test can confirm the panel stands on a face of the sign's own box without reading pixels.
  window.__lastSignSpriteDebug = surface
    ? { onSurface: true, lines: surface.lines, faceWidthM: surface.faceWidthM, faceHeightM: surface.faceHeightM, panelCount: sign.sprites.length, meshZ: sign.mesh.position.z, meshHeight: meshDimensions(sign.mesh).height, panelZ: surface.panel.matrix.elements[14] }
    : { onSurface: false, lines: 0, panelCount: 0 };
}

// A single line of white-on-dark text baked into a canvas texture — the
// simplest possible in-world text rendering, and enough for a short social
// post. Long posts (up to 280 chars server-side) are truncated for display;
// this is a floating nameplate-style sign, not a page to scroll.
function makeSignPostSprite(text) {
  const display = text.length > 70 ? `${text.slice(0, 69)}…` : text;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const fontSize = 48;
  ctx.font = `${fontSize}px sans-serif`;
  const paddingX = 20;
  canvas.width = Math.ceil(ctx.measureText(display).width) + paddingX * 2;
  canvas.height = Math.round(fontSize * 1.7);
  // Sizing the canvas above resets its 2D context — font has to be set again
  // before the actual draw calls below.
  ctx.font = `${fontSize}px sans-serif`;
  ctx.fillStyle = 'rgba(20, 24, 18, 0.85)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#f5f5f0';
  ctx.textBaseline = 'middle';
  ctx.fillText(display, paddingX, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(material);
  const WORLD_UNITS_PER_PX = 0.012; // tuned so a typical post reads clearly from SIGN_INTERACT_RADIUS_M away
  sprite.scale.set(canvas.width * WORLD_UNITS_PER_PX, canvas.height * WORLD_UNITS_PER_PX, 1);
  return sprite;
}

// Community calendar — same lifecycle as the community-sign functions above. #5026 leaves e and f: its events are written
// on a face of the item itself, on the same surface as a sign's notes (src/shop/signSurface.js), in place of the floating
// text that used to stand above it ("a sign reads as written on the thing itself"). A calendar has no writing choices of
// its own yet, so it takes the defaults.
// #4907: the server accepts an event only from the lándlet's own builder (requireOwnedLandlet).
export function calendarIsOwnedByViewer(calendar) {
  const owner = calendar?.entry?.record?.ownerBuilderId;
  return Boolean(owner) && owner === builderId;
}

export function registerShopCalendar(mesh, entry) {
  const calendar = { mesh, group: entry.group, entry, instanceId: mesh.userData.instanceId, events: [], sprites: [] };
  shopCalendars.push(calendar);
  loadWhileInScene({
    fetch: () => fetchCalendarEvents(calendar.instanceId),
    isInScene: () => shopCalendars.includes(calendar),
    onResult: ({ events }) => {
      calendar.events = events;
      rebuildCalendarSprites(calendar);
    },
  });
}

export function disposeCalendarSprites(calendar) {
  for (const surface of calendar.sprites) {
    calendar.group.remove(surface);
    surface.material.map?.dispose();
    surface.material.dispose();
    surface.geometry?.dispose?.();
  }
  calendar.sprites = [];
}

// `calendar.sprites` keeps its name and holds the one panel (or nothing), so updateCalendarFade and the disposal on unload
// still reach it, exactly as for a sign. Opacity starts at 0 and is driven by updateCalendarFade(). A calendar with no events
// draws nothing in Shop.
export function rebuildCalendarSprites(calendar) {
  disposeCalendarSprites(calendar);
  const surface = makeSignSurface(calendar.mesh, calendar.events.map((event) => `${event.authorLabel}: ${event.text}`));
  if (surface) {
    calendar.group.add(surface.panel);
    calendar.sprites.push(surface.panel);
  }
  // e2e-only hook, as for signs (#1594, #1642): what was drawn and where. `spriteZs` stays (empty) so nothing reading the old
  // shape throws.
  window.__lastCalendarSpriteDebug = surface
    ? { onSurface: true, lines: surface.lines, panelCount: calendar.sprites.length, meshZ: calendar.mesh.position.z, meshHeight: meshDimensions(calendar.mesh).height, panelZ: surface.panel.matrix.elements[14], spriteZs: [] }
    : { onSurface: false, lines: 0, panelCount: 0, spriteZs: [] };
}

const scratchSignWorldPos = new THREE.Vector3();

// Called every Shop-mode frame (not throttled like updateShopProximity —
// opacity needs to read as a smooth fade, not a 400ms-stepped one). Two
// independent jobs: fade every loaded sign's post sprites by the camera's
// distance to that sign, and track which single nearest in-range sign (if
// any) #shop-sign-hint currently targets.
export function updateSignFade() {
  let nearest = null;
  let nearestDistance = Infinity;
  for (const sign of shopSigns) {
    const world = sign.mesh.getWorldPosition(scratchSignWorldPos);
    const distance = world.distanceTo(camera.position);
    const opacity = 1 - THREE.MathUtils.clamp(
      (distance - SIGN_FADE_NEAR_M) / (SIGN_FADE_FAR_M - SIGN_FADE_NEAR_M), 0, 1,
    );
    for (const sprite of sign.sprites) sprite.material.opacity = opacity;
    if (distance <= SIGN_INTERACT_RADIUS_M && distance < nearestDistance) {
      nearest = sign;
      nearestDistance = distance;
    }
  }
  if (nearest !== nearestActiveSign) {
    nearestActiveSign = nearest;
    shopSignHintEl.classList.toggle('visible', !!nearest);
  }
  if (nearest) refreshSignNotes(nearest);
}

// #6047: the notes of the sign someone is standing at are read again every few seconds (signRefresh.js), so a note another person
// writes there appears without waiting for the lándlet to load again. Errors are ignored: the next interval tries again.
function refreshSignNotes(sign) {
  if (window.__testDisableSignRefresh) return; // e2e only: a test of the stale-note recovery needs the page not to read again by itself
  const nowMs = performance.now();
  if (!refreshDue({ nowMs, lastAtMs: sign.refreshedAtMs ?? null, inFlight: sign.refreshing === true, hidden: document.hidden })) return;
  sign.refreshedAtMs = nowMs;
  sign.refreshing = true;
  const keyAtRequest = postsKey(sign.posts);
  fetchSignPosts(sign.instanceId).then(({ posts }) => {
    if (shopSigns.includes(sign) && shouldApplyRefresh(keyAtRequest, sign.posts, posts)) {
      sign.posts = posts;
      rebuildSignSprites(sign);
    }
  }).catch(() => {}).finally(() => { sign.refreshing = false; });
}

// Community calendar's own per-frame fade — identical logic to
// updateSignFade above, over shopCalendars instead of shopSigns.
export function updateCalendarFade() {
  let nearest = null;
  let nearestDistance = Infinity;
  for (const calendar of shopCalendars) {
    const world = calendar.mesh.getWorldPosition(scratchSignWorldPos);
    const distance = world.distanceTo(camera.position);
    const opacity = 1 - THREE.MathUtils.clamp(
      (distance - SIGN_FADE_NEAR_M) / (SIGN_FADE_FAR_M - SIGN_FADE_NEAR_M), 0, 1,
    );
    for (const sprite of calendar.sprites) sprite.material.opacity = opacity;
    if (distance <= SIGN_INTERACT_RADIUS_M && distance < nearestDistance) {
      nearest = calendar;
      nearestDistance = distance;
    }
  }
  if (nearest !== nearestActiveCalendar) {
    nearestActiveCalendar = nearest;
    // #4907: only the lándlet's own builder can post an event, so anyone else is offered the list (and Report), not a form.
    if (nearest) shopCalendarHintEl.textContent = calendarIsOwnedByViewer(nearest) ? 'Add an event' : 'Events';
    shopCalendarHintEl.classList.toggle('visible', !!nearest);
  }
}

// Every placed instance starts with no reviews loaded. The list belongs to the
// product (templateId), not to the placement, so #3463 made one request per
// product, shared by every placement of it (see reviewCache.js): an 829-brick
// wall used to fire 829 identical requests as it loaded. Each placement gets
// its own copy of the answer, so a review a shopper posts next to one
// placement still changes only that one until the next load (the same
// cosmetic edge case as before).
// Every wait is longer than the cache's own failure backoff, or the retry would
// just be handed the same remembered failure.
const REVIEW_LOAD_RETRY_DELAYS_MS = [REVIEW_FAILURE_BACKOFF_MS + 1000, 15000, 40000];
const productReviewCache = createReviewCache({ fetchReviews: (templateId) => fetchProductReviews(templateId) });

// A shopper's own post, edit or delete: the next placement to load must ask again.
export function invalidateProductReviews(templateId) {
  productReviewCache.invalidate(templateId);
}

export function registerShopReview(mesh, entry) {
  const review = { mesh, group: entry.group, templateId: mesh.userData.template.templateId, reviews: [], sprites: [] };
  shopReviews.push(review);
  // #4313: the cache remembers a failure for REVIEW_FAILURE_BACKOFF_MS and
  // only another placement asked again, so a product with one placement showed
  // no ratings for the whole visit. Ask again while this placement is in the
  // scene, the first time after the backoff has passed.
  loadWhileInScene({
    fetch: () => productReviewCache.get(review.templateId),
    isInScene: () => shopReviews.includes(review),
    delays: REVIEW_LOAD_RETRY_DELAYS_MS,
    onResult: ({ reviews }) => {
      review.reviews = reviews.slice();
      rebuildReviewSprites(review);
    },
  });
}

export function disposeReviewSprites(review) {
  for (const sprite of review.sprites) {
    review.group.remove(sprite);
    sprite.material.map?.dispose();
    sprite.material.dispose();
  }
  review.sprites = [];
}

export function rebuildReviewSprites(review) {
  disposeReviewSprites(review);
  const baseHeight = meshDimensions(review.mesh).height;
  const recent = review.reviews.slice(-SIGN_MAX_VISIBLE_POSTS);
  recent.forEach((r, i) => {
    const stars = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
    const label = r.text ? `${r.authorLabel} ${stars}: ${r.text}` : `${r.authorLabel} ${stars}`;
    const sprite = makeSignPostSprite(label);
    // #1642: same mesh-center-vs-base fix as rebuildCalendarSprites/
    // rebuildSignSprites (#1594) just above — review.mesh.position.z is
    // the mesh's own vertical center, not its base.
    sprite.position.set(review.mesh.position.x, review.mesh.position.y, review.mesh.position.z + baseHeight / 2 + 0.4 + i * 0.5);
    sprite.material.opacity = 0;
    review.group.add(sprite);
    review.sprites.push(sprite);
  });
  // #1642: same e2e-verification hook as rebuildSignSprites' own
  // window.__lastSignSpriteDebug (#1594).
  window.__lastReviewSpriteDebug = { meshZ: review.mesh.position.z, meshHeight: baseHeight, spriteZs: review.sprites.map((s) => s.position.z) };
}

// #6067: e2e-only. The hook above holds whichever product's reviews were drawn LAST, and every placed product draws its
// own (an empty list for one nobody has reviewed), each when its own request answers. So a walk that placed a reviewed
// product beside an unreviewed one read whichever answered second: main went red when the unreviewed one did. This reads
// one placement's review lines by its instance id, whatever else was drawn since.
window.__testReviewSpriteDebug = (instanceId) => {
  const review = shopReviews.find((r) => r.mesh.userData.instanceId === instanceId);
  if (!review) return null;
  return { meshZ: review.mesh.position.z, meshHeight: meshDimensions(review.mesh).height, reviewCount: review.reviews.length, spriteZs: review.sprites.map((s) => s.position.z) };
};

// Product reviews' own per-frame fade — identical logic to updateSignFade/
// updateCalendarFade above, over shopReviews instead of shopSigns. Also
// drives the buy/review hints' visibility: tapped (shopTappedProduct) AND
// still within interact range, recomputed every frame so walking away from
// a tapped product hides its buttons again without needing a fresh tap.
export function updateReviewFade() {
  let tappedDistance = Infinity;
  let tappedWorldX = null;
  let tappedWorldY = null;
  for (const review of shopReviews) {
    // #6063: only the tapped product's distance is ever used (every other product's reviews are hidden wherever it
    // stands), so the others are not asked where they are. There is one entry here for every placed product, and the
    // question recomputed three matrices each, every frame.
    if (review !== shopTappedProduct) {
      for (const sprite of review.sprites) sprite.material.opacity = 0;
      continue;
    }
    const world = review.mesh.getWorldPosition(scratchSignWorldPos);
    const distance = world.distanceTo(camera.position);
    // #1800: unlike signs/calendars, a review should only be visible once its
    // product has actually been tapped -- pure proximity (the shared
    // SIGN_FADE_NEAR_M/FAR_M curve below) still governs *how* it fades in for
    // the tapped product, it just no longer applies to every nearby review.
    const opacity = review === shopTappedProduct
      ? 1 - THREE.MathUtils.clamp(
        (distance - SIGN_FADE_NEAR_M) / (SIGN_FADE_FAR_M - SIGN_FADE_NEAR_M), 0, 1,
      )
      : 0;
    for (const sprite of review.sprites) sprite.material.opacity = opacity;
    if (review === shopTappedProduct) {
      tappedDistance = distance;
      // #2934: captured here, not re-read from scratchSignWorldPos after the
      // loop -- that vector is overwritten by every later review's own
      // getWorldPosition call in the same loop.
      tappedWorldX = world.x;
      tappedWorldY = world.y;
    }
  }
  const tappedInRange = !!shopTappedProduct && tappedDistance <= SIGN_INTERACT_RADIUS_M;
  // #2931/#2934 (continued): e2e-only debug hook, same convention as
  // window.__lastReviewSpriteDebug above -- added to diagnose a real CI
  // failure where the buy button's own 'visible' class never appeared
  // within e2e/purchase-checkout-real-stripe.test.mjs's 15s wait, with no
  // other way to tell live (from a CI log alone) whether that's because
  // tappedInRange never went true, the template came back unpriced/
  // isTestModel, or something else entirely. tappedWorldX/Y and
  // cameraX/Y were added after a first round of this hook (tappedDistance
  // alone) left an *identical* ~85m reading across two different commits
  // that should have moved the product -- raw positions are what it took
  // to tell "the product's real world position didn't move" apart from
  // "the product moved but the camera followed it to the same gap," which
  // the scalar distance alone couldn't distinguish. Always inert --
  // recomputed every frame regardless, read only if a test chooses to.
  window.__lastShopBuyHintDebug = {
    hasTappedProduct: !!shopTappedProduct,
    tappedDistance,
    tappedInRange,
    tappedWorldX,
    tappedWorldY,
    cameraX: camera.position.x,
    cameraY: camera.position.y,
    priceCents: shopTappedProduct?.mesh.userData.template.priceCents ?? null,
    isTestModel: shopTappedProduct?.mesh.userData.template.isTestModel ?? null,
  };
  // #1810, changed by #5496: the mesh highlight follows the tapped product at any distance, as its card does (a card
  // shows the same details and buttons wherever the shopper stands, so the outline says which product it is about).
  const desiredHighlight = shopTappedProduct;
  if (desiredHighlight !== shopHighlightedProduct) {
    if (shopHighlightedProduct) removeSelectionOutline(shopHighlightedProduct.mesh);
    if (desiredHighlight) addSelectionOutline(desiredHighlight.mesh);
    shopHighlightedProduct = desiredHighlight;
  }
  // #994: recompute on a tapped-product change too, not just a tappedInRange
  // flip -- two nearby in-range products can be tapped one after another
  // without tappedInRange ever toggling, which used to leave the hints
  // showing the previous product's priced state for the new one.
  // #5496: the card no longer depends on distance, so only a change of tapped product needs the card's actions re-read.
  if (tappedInRange !== shopReviewHintsVisible || shopTappedProduct !== shopReviewHintsProduct) {
    shopReviewHintsVisible = tappedInRange;
    shopReviewHintsProduct = shopTappedProduct;
    // #3651: which petals the card shows is decided in one place
    // (productCardState, src/shop/productCardLayout.js), not here: Buy only
    // for a priced, in-stock, non-test product (distance is not a rule, #5496),
    // Rate and Return policy when they apply. The card says in plain words why it
    // offers nothing when it offers nothing.
    syncProductCardActions(shopTappedProduct, tappedInRange);
  }
}

// #3651: the tapped product's facts, split the way its card shows them: the
// name and price lead, and every disclosure (test model, digital good,
// ships to the United States only, no returns, animation compatibility) is a
// note under them, always visible, never hidden behind a petal -- they are
// what a buyer must see before saying yes (docs/SPEC.md §4/§5). The
// "name — price (note) (note)" line the old preview modal showed is
// productInfoText below, built from these same parts, so the wording cannot
// drift.
export function productInfoParts(template) {
  const {
    name, priceCents, metadata, category, skeletonSignature, isTestModel,
  } = template;
  const notes = [];
  // #1946 (owner correction): a test/demo model must read as obviously not
  // a real product wherever a shopper sees it, same tap-to-inspect
  // disclosure slot as the digital-goods/domestic-only/no-returns notes
  // below -- shown first since it overrides the ordinary "is this for sale"
  // assumption the rest of this text otherwise implies.
  if (isTestModel) notes.push('Testing Model — not a real product, not for sale');
  // The "clear higglehaven-controlled disclaimer" digital goods require
  // (docs/SPEC.md §4) — shown to the shopper right where they'd otherwise
  // assume every placed item is a physical one.
  // #4803: an avatar or an animation carries the notice for its category when the seller chose none.
  const digitalNotice = digitalNoticeText(template, DIGITAL_GOOD_DISCLAIMER_TEXT);
  if (digitalNotice) notes.push(digitalNotice);
  // docs/SPEC.md §5's shipping disclosure ("ships to United States only")
  // — same tap-to-inspect treatment as the digital-goods disclaimer above,
  // shown right where a shopper would otherwise assume every item ships
  // internationally like the rest of the catalog.
  // #4601: derived from the zones (shared/shipping-zones.js); a product that ships everywhere has no note.
  if (shippingZonesOf(metadata).length < SHIPPING_ZONE_IDS.length) notes.push(shippingNote(metadata));
  // #659 (owner, Control Room, 2026-09-11): a shopper had no way to see a
  // product's own return policy before buying it — this is the same
  // tap-to-inspect disclosure slot the digital-goods/domestic-only notes
  // above already use, so a no-returns product reads the same way those
  // do: right where a shopper would otherwise assume every item can be
  // returned like the rest of the catalog. A product that DOES accept
  // returns gets no extra text here — the general 99% refund policy
  // (see the Return policy link this same tap also reveals) already
  // covers the default case, and repeating "returns accepted" on every
  // single product would just be noise.
  if (metadata?.noReturns) notes.push('no returns');
  // #1164 (sub-issue of #1161): same tap-to-inspect disclosure slot as the
  // notes above, so a shopper sees whether a standalone animation will
  // actually play against their own currently-equipped avatar before
  // buying it, rather than discovering that only after purchase.
  if (category === 'animation') {
    notes.push(animationCompatibilityLabel(animationCompatibility(skeletonSignature, shopEquippedAvatarSkeletonSignature)));
  }
  return {
    name,
    priceText: priceCents == null ? null : formatPriceCents(priceCents),
    notes,
  };
}

// Shared by main.js's own tap handler and formerly by proximity — the
// actual "name — price (disclaimer)" line for a tapped product.
export function productInfoText(template) {
  const { name, priceText, notes } = productInfoParts(template);
  let text = priceText == null ? name : `${name} — ${priceText}`;
  for (const note of notes) text += ` (${note})`;
  return text;
}

// Walks up from a raycast hit (a model's own nested child mesh — see
// loadModelInstance) to whichever shopReviews entry's root mesh is its
// ancestor, the same findRootProduct pattern Build mode's own click
// handler uses against productMeshes.
// #3402: a hit on a batch's instanced mesh names the placement by instance
// index; everything else resolves by walking up as before.
export function findTappedShopProductFromHit(hit) {
  const handle = handleForInstanceHit(hit.object?.userData?.instanceHandles, hit.instanceId);
  if (handle) return shopReviews.find((r) => r.mesh === handle) ?? null;
  return findTappedShopProduct(hit.object);
}

export function findTappedShopProduct(object) {
  let current = object;
  while (current) {
    const review = shopReviews.find((r) => r.mesh === current);
    if (review) return review;
    current = current.parent;
  }
  return null;
}

// event.triggeredAt is only ever set once a trigger request's own .then()
// resolves — with nothing tracking a request already in flight, a call
// slower than one 10s check interval (slow network, a throttled
// backgrounded tab, or many due events firing in the same tick) let the
// next tick re-issue a request for that same still-untriggered event.
// pendingCalendarEventTriggers closes that gap; eventId is unique enough
// on its own (no instanceId needed) since it's never reused across events.
const pendingCalendarEventTriggers = new Set();
export function checkScheduledCalendarEvents() {
  const nowIso = new Date().toISOString();
  for (const calendar of shopCalendars) {
    for (const event of calendar.events) {
      if (!event.scheduledAt || event.triggeredAt || event.scheduledAt > nowIso) continue;
      if (pendingCalendarEventTriggers.has(event.eventId)) continue;
      pendingCalendarEventTriggers.add(event.eventId);
      triggerCalendarEvent(calendar.instanceId, event.eventId).then(({ event: updated, triggered }) => {
        // Cache the server's own triggeredAt locally regardless of who
        // actually won the race, so a lost race doesn't keep retrying
        // this same event every 10 seconds for the rest of the visit.
        event.triggeredAt = updated.triggeredAt;
        // #436: this request's own await is a real gap the landlet can
        // unload (or reload with a fresh calendar object of the same
        // instanceId) across — main.js's own unloadShopLandletInstances
        // already disposes calendar.group/sprites in that case, so
        // spawning into it here would burst confetti into a detached,
        // no-longer-in-scene Three.js group. Same guard the click-driven
        // sign-post/calendar-event handlers already use for #426.
        if (triggered && shopCalendars.includes(calendar)) spawnConfettiBurst(calendar.mesh.position, calendar.group);
        pendingCalendarEventTriggers.delete(event.eventId);
      }).catch(() => { pendingCalendarEventTriggers.delete(event.eventId); });
    }
  }
}
