#!/usr/bin/env node
// #3930 (part of #3539), item 1: a seeded local world for looking at the app as a person.
//
// A running `wrangler dev` instance with two ordinary accounts and enough standing in the
// world that the looks which "could not be taken from a coding session" can be taken:
//
//   looker    a builder with a claimed lándlet (a dozen catalog items placed, one bundle),
//             and a seller with three products, one of them sold out
//   neighbor  a second account: a pending friend request to looker, and a seller whose
//             product looker has bought once (an order not yet rated)
//   looker    also has a notice (a seller changed the size of a placed product) and has
//             left a question for an assistant
//
// Sign in as either with scripts/live-site.mjs's local login, which uses exactly these
// names and the password it already uses for any local account:
//
//   node scripts/live-site.mjs --url http://127.0.0.1:8787 --login local --name looker idle shot
//
// Local only: it refuses any address that is not this machine, and `--remote`. Idempotent:
// run it again and it finds what is already there (accounts are signed in to, not recreated,
// and a step whose result is already in place is skipped), so re-running adds nothing.
//
// Usage (see AGENTS.md, "Looking at the live site as a person"):
//   npm run build && npx wrangler d1 migrations apply higglehaven-db --local
//   npx wrangler dev --local --ip 127.0.0.1 --port 8787     # needs .dev.vars with
//        ADMIN_BOOTSTRAP_SECRET=local-dev-admin-secret (the same fixture the e2e suite uses)
//   node scripts/seed-local-world.mjs [--url http://127.0.0.1:8787]
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEED_PASSWORD, parseSeedArgs, runLocalSql } from './seed-local-world-lib.mjs';
import { shippingZonesOf } from '../shared/shipping-zones.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_SECRET = process.env.SEED_ADMIN_BOOTSTRAP_SECRET || 'local-dev-admin-secret';
// #4599: a shipped product is bought with an address.
const SEED_SHIPPING_ADDRESS = { name: 'Looker', line1: '1 Seed Street', line2: '', city: 'Portland', region: 'OR', postalCode: '97201', country: 'US' };

export async function seedLocalWorld(baseUrl, log = console.log) {
  async function call(method, route, cookie, body) {
    const isForm = body instanceof FormData;
    const init = {
      method,
      headers: { ...(body && !isForm ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : (isForm ? body : JSON.stringify(body)),
    };
    // The seed's direct database writes (wrangler d1 execute, a few seconds each) can leave a kept-alive connection idle
    // long enough for the dev server to close it; the next request then fails with a socket error before anything is
    // sent. One retry on a fresh connection is safe and keeps the seed from dying half way (#4570 walk).
    let response;
    try {
      response = await fetch(`${baseUrl}/api${route}`, init);
    } catch (error) {
      if (error?.cause?.code !== 'UND_ERR_SOCKET') throw error;
      response = await fetch(`${baseUrl}/api${route}`, init);
    }
    const data = await response.json().catch(() => ({}));
    return { status: response.status, ok: response.ok, data, response };
  }
  async function must(method, route, cookie, body) {
    const result = await call(method, route, cookie, body);
    if (!result.ok) throw new Error(`seed-local-world: ${method} ${route} -> ${result.status}: ${result.data.error || JSON.stringify(result.data)}`);
    return result;
  }
  const sessionOf = (response) => response.headers.get('set-cookie')?.match(/hh_session=([^;]+)/)?.[0] ?? null;

  // Sign in (or up) the way live-site.mjs's local login does, so the same names work for both.
  async function account(name) {
    const email = `${name}@e2e.test`;
    let result = await call('POST', '/auth/signup', null, { email, password: SEED_PASSWORD, username: name, ageAttested: true });
    if (!result.ok) result = await must('POST', '/auth/login', null, { email, password: SEED_PASSWORD });
    const cookie = sessionOf(result.response);
    if (!cookie) throw new Error(`seed-local-world: no session for ${name}`);
    // No card key is set locally, so this takes the simulated path and marks the account verified.
    await call('POST', '/auth/confirm-card', cookie);
    const { builder } = (await must('GET', '/builders/me', cookie)).data;
    return { name, cookie, builderId: builder.builderId };
  }

  // #4043: a few rows cannot be reached through the API (the adult-only gate is a trust tier that only a
  // provider sets), so they are written straight into this machine's own D1 with wrangler's --local. The
  // seed only ever runs against this machine (seed-local-world-lib.mjs refuses any other address), so this
  // cannot reach a live database.
  function localSql(statement) {
    return runLocalSql(statement, {
      exec: (sql) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'higglehaven-db', '--local', '--json', '--command', sql], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
      wait: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    });
  }

  const looker = await account('looker');
  const neighbor = await account('neighbor');
  log(`Accounts ready: ${looker.name}, ${neighbor.name}.`);

  // ---- ID-verified, the way a provider's approval would leave them ----
  // Direct messages, voice between friends and the assistants are gated on it (docs/API.md); no provider
  // is called, the tier is set directly.
  const unverified = localSql("SELECT username FROM users WHERE username IN ('looker', 'neighbor') AND trust_tier != 'id_verified'");
  if (unverified.length > 0) {
    localSql("UPDATE users SET trust_tier = 'id_verified' WHERE username IN ('looker', 'neighbor')");
    log('looker and neighbor are ID-verified.');
  }

  // ---- A claimed lándlet for each ----
  // Admin only to make room when none is free (the same escape hatch the e2e helpers use).
  let adminCookiePromise = null;
  function adminCookie() {
    adminCookiePromise ??= (async () => {
      const tag = Date.now().toString(36);
      const signup = await must('POST', '/auth/signup', null, { email: `seed-admin-${tag}@e2e.test`, password: SEED_PASSWORD, username: `seedadmin${tag}`, ageAttested: true });
      const cookie = sessionOf(signup.response);
      await call('POST', '/auth/confirm-card', cookie); // #5150: the world is closed until the card step is cleared
      const boot = await call('POST', '/auth/admin-bootstrap', cookie, { secret: ADMIN_SECRET });
      if (!boot.ok) throw new Error(`seed-local-world: admin bootstrap refused (${boot.status}); does .dev.vars set ADMIN_BOOTSTRAP_SECRET=${ADMIN_SECRET}?`);
      return cookie;
    })();
    return adminCookiePromise;
  }
  async function ensureLandlet(person) {
    const owned = (await must('GET', `/landlets?status=claimed&ownerBuilderId=${person.builderId}&limit=1`, person.cookie)).data.landlets;
    if (owned.length > 0) return owned[0].landletId;
    let free = (await must('GET', '/landlets?status=greenbelt&limit=1', person.cookie)).data.landlets;
    if (free.length === 0) {
      const id = `seed-lot-${Date.now().toString(36)}`;
      await must('POST', '/landlets', await adminCookie(), { landletId: id, name: id, areaM2: 1000, status: 'greenbelt' });
      free = (await must('GET', '/landlets?status=greenbelt&limit=1', person.cookie)).data.landlets;
    }
    const claimed = (await must('POST', `/landlets/${free[0].landletId}/claim`, person.cookie)).data.landlet.landletId;
    log(`${person.name} claimed ${claimed}.`);
    return claimed;
  }
  looker.landletId = await ensureLandlet(looker);
  neighbor.landletId = await ensureLandlet(neighbor);
  const landletId = looker.landletId;
  // #4679: one lándlet is always left unclaimed, so a walk as a brand-new account (the claim map, what a claim costs,
  // a first build) has something to claim. Safe to run again: it adds one only while none is free.
  const spare = (await must('GET', '/landlets?status=greenbelt&limit=1', looker.cookie)).data.landlets;
  if (spare.length === 0) {
    const id = `seed-free-${Date.now().toString(36)}`;
    await must('POST', '/landlets', await adminCookie(), { landletId: id, name: id, areaM2: 1000, status: 'greenbelt', center: { x: 30, y: 10 }, polygon: [{ x: -15, y: -15 }, { x: 15, y: -15 }, { x: 15, y: 15 }, { x: -15, y: 15 }] });
    log(`Left ${id} free to claim.`);
  }

  // ---- Products: the real models in public/models, so Build and Shop have something to draw ----
  const modelUrls = new Map();
  async function modelUrl(file) {
    if (modelUrls.has(file)) return modelUrls.get(file);
    const form = new FormData();
    // #4749: `fixtures/<name>` is a model from e2e/fixtures (the rigged avatar, which has a skin and idle/walk/fly clips);
    // anything else is a real model in public/models.
    const fromFixtures = file.startsWith('fixtures/');
    const modelPath = fromFixtures ? path.join(repoRoot, 'e2e', file) : path.join(repoRoot, 'public', 'models', file);
    form.set('file', new Blob([await readFile(modelPath)], { type: 'model/gltf-binary' }), path.basename(file));
    const url = (await must('POST', '/models', looker.cookie, form)).data.modelUrl; // #5281: signed in, like every other call here: since the sign-in gate (#5150) a cookieless upload is refused 401, which stopped the seed before any product
    modelUrls.set(file, url);
    return url;
  }
  // #4749: what the upload wizard works out in the browser and sends with a rigged model: the skeleton signature (the
  // same digest as src/skeletonSignature.js: sorted root bone names and parent>child edges, SHA-256) and, for an
  // avatar, which clip plays as idle, walk and fly. The server never opens the model, so without these an avatar has no
  // rig and an animation cannot be matched to it.
  async function riggedMeta(file) {
    const bytes = await readFile(path.join(repoRoot, 'e2e', file));
    const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
    const joints = new Set(json.skins?.[0]?.joints ?? []);
    const parentOf = new Map();
    json.nodes.forEach((node, index) => (node.children ?? []).forEach((child) => parentOf.set(child, index)));
    const roots = []; const edges = [];
    for (const index of joints) {
      const parent = parentOf.get(index);
      if (parent !== undefined && joints.has(parent)) edges.push(`${json.nodes[parent].name}>${json.nodes[index].name}`);
      else roots.push(json.nodes[index].name);
    }
    const canonical = JSON.stringify({ roots: roots.sort(), edges: edges.sort() });
    const { createHash } = await import('node:crypto');
    const clipNames = (json.animations ?? []).map((a) => a.name);
    const clipRoles = {};
    for (const role of ['idle', 'walk', 'fly']) if (clipNames.includes(role)) clipRoles[role] = role;
    return { skeletonSignature: createHash('sha256').update(canonical).digest('hex'), clipRoles };
  }
  // #5282: a physical product states what shipping costs to every zone it ships to (an explicit 0 included), so the seeded ones say 0.
  // The e2e runner turns shipping costs off, which is why only a plain `wrangler dev` showed the seed refused here (#5281).
  function withShippingStated(spec) {
    const metadata = spec.metadata ?? {};
    const physical = !['avatar', 'animation'].includes(spec.category) && !metadata.digitalGoodDisclaimer;
    if (!physical || metadata.shippingZoneCosts) return metadata;
    return { ...metadata, shippingZoneCosts: Object.fromEntries(shippingZonesOf(metadata).map((zone) => [zone, 0])) };
  }
  async function ensureProducts(person, specs) {
    const sellerId = (await must('GET', '/sellers/me', person.cookie)).data.seller.sellerId;
    const have = (await must('GET', `/catalog?sellerId=${sellerId}&limit=100`, person.cookie)).data.templates ?? [];
    const out = {};
    for (const spec of specs) {
      let template = have.find((t) => t.name === spec.name);
      if (!template) {
        template = (await must('POST', '/catalog', person.cookie, {
          name: spec.name, category: spec.category, subcategory: spec.subcategory, color: spec.color,
          dimensions: spec.dimensions, priceCents: spec.priceCents, sellerId, modelUrl: await modelUrl(spec.model),
          metadata: withShippingStated(spec), ...(spec.stockQuantity !== undefined ? { stockQuantity: spec.stockQuantity } : {}),
          ...(spec.model.startsWith('fixtures/') ? await (async () => {
            const meta = await riggedMeta(spec.model);
            return { skeletonSignature: meta.skeletonSignature, ...(spec.category === 'avatar' ? { clipRoles: meta.clipRoles } : {}) };
          })() : {}),
        })).data.template;
        log(`${person.name} listed "${spec.name}"${spec.stockQuantity === 0 ? ' (sold out)' : ''}.`);
      }
      out[spec.name] = template;
    }
    return out;
  }
  const mine = await ensureProducts(looker, [
    { name: 'Oak Bookshelf', model: 'bookshelf.glb', category: 'furniture', subcategory: 'storage', color: '#654321', dimensions: { width: 0.9, depth: 0.3, height: 1.8 }, priceCents: 15900 },
    // #3545: the bench can be cut to length along its width (down to half a metre), so Build's crop handle and the card's
    // length field can be walked on a placed one; every other seeded product is a plain, uncuttable item.
    { name: 'Garden Bench', model: 'bench.glb', category: 'furniture', subcategory: 'seating', color: '#8b5a2b', dimensions: { width: 1.5, depth: 0.5, height: 0.8 }, priceCents: 8900, metadata: { extensible: { x: { minM: 0.5 } } } },
    { name: 'Warm Glow Floor Lamp', model: 'lamp.glb', category: 'lighting', color: '#f4d03f', dimensions: { width: 0.4, depth: 0.4, height: 1.6 }, priceCents: 6500, stockQuantity: 0 },
  ]);
  const theirs = await ensureProducts(neighbor, [
    { name: 'Terracotta Planter', model: 'planter.glb', category: 'garden', color: '#c0653a', dimensions: { width: 0.5, depth: 0.5, height: 0.5 }, priceCents: 2400 },
    { name: 'Rustic Storage Crate', model: 'crate.glb', category: 'furniture', subcategory: 'storage', color: '#a0522d', dimensions: { width: 0.8, depth: 0.6, height: 0.6 }, priceCents: 3500 },
    // #4043: an avatar for looker to own besides the default (what a look needs is an owned avatar to wear and take
    // off, and the picker's second row). #4749: the model is the rigged test avatar (skin, idle/walk/fly clips), so
    // wearing it can be walked with the avatar actually moving; it was a crate, which cannot animate.
    { name: 'Moss Walker', model: 'fixtures/test-rigged-avatar.glb', category: 'avatar', color: '#6ca42e', dimensions: { width: 0.8, depth: 0.6, height: 0.6 }, priceCents: 500 },
    // #4749: an animation for looker to own (what a look needs is an owned animation to choose and clear in Settings >
    // Shop > My animations). Its model is the same rigged file, whose idle/walk/fly clips are what an animation product
    // carries, so applying it to Moss Walker has clips to play.
    { name: 'Gentle Sway', model: 'fixtures/test-rigged-avatar.glb', category: 'animation', color: '#9ec27a', dimensions: { width: 0.8, depth: 0.6, height: 0.6 }, priceCents: 300 },
  ]);

  // ---- A dozen items placed on looker's lándlet, one bundle, published ----
  const placed = (await must('GET', `/instances?landletId=${landletId}`, looker.cookie)).data.instances ?? [];
  if (placed.length < 12) {
    const cycle = [mine['Oak Bookshelf'], theirs['Terracotta Planter'], mine['Garden Bench'], theirs['Rustic Storage Crate']];
    for (let i = placed.length; i < 12; i += 1) {
      const template = cycle[i % cycle.length];
      await must('POST', '/instances', looker.cookie, { landletId, templateId: template.templateId, x: -5 + (i % 6) * 2, y: 1, z: -3 + Math.floor(i / 6) * 4 });
    }
    log(`Placed ${12 - placed.length} items on ${landletId}.`);
  }
  const bundles = (await must('GET', '/bundles', looker.cookie)).data.bundles ?? [];
  if (!bundles.some((b) => b.name === 'Reading Corner')) {
    await must('POST', '/bundles', looker.cookie, {
      name: 'Reading Corner', shared: true,
      items: [
        { templateId: mine['Oak Bookshelf'].templateId, dx: -0.5, dy: 0, dz: 0, rotationX: 0, rotationY: 0, rotationZ: 0, crop: {}, scale: 1 },
        { templateId: mine['Garden Bench'].templateId, dx: 0.8, dy: 0, dz: 0, rotationX: 0, rotationY: 0, rotationZ: 0, crop: {}, scale: 1 },
      ],
    });
    log('looker saved the bundle "Reading Corner".');
  }
  const versions = (await must('GET', `/landlets/${landletId}/versions`, looker.cookie)).data.versions ?? [];
  if (versions.length === 0) {
    const { version } = (await must('POST', `/landlets/${landletId}/versions`, looker.cookie, {})).data;
    await must('POST', `/landlets/${landletId}/versions/${version.versionId}/activate`, looker.cookie);
    log(`Published ${landletId}.`);
  }

  // ---- An order looker has not rated, from neighbor's product ----
  // The no-card purchase path is admin-only (worker/lib/purchase-creation.js, #653), so looker is
  // made an admin on this local server; it adds an admin link in Settings and nothing else a look needs.
  const orders = (await must('GET', '/purchases/mine', looker.cookie)).data.purchases ?? [];
  if (orders.length === 0) {
    const theirPlaced = (await must('GET', `/instances?landletId=${neighbor.landletId}`, neighbor.cookie)).data.instances ?? [];
    let instance = theirPlaced.find((i) => i.templateId === theirs['Terracotta Planter'].templateId);
    if (!instance) {
      instance = (await must('POST', '/instances', neighbor.cookie, { landletId: neighbor.landletId, templateId: theirs['Terracotta Planter'].templateId, x: 0, y: 1, z: 0 })).data.instance;
      const { version } = (await must('POST', `/landlets/${neighbor.landletId}/versions`, neighbor.cookie, {})).data;
      await must('POST', `/landlets/${neighbor.landletId}/versions/${version.versionId}/activate`, neighbor.cookie);
    }
    await must('POST', '/auth/grant-admin', await adminCookie(), { email: 'looker@e2e.test' });
    await must('POST', `/instances/${instance.instanceId}/purchase`, looker.cookie, { quantity: 1, shippingAddress: SEED_SHIPPING_ADDRESS });
    log('looker bought a Terracotta Planter (an order not yet rated).');
  }

  // ---- An avatar looker owns besides the default (bought through the same no-card path) ----
  const avatarRows = (await must('GET', '/builders/me/avatars', looker.cookie)).data.avatars ?? [];
  if (!avatarRows.some((a) => a.name === 'Moss Walker' || a.templateId === theirs['Moss Walker'].templateId)) {
    const theirPlaced = (await must('GET', `/instances?landletId=${neighbor.landletId}`, neighbor.cookie)).data.instances ?? [];
    let instance = theirPlaced.find((i) => i.templateId === theirs['Moss Walker'].templateId);
    if (!instance) {
      instance = (await must('POST', '/instances', neighbor.cookie, { landletId: neighbor.landletId, templateId: theirs['Moss Walker'].templateId, x: 2, y: 1, z: 0 })).data.instance;
    }
    await must('POST', `/instances/${instance.instanceId}/purchase`, looker.cookie, { quantity: 1, shippingAddress: SEED_SHIPPING_ADDRESS });
    log('looker bought the avatar "Moss Walker".');
  }

  // ---- A paid basket order (#4672) ----
  // A basket is one card payment for several purchases, which the local server cannot take (no Stripe), so the
  // two orders above (a shipped Planter and the Moss Walker avatar, both from neighbor) are recorded as lines 1 and 2
  // of one paid basket order, the way finalize leaves them. Written straight into this machine's own D1; safe to
  // run again (only purchases not already in a basket are touched).
  const lookerUser = "(SELECT user_id FROM users WHERE username = 'looker')";
  const loose = localSql(`SELECT purchase_id, total_cents FROM purchases WHERE buyer_user_id = ${lookerUser} AND basket_order_id IS NULL ORDER BY rowid LIMIT 2`);
  if (loose.length === 2 && localSql("SELECT 1 AS x FROM basket_orders WHERE basket_order_id = 'bko_seed'").length === 0) {
    const total = loose[0].total_cents + loose[1].total_cents;
    localSql(`INSERT INTO basket_orders (basket_order_id, user_id, buyer_builder_id, payment_intent_id, status, total_cents, paid_at) VALUES ('bko_seed', ${lookerUser}, (SELECT builder_id FROM builders WHERE user_id = ${lookerUser}), 'pi_seed_basket', 'paid', ${total}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);
    loose.forEach((row, i) => {
      localSql(`UPDATE purchases SET payment_intent_id = 'pi_seed_basket', basket_order_id = 'bko_seed', basket_line_no = ${i + 1}, stripe_transfer_id = 'tr_seed_basket' WHERE purchase_id = '${row.purchase_id}'`);
    });
    log('looker\'s two orders are recorded as one paid basket order.');
  }

  // ---- An animation looker owns (bought through the same no-card path, after the basket order above so it is not in it) ----
  const animationRows = (await must('GET', '/builders/me/animations', looker.cookie)).data.animations ?? [];
  if (!animationRows.some((a) => a.templateId === theirs['Gentle Sway'].templateId)) {
    const theirPlaced = (await must('GET', `/instances?landletId=${neighbor.landletId}`, neighbor.cookie)).data.instances ?? [];
    let instance = theirPlaced.find((i) => i.templateId === theirs['Gentle Sway'].templateId);
    if (!instance) {
      instance = (await must('POST', '/instances', neighbor.cookie, { landletId: neighbor.landletId, templateId: theirs['Gentle Sway'].templateId, x: 4, y: 1, z: 0 })).data.instance;
    }
    await must('POST', `/instances/${instance.instanceId}/purchase`, looker.cookie, { quantity: 1 });
    log('looker bought the animation "Gentle Sway".');
  }

  // ---- A notice: a seller changes the size of a product looker has placed ----
  if (theirs['Terracotta Planter'].dimensions.width === 0.5) {
    await must('PATCH', `/catalog/${theirs['Terracotta Planter'].templateId}`, neighbor.cookie, { dimensions: { width: 0.6, depth: 0.6, height: 0.6 } });
    log('neighbor resized the Terracotta Planter, so looker has a notice.');
  }

  // ---- One notice of every kind a tap can open, plus one with nothing to open (#4756, #4680) ----
  // Written straight into the table (fixed ids, so a second run adds nothing) because most of these come from
  // money, moderation or another person's act that a seed should not stage for real. The kinds are the ones
  // NOTICE_DESTINATIONS in src/account/menu.js opens; the last has none and a tap only marks it read.
  const sampleNotices = [
    ['friends', 'neighbor sent you a friend request.'],
    ['messages', 'neighbor sent you a message.'],
    ['purchases', '"Terracotta Planter" has shipped!'],
    ['orders', '"Warm Glow Floor Lamp" sold (1x, $59.00 total) — you earned $5.90 in higgles.'],
    ['payouts', 'Stripe needs more information before it can pay you out. Open Payouts to finish.'],
    ['assistant', 'About what you passed on: the team has fixed it.'],
    [null, 'Your account suspension has been lifted. You can use higglehaven again.'],
  ];
  for (const [kind, message] of sampleNotices) {
    localSql(`INSERT OR IGNORE INTO notifications (notification_id, builder_id, message, kind) VALUES ('notification-seed-${kind ?? 'plain'}', '${looker.builderId}', '${message.replace(/'/g, "''")}', ${kind ? `'${kind}'` : 'NULL'})`);
  }
  log('looker has one notice of every kind.');

  // ---- A pending friend request, neighbor to looker ----
  const friendships = (await must('GET', '/friendships', looker.cookie)).data.friendships ?? [];
  if (friendships.length === 0) {
    await must('POST', '/friendships', neighbor.cookie, { recipientBuilderId: looker.builderId });
    log('neighbor sent looker a friend request.');
  }

  // ---- A thread with an assistant: one question and its answer (#4043) ----
  // looker is ID-verified above, so the question goes in through the real route; none is on shift locally,
  // so the answer is written straight into the table the way an assistant's reply leaves it. No assistant
  // session is involved and nothing here touches the live assistants.
  const [{ n: questionCount } = { n: 0 }] = localSql("SELECT COUNT(*) AS n FROM assistant_questions WHERE shopper_user_id = (SELECT user_id FROM users WHERE username = 'looker')");
  if (questionCount === 0) {
    const left = await call('POST', '/assistant-chat/question', looker.cookie, { text: 'How do I move a placed item?' });
    if (left.ok) {
      localSql("UPDATE assistant_questions SET status = 'answered', answer_text = 'In Build, tap the item, then drag the yellow handle to move it. Undo is the arrow in the small row at the top right if you change your mind.', answered_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE shopper_user_id = (SELECT user_id FROM users WHERE username = 'looker') AND status = 'waiting'");
      log('looker left a question for an assistant, and it was answered.');
    } else {
      log(`No assistant thread seeded (${left.status}: ${left.data.error}).`);
    }
  }

  // ---- One paid basket order, two sellers (#4672) ----
  // A basket is paid through Stripe, which a local server has no key for, so the order a finished payment leaves is
  // written straight into the local D1 the way the finalize step writes it: one basket order, one shared payment id, a
  // line per product (looker's Oak Bookshelf and neighbor's Terracotta Planter), each with its seller's Transfer. The
  // buyer is a third account, `shopper`, so looker and neighbor each see only their own line in Orders and shopper sees
  // one order in My purchases. Nothing here is a real charge and no provider is called.
  const shopper = await account('shopper');
  const [{ n: basketCount } = { n: 0 }] = localSql("SELECT COUNT(*) AS n FROM basket_orders WHERE payment_intent_id = 'pi_seed_basket_shopper'");
  if (basketCount === 0) {
    const oak = (await must('GET', `/instances?landletId=${landletId}`, looker.cookie)).data.instances.find((i) => i.templateId === mine['Oak Bookshelf'].templateId);
    const planter = (await must('GET', `/instances?landletId=${neighbor.landletId}`, neighbor.cookie)).data.instances.find((i) => i.templateId === theirs['Terracotta Planter'].templateId);
    const sellerOf = (name) => localSql(`SELECT seller_id FROM sellers WHERE user_id = (SELECT user_id FROM users WHERE username = '${name}')`)[0]?.seller_id;
    const lines = [
      { no: 1, instance: oak.instanceId, template: mine['Oak Bookshelf'].templateId, name: 'Oak Bookshelf', seller: sellerOf('looker'), host: looker.builderId, cents: 15900 },
      { no: 2, instance: planter.instanceId, template: theirs['Terracotta Planter'].templateId, name: 'Terracotta Planter', seller: sellerOf('neighbor'), host: neighbor.builderId, cents: 2400 },
    ];
    // The same split a sale makes: 2% commission, half of it the host's share, half the platform's.
    const split = (cents) => ({ commission: Math.round(cents * 0.02), share: Math.round(cents * 0.01), platform: Math.round(cents * 0.02) - Math.round(cents * 0.01) });
    const address = JSON.stringify(SEED_SHIPPING_ADDRESS).replaceAll("'", "''");
    const total = lines.reduce((sum, l) => sum + l.cents, 0);
    const statements = [
      `INSERT INTO basket_orders (basket_order_id, user_id, buyer_builder_id, payment_intent_id, status, total_cents, paid_at) VALUES ('bko_seedbasket0001', (SELECT user_id FROM users WHERE username = 'shopper'), '${shopper.builderId}', 'pi_seed_basket_shopper', 'paid', ${total}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    ];
    for (const l of lines) {
      const { commission, share, platform } = split(l.cents);
      statements.push(
        `INSERT INTO basket_order_lines (basket_order_id, line_no, instance_id, template_id, seller_id, landlet_owner_builder_id, product_name, buyer_label, quantity, unit_price_cents, total_cents, commission_cents, builder_share_cents, platform_share_cents) VALUES ('bko_seedbasket0001', ${l.no}, '${l.instance}', '${l.template}', '${l.seller}', '${l.host}', '${l.name}', 'shopper', 1, ${l.cents}, ${l.cents}, ${commission}, ${share}, ${platform})`,
        `INSERT INTO purchases (purchase_id, instance_id, template_id, builder_id, seller_id, buyer_label, buyer_builder_id, unit_price_cents, quantity, total_cents, commission_cents, builder_share_cents, platform_share_cents, payment_intent_id, is_digital_good, seller_user_id, buyer_user_id, product_name, product_kind, seller_name, shipping_address_json, basket_order_id, basket_line_no, stripe_transfer_id) VALUES ('purchase-seed-basket-${l.no}', '${l.instance}', '${l.template}', '${l.host}', '${l.seller}', 'shopper', '${shopper.builderId}', ${l.cents}, 1, ${l.cents}, ${commission}, ${share}, ${platform}, 'pi_seed_basket_shopper', 0, (SELECT user_id FROM sellers WHERE seller_id = '${l.seller}'), (SELECT user_id FROM users WHERE username = 'shopper'), '${l.name}', (SELECT category FROM catalog_templates WHERE template_id = '${l.template}'), (SELECT label FROM sellers WHERE seller_id = '${l.seller}'), '${address}', 'bko_seedbasket0001', ${l.no}, 'tr_seed_basket_${l.no}')`,
      );
    }
    for (const statement of statements) localSql(statement);
    log('shopper paid one basket of two lines (Oak Bookshelf from looker, Terracotta Planter from neighbor).');
  }

  // #4679: `shopper` owns no lándlet, so it has land-cap room to win one, and holds $50 of higgles to bid with: an auction can
  // be walked end to end (looker starts one, shopper bids, neighbor, who is at the cap, is refused). Set, not added, so a
  // second run leaves it as it was.
  localSql(`UPDATE builders SET higgles_balance_cents = 5000 WHERE builder_id = '${shopper.builderId}'`);

  return { looker, neighbor, landletId, call, must, repoRoot, readFile, log };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseSeedArgs(process.argv.slice(2));
    await seedLocalWorld(options.url);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
