// #5020: an owner's recording showed a seller held against a product in Sell's showroom, the stick turning the
// avatar every way but the avatar not moving in any direction (it stood inside the product's blocking shape, where every
// step "would collide"). Shop and Sell share one walk step ("One way to move through the world"), so this puts the avatar
// inside a placed product in Shop and walks out of it in each of eight directions: a step toward the product's middle
// is still refused, every other one moves the avatar, and walking a few steps ends clear of it.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Walk Out Of Product Builder';
const LANDLET_ID = 'walk-out-of-product-landlet';
const TEMPLATE_ID = `walk-out-of-product-crate-${Date.now()}`;
const session = await launchPage({ promptAnswer: LABEL });
const { errors, page } = session;

async function fetchJson(p, path, options) {
  return p.evaluate(async ([pathArg, opts]) => {
    const res = await fetch(pathArg, opts);
    return { status: res.status, body: await res.json() };
  }, [path, options]);
}

await chooseIdentity(page, { mode: 'sell', label: LABEL, isNew: true });
const seller = (await fetchJson(page, '/api/sellers/me')).body.seller;
const templateCreated = await fetchJson(page, '/api/catalog', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ templateId: TEMPLATE_ID, name: 'Walk Out Crate', color: '#665544', dimensions: { width: 2, depth: 2, height: 2 }, sellerId: seller.sellerId, priceCents: 500 }),
});
const builder = (await fetchJson(page, '/api/builders/me')).body.builder;
const landletCreated = await fetchJson(page, '/api/landlets', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ landletId: LANDLET_ID, name: 'Walk Out Landlet', areaM2: 1000, status: 'claimed', ownerBuilderId: builder.builderId }),
});
const CRATE_X = 10;
const CRATE_Y = 10;
const placed = await fetchJson(page, '/api/instances/batch', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ instances: [{ templateId: TEMPLATE_ID, landletId: LANDLET_ID, x: CRATE_X, y: CRATE_Y, z: 1.0, rotationZ: 0 }] }),
});

await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: false });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });
await page.waitForSelector('#shop-status:not(.visible)', { state: 'attached', timeout: 10000 });

const STEP = 0.1;
const results = [];
for (let k = 0; k < 8; k += 1) {
  const angle = (k * Math.PI) / 4;
  const dx = Math.cos(angle) * STEP;
  const dy = Math.sin(angle) * STEP;
  // Inside the crate's edge, off its middle (so "away from the middle" is a real direction).
  const startX = CRATE_X + 0.9;
  const startY = CRATE_Y + 0.2;
  const outcome = await page.evaluate(async ([sx, sy, stepX, stepY, cx, cy]) => {
    window.__testTeleportShopAvatar(sx, sy, 0);
    window.__testForceShopProximityCheck();
    // wait for the crate to be a loaded obstacle: a step that goes deeper in must then be refused
    for (let i = 0; i < 200; i += 1) {
      const before = window.__testShopAvatarPosition();
      window.__testMoveShopAvatarWithCollision(-0.1, 0);
      const after = window.__testShopAvatarPosition();
      window.__testTeleportShopAvatar(sx, sy, 0);
      if (Math.hypot(after.x - before.x, after.y - before.y) < 1e-9) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const start = window.__testShopAvatarPosition();
    window.__testMoveShopAvatarWithCollision(stepX, stepY);
    const moved = window.__testShopAvatarPosition();
    return { moved: Math.hypot(moved.x - start.x, moved.y - start.y) > 1e-6, away: (start.x - cx) * stepX + (start.y - cy) * stepY > 0 };
  }, [startX, startY, dx, dy, CRATE_X, CRATE_Y]);
  results.push({ k, ...outcome });
}
console.log(results);
// Every direction that leaves the middle moves; every one that goes toward it is refused.
const consistent = results.every((r) => r.moved === r.away);
// Walking out: a few steps away from the middle end clear of it.
const clear = await page.evaluate(([sx, sy]) => {
  window.__testTeleportShopAvatar(sx, sy, 0);
  for (let i = 0; i < 30; i += 1) window.__testMoveShopAvatarWithCollision(0.1, 0);
  return window.__testShopAvatarPosition();
}, [CRATE_X + 0.9, CRATE_Y + 0.2]);
console.log('after walking out east:', clear);

const pass = templateCreated.status === 201 && landletCreated.status === 201 && placed.status === 201
  && consistent && results.some((r) => r.moved) && results.some((r) => !r.moved) && clear.x > CRATE_X + 1.5 && errors.length === 0;
await finish(session.browser, { pass, label: '#5020: a person standing inside a product can walk out, and not deeper in', errors });
