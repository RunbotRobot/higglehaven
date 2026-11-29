// #3295 (leaf 4/6 of #3291, part of #3253; owner decision #3253, "One way to
// move through the world"): Sell mode's in-world view of a seller's products
// uses Shop mode's movement, camera and HUD with the seller's own equipped
// avatar, instead of its own orbit navigation. This module is the whole of
// what Sell adds on top of the shared movement core (src/shop/
// flightMovement.js): the Sell world (the page's products as obstacles, flat
// ground, the page's rectangular ground as the edge), mounting the avatar,
// the per-frame update, and revealing the HUD.
//
// What Sell deliberately does NOT do: no presence report, chat, voice or Shop
// world loading -- those are Shop's world services (updateShopWorldServices),
// which this never calls. Only the movement core runs.
import { sayAvatarDidNotLoad } from '../shop/avatarLoadNotice.js';
import { scene, registerModeFrameUpdate, registerFacingOverride } from '../world/scene.js';
import { landlet } from '../world/models.js';
import { controls } from '../build/scene.js';
import { currentAuthUser } from '../account/auth.js';
import { fetchMyEquippedAvatar, fetchMyEquippedAnimation } from '../api.js';
import {
  shopAvatarPosition, shopAvatarFacing, setShopActive, setShopEquippedAvatarSkeletonSignature, setShopDomeMesh,
  setShopControlsVisible, shopStatusEl,
} from '../main.js';
import {
  shopAvatar, setShopAvatar, createShopAvatar, createCustomShopAvatar,
  shopAvatarHeightM, shopAvatarCollisionHalfM, shopCameraAnchorHeightM,
  resetShopAvatarIdleState,
} from '../shop/avatar.js';
import { disposeObject3D } from '../shop/mode.js';
import {
  updateShopMovementCore, beginShopStanding, isShopStandingSpotBlocked, releaseShopMovementInput,
} from '../shop/flightMovement.js';
import { mountShopAvatar } from '../shop/mountShopAvatar.js';
import { beginAvatarSwapFog, beginAvatarFogHold } from '../shop/avatarSwapFog.js';
import { createArrivalFog } from '../shop/arrivalEffect.js';
import { setMovementWorld, createSellMovementWorld } from '../shop/movementWorld.js';
import { createWorldEnclosure } from '../shop/enclosure.js';
import { updateShopSky, currentShopSkyTimeS, shopDomeRiseM, growShopDomeIfNeeded } from '../shop/sky.js';
import { LANDLET_SIDE_M } from '../world/state.js';
import {
  sellerShowcaseMeshes, setSellerShowcasePageLoadedListener, sellerShowcaseMaxHalfDiagonalM, stepSellerShowcaseArrival,
} from './showcase.js';

// { minX, maxX, minY, maxY } of the current page's ground, or null before the
// first page exists. The showcase ground is the shared `landlet` mesh whose
// geometry loadSellerShowcasePage swaps per page, so its bounding box is the
// walkable area.
let groundBounds = null;
// The seller modal can be over the page (entry for a seller with nothing yet, "Manage",
// My products): while it is open the HUD is hidden and keyboard movement is off, so typing
// in the modal never walks the avatar. Kept in step with the modal's own class; read afresh
// when the world view mounts (#3756).
let modalOpen = true;
let mounted = false;
let activeAvatarSwap = null; // #4108: the fog over the seller's own avatar arriving, stepped each frame (same as Shop's)

// #3502 (owner decision "A place outside the world still looks like the
// world"): the showroom is a small, empty piece of the world, the standard
// grass running out to the same hazy wall under the same dome and drifting sky
// as Shop, and no real lándlets (it is not a real spot on the map). It is the
// world's one enclosure (src/shop/enclosure.js), centred on the page.
//
// The edge rule ("At the world's edge the avatar and the camera both stay
// inside, and the distance between them never changes") holds by distance, not
// by clamping the camera: Sell's follow camera is not bounded (boundsCamera is
// false in createSellMovementWorld, since it trails the avatar by a few metres
// and may sit past the page's edge), so the wall and dome are set out far
// enough that it can never reach them. At the highest the camera may go
// (SHOP_WALL_HEIGHT_M + shopDomeRiseM - the dome clearance margin, see
// clampShopCameraHeight) the dome's cross-section is its ellipse
// radius * sqrt(1 - ((z - base) / rise)^2), which for the dome as built (rise
// 60 m) is 0.40 * radius and for one raised to 150 m for a very tall product is
// still 0.25 * radius. The enclosure's radius is 8 * (the page's half-diagonal
// + the camera's follow distance with margin), never under 600 m, so the
// camera, which is at most half a diagonal plus that margin from the centre,
// is always inside the dome at its highest. The cap of 900 m keeps the far
// side of the wall inside the camera's far plane (1000 m) for any real page.
const SELL_ENCLOSURE_MIN_RADIUS_M = 600;
const SELL_ENCLOSURE_MAX_RADIUS_M = 900;
const SELL_ENCLOSURE_PAGE_FACTOR = 8;
const SELL_ENCLOSURE_CAMERA_MARGIN_M = 6;
let enclosure = null;

export function sellEnclosureRadiusM(halfDiagonalM) {
  return Math.min(
    SELL_ENCLOSURE_MAX_RADIUS_M,
    Math.max(SELL_ENCLOSURE_MIN_RADIUS_M, SELL_ENCLOSURE_PAGE_FACTOR * (halfDiagonalM + SELL_ENCLOSURE_CAMERA_MARGIN_M)),
  );
}

// The page's ground is the standard grass already, drawn by the enclosure's own
// disc at the same tile density (groundUvScaleM = the landlet width, the way
// normalizeGroundShapeUVs sets a landlet's ground), so the page's own plane is
// hidden rather than left coplanar with it. Its geometry still defines the
// walkable bounds.
function mountEnclosure(halfDiagonalM) {
  const radiusM = sellEnclosureRadiusM(halfDiagonalM);
  if (enclosure && enclosure.radiusM >= radiusM) return;
  enclosure?.dispose();
  enclosure = createWorldEnclosure({ radiusM, groundUvScaleM: LANDLET_SIDE_M });
  for (const object of enclosure.objects) scene.add(object);
  setShopDomeMesh(enclosure.dome);
  landlet.visible = false;
}

// A page just loaded: its tallest product may need the dome raised
// (growShopDomeIfNeeded, as Shop does for what it loads), and a page larger
// than the one the enclosure was sized for (a product added since entry) needs
// a larger enclosure.
function fitEnclosureToPage() {
  if (!mounted) return;
  refreshGroundBounds();
  const halfDiagonalM = Math.hypot(groundBounds.maxX - groundBounds.minX, groundBounds.maxY - groundBounds.minY) / 2;
  mountEnclosure(Math.max(halfDiagonalM, sellerShowcaseMaxHalfDiagonalM()));
  for (const mesh of sellerShowcaseMeshes) growShopDomeIfNeeded(mesh);
}

function refreshGroundBounds() {
  const geometry = landlet.geometry;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  groundBounds = { minX: box.min.x, maxX: box.max.x, minY: box.min.y, maxY: box.max.y };
}

// The first free spot walking in from the front edge of the ground, centre
// first: a page of one product has that product at the middle, so the centre
// of the front strip is the natural start but may be taken by a large
// avatar's footprint.
function pickSpawn() {
  const half = shopAvatarCollisionHalfM() + 0.05;
  const { minX, maxX, minY, maxY } = groundBounds;
  const stepM = 0.25;
  for (let y = minY + half; y <= maxY - half; y += stepM) {
    for (let offset = 0; offset <= (maxX - minX) / 2 - half; offset += stepM) {
      for (const x of offset === 0 ? [0] : [offset, -offset]) {
        if (!isShopStandingSpotBlocked(x, y)) return { x, y };
      }
    }
  }
  // Ground too small or full for the avatar's footprint: the centre still
  // beats no start at all (the core's own boundary clamp keeps it on the page).
  return { x: (minX + maxX) / 2, y: minY + half };
}

// The avatar standing at the start of the page, facing into it (yaw 0 faces
// +y, the way the Shop spawn faces the world centre), camera behind it.
function placeAvatarAtPageStart() {
  if (!mounted) return;
  refreshGroundBounds();
  const { x, y } = pickSpawn();
  beginShopStanding(x, y, 0);
}

function showHud(visible) {
  setShopControlsVisible(visible);
}

// Movement input (touch on the world, keyboard) and the HUD are live only
// while the page itself is what the seller is looking at. Driven by the modal's
// own visibility (below), not by each code path that opens it: the modal is
// opened from several places (entry, the Products button, tapping a product on
// the page), and a path that forgot to tell this module would leave the HUD and
// movement keys live underneath it.
function setSellWorldModalOpen(open) {
  modalOpen = open;
  if (!mounted) return;
  // Anything held when the modal opens (a key, a stick) must not stay "down":
  // its release may land on the modal instead of the world.
  if (open) releaseShopMovementInput();
  setShopActive(!open);
  showHud(!open);
}

const sellerModalEl = document.getElementById('seller-modal');
new MutationObserver(() => {
  setSellWorldModalOpen(sellerModalEl.classList.contains('visible'));
}).observe(sellerModalEl, { attributes: true, attributeFilter: ['class'] });

function prefersReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Enters the Sell world view. Called from enterSellMode once the seller
// identity is confirmed. Re-entrant (a second call re-mounts the avatar).
// `onFrame(now)` is Sell's own per-frame side work (the Submit feedback ring
// buffer's sample, #3302), run after the movement core each frame: registering
// the movement callback replaces whatever Sell had registered before it, so the
// caller hands its own back here instead of losing it.
export async function enterSellWorldView({ onFrame = null } = {}) {
  // Build's orbit camera is replaced by the movement core's follow camera.
  controls.enabled = false;
  document.body.classList.add('sell-world-view'); // lifts the Products button clear of the look joystick
  setMovementWorld(createSellMovementWorld({
    showcaseMeshes: () => sellerShowcaseMeshes,
    groundBounds: () => groundBounds,
  }));
  refreshGroundBounds();
  await mountShopAvatar({ scene, isLoggedIn: Boolean(currentAuthUser) }, {
    fetchMyEquippedAvatar, fetchMyEquippedAnimation,
    setEquippedAvatarSkeletonSignature: setShopEquippedAvatarSkeletonSignature,
    getShopAvatar: () => shopAvatar, setShopAvatar, disposeObject3D,
    createCustomShopAvatar, createShopAvatar,
    shopAvatarHeightM, shopAvatarCollisionHalfM, shopCameraAnchorHeightM,
    resetShopAvatarIdleState,
    onModelFailed: sayAvatarDidNotLoad, // #4067
    // #4108: the seller's own avatar arrives through fog here too, the way it does in Shop (#4067, #3905):
    // never the default body for a moment first. The same three hooks as src/shop/mode.js passes.
    beginAvatarSwap: (commit) => {
      activeAvatarSwap?.cancel();
      const swap = beginAvatarSwapFog({
        createFog: createArrivalFog, parent: scene, getPosition: () => shopAvatarPosition,
        commit, nowMs: performance.now(), reducedMotion: prefersReducedMotion(),
      });
      activeAvatarSwap = swap.released ? null : swap;
      return swap;
    },
    cancelAvatarSwap: () => { activeAvatarSwap?.cancel(); activeAvatarSwap = null; },
    beginAvatarFogHold: () => {
      activeAvatarSwap?.cancel();
      const hold = beginAvatarFogHold({
        createFog: createArrivalFog, parent: scene, getPosition: () => shopAvatarPosition,
        nowMs: performance.now(), reducedMotion: prefersReducedMotion(),
      });
      activeAvatarSwap = hold.released ? null : hold;
      return hold;
    },
    readWornHint: () => {
      try { return localStorage.getItem(`hh-worn-avatar:${currentAuthUser?.userId ?? ''}`); } catch { return null; }
    },
    writeWornHint: (kind) => {
      try { if (currentAuthUser?.userId) localStorage.setItem(`hh-worn-avatar:${currentAuthUser.userId}`, kind); } catch { /* remembered only when allowed */ }
    },
  });
  mounted = true;
  fitEnclosureToPage();
  setSellerShowcasePageLoadedListener(() => {
    fitEnclosureToPage();
    placeAvatarAtPageStart();
  });
  placeAvatarAtPageStart();
  // The movement core only: Shop's world services (presence, chat, voice,
  // landlet loading) are never started in Sell.
  registerModeFrameUpdate((now) => {
    updateShopMovementCore(now);
    updateShopSky(now);
    if (activeAvatarSwap?.step(now)) activeAvatarSwap = null; // #4108: the fog over the avatar's arrival
    stepSellerShowcaseArrival(); // #4841: the fog and dissolve of the page just turned to
    onFrame?.(now);
  });
  registerFacingOverride(() => shopAvatarFacing);
  shopStatusEl.classList.remove('visible');
  // Read the sheet's real state, not what it was last seen doing (#3756): a seller who comes
  // back lands on the showroom with no sheet over it (#3712), so its class never changes
  // and the observer above never fires; the starting guess (open) then left movement and
  // the HUD off for the whole visit.
  setSellWorldModalOpen(sellerModalEl.classList.contains('visible'));
  // e2e-only (same convention as window.__testShopAvatarPosition): lets a test
  // tell the world view is live without reading pixels.
  window.__sellWorldViewActive = () => mounted;
  // e2e-only: the page's walkable bounds, so a test can assert the avatar
  // stays on the page without recomputing the ground.
  window.__sellWorldGroundBounds = () => (groundBounds ? { ...groundBounds } : null);
  // e2e-only: what surrounds the page (#3502).
  window.__sellWorldEnclosure = () => (enclosure ? {
    radiusM: enclosure.radiusM,
    wallInScene: enclosure.wall.parent === scene,
    domeInScene: enclosure.dome.parent === scene,
    groundInScene: enclosure.ground.parent === scene,
    domeRiseM: shopDomeRiseM,
    skyTimeS: currentShopSkyTimeS(),
    pageGroundHidden: landlet.visible === false,
  } : null);
}
