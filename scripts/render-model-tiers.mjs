#!/usr/bin/env node
// #4111 point 2: draws each catalogue model and its stored mid and far versions from the six axes under the
// Shop's lights, at the size on screen where that version takes over, and reports how different the two pictures
// are (worst view): the shift of the mean colour and the mean per-pixel difference over the covered cells.
// Read-only, like scripts/scan-model-tiers.mjs: it downloads public files and writes nothing. It needs Chromium
// (software GL is fine, the figures are of colour, not speed) and reads textures, which the scan cannot.
// Reading the figures: the colour shift compares one face-on view at a time, so a model whose faces differ (a brick's
// end against its front) shows a shift from one axis that a distant wall of them, seen from the front, never does;
// it is a diagnostic to point at the models worth a still, not a gate, and nothing stored or generated reads it.
//
//   NODE_USE_ENV_PROXY=1 node scripts/render-model-tiers.mjs --name <your fleet account> [--url http://127.0.0.1:8787 --login local] [--json] [--mid-px 80] [--far-px 24]
//       [--views] prints the figures of each of the six views, not only the worst; [--stills <dir>] writes one PNG per
//       model, version and view (the full model on the left, its version on the right, enlarged without smoothing)
//       so the call "can they be told apart" is made by looking; [--regenerate] builds mid and far in the browser from
//       the full model with the current src/modelTiers.js and compares those, not the stored ones (nothing is stored:
//       for looking at a generator change before anything is regenerated); [--wall CxR[:gap]] compares a wall of C x R copies
//       as placed instead of one model (#5019); [--only <text>] keeps the models whose name has <text>.
//       [--no-far-detail] with --regenerate, builds the far version without its six sides' picture (#5747), as it was, for a before and after.
//       [--no-far-surface] with --regenerate, builds a metal model's far version as it was before #5767 (a darkened colour, no metalness of its own).
//       [--through-file] with --regenerate, each version is written as a model file and read back before it is compared, and the file's size is reported.
//       [--metal-env] draws both versions as the world would with the sky environment on a product's metal materials (#5767), stood up
//       as placed, and says whether each model has metal at all; [--as-placed] only stands them up, the like-for-like before.
//       [--cache <dir>] keeps the catalogue's list and every model file it downloads in that folder and reads them from there on the
//       next run, so trying a generator change again and again costs the live site one run's requests, not one per try (#5654, #5767).
//       A cached run does not sign in at all. Delete the folder to read the catalogue afresh.
//       [--file <a.glb,b.glb>] with --regenerate, compares model files on this machine and reads no catalogue at all (a fixture, a
//       built-in model in public/models, a file saved from an earlier run).
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createCatalogueSession } from './catalogue-session-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const valueOf = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
const base = valueOf('--url', 'https://higglehaven.com').replace(/\/$/, '');
const asJson = args.includes('--json');
const showViews = args.includes('--views');
const stillsDir = valueOf('--stills', null);
const only = valueOf('--only', null);
const regenerate = args.includes('--regenerate'); // compare the versions today's generator would make, not the stored ones
const throughFile = args.includes('--through-file'); // #5747: with --regenerate, compare each version after writing it as a model file and reading it back
const farDetail = !args.includes('--no-far-detail'); // #5747: with --regenerate, --no-far-detail builds the far version without its picture of each side, as it was before
// #5767: --metal-env draws both versions the way the world would with the sky environment on a product's metal materials
// (src/world/productEnvironment.js), stood up as placed; --as-placed only stands them up (the same views, no environment),
// which is the like-for-like "before". Each row then says whether the model has a metal surface at all.
const look = { metalEnv: args.includes('--metal-env'), asPlaced: args.includes('--as-placed') };
// #5019: --wall CxR[:gap] draws a wall of C x R copies (gap = a fraction of the model's own size, default 0.1) of the full
// model and of each version as placed, so the colour and pixel figures are of the set a person sees, not of one model alone.
const wallArg = valueOf('--wall', null);
const wall = wallArg ? (() => { const [grid, gap = '0.1'] = wallArg.split(':'); const [cols, rows] = grid.split('x').map(Number); return { cols, rows, gap: Number(gap) }; })() : null;
// #5845: --mid-ladder 0.02,0.05,0.1 with --regenerate tries those fractions of the full model's triangles for the middle version, lightest first, instead of the shipped ladder.
const midLadderArg = valueOf('--mid-ladder', null);
const midFractionLadder = midLadderArg ? midLadderArg.split(',').map(Number) : null;
const slideArg = valueOf('--slide-ladder', null); // #5845: with --regenerate, the border-sliding tolerances (fractions of the diagonal) tried instead of the shipped ones
const slideBorderLadder = slideArg ? slideArg.split(',').map(Number) : null;
const unlockBorders = args.includes('--unlock-borders'); // #5845: with --regenerate, the middle version's open borders are not held in place while it is simplified
const farSurface = !args.includes('--no-far-surface'); // #5767: with --regenerate, --no-far-surface builds a metal model's far version as it was (a darkened colour, no metalness), for a before and after
const SIZES = { mid: Number(valueOf('--mid-px', 80)), far: Number(valueOf('--far-px', 24)) };
const LIMITS = { colourShift: 0.08, pixelDiff: 0.12 }; // a first reading of "cannot be told apart"; tune against the stills
// The catalogue is closed to a signed-out visitor (#5150): see scripts/catalogue-session-lib.mjs.
const session = createCatalogueSession({ base, name: valueOf('--name', null), login: valueOf('--login', 'fleet'), label: 'render-model-tiers' });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url) {
  const response = await session.fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}
const cache = new Map();
// --cache <dir>: the catalogue's list and each model file, kept on disk between runs (see the header).
const cacheDir = valueOf('--cache', null);
const cachedFileOf = (url) => path.join(cacheDir, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.glb`);
async function loadBase64(url) {
  if (cache.has(url)) return cache.get(url);
  let bytes = null;
  if (localFiles) bytes = await fs.readFile(url);
  if (cacheDir) bytes = await fs.readFile(cachedFileOf(url)).catch(() => null);
  if (!bytes) {
    await signInOnce();
    await sleep(150);
    const response = await session.fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (cacheDir) await fs.writeFile(cachedFileOf(url), bytes);
  }
  const text = bytes.toString('base64');
  cache.set(url, text);
  return text;
}

let signedIn = false;
async function signInOnce() {
  if (signedIn) return;
  try { await session.signIn(); } catch (error) { console.error(error.message); process.exit(1); }
  signedIn = true;
}
if (cacheDir) await fs.mkdir(cacheDir, { recursive: true });
const cataloguePath = cacheDir ? path.join(cacheDir, 'catalogue.json') : null;
const localFiles = valueOf('--file', null)?.split(',').map((file) => file.trim()).filter(Boolean) ?? null; // --file: no catalogue, no sign-in
if (localFiles && !regenerate) { console.error('render-model-tiers: --file needs --regenerate (a file on this machine has no stored versions).'); process.exit(1); }
let templates = localFiles ? localFiles.map((file) => ({ templateId: path.basename(file), name: path.basename(file), modelUrl: file, modelMidUrl: null, modelFarUrl: null })) : cataloguePath ? await fs.readFile(cataloguePath, 'utf8').then(JSON.parse).catch(() => null) : null;
if (!templates) {
  await signInOnce();
  templates = [];
  let cursor = null;
  do {
    const page = await getJson('/api/catalog?limit=100' + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''));
    templates.push(...page.templates);
    cursor = page.nextCursor || null;
  } while (cursor);
  // Only what a later run reads: which model files a product has, and its name.
  if (cataloguePath) await fs.writeFile(cataloguePath, JSON.stringify(templates.map(({ templateId, name, modelUrl, modelMidUrl, modelFarUrl }) => ({ templateId, name, modelUrl, modelMidUrl, modelFarUrl }))));
}

const { createServer } = await import('vite');
const { chromium } = await import('playwright');
const server = await createServer({ root, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const launchOptions = { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] };
if (process.env.PLAYWRIGHT_CHROMIUM_PATH) launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH; // as scripts/live-site.mjs does
const browser = await chromium.launch(launchOptions);
try {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.warn(`page error: ${err.message}`));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/render-model-tiers-page.html`);
  await page.waitForFunction(() => window.renderTiersReady === true, null, { timeout: 120000 });
  const seen = new Set();
  const rows = [];
  for (const template of templates) {
    const key = `${template.modelUrl}|${template.modelMidUrl}|${template.modelFarUrl}`;
    if (only && !String(template.name).toLowerCase().includes(only.toLowerCase())) continue;
    if (!template.modelUrl || seen.has(key) || (!regenerate && !template.modelMidUrl && !template.modelFarUrl)) continue;
    seen.add(key);
    const row = { templateId: template.templateId, name: template.name, tiers: {} };
    try {
      const full = await loadBase64(template.modelUrl);
      if (regenerate) {
        const generated = await page.evaluate(([b, sizes, wantStills, wallOptions, tierOptions, viaFile, lookOptions]) => window.compareGenerated(b, sizes, wantStills, wallOptions, tierOptions, viaFile, lookOptions), [full, SIZES, Boolean(stillsDir), wall, { farDetail, ...(farSurface ? {} : { farSurface: false }), ...(midFractionLadder ? { midFractionLadder } : {}), ...(slideBorderLadder ? { slideBorderLadder } : {}), ...(unlockBorders ? { lockBorders: false } : {}) }, throughFile, look]);
        row.stats = generated.stats;
        for (const [tier, result] of Object.entries(generated)) {
          if (tier === 'stats') continue;
          if (result.sharesFullModel) { row.tiers[tier] = { views: [], colourShift: 0, pixelDiff: 0, visible: false, sharesFullModel: true }; continue; }
          if (stillsDir) {
            await fs.mkdir(stillsDir, { recursive: true });
            for (const still of result.stills) {
              const file = path.join(stillsDir, `${template.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${tier}-view${still.view}-regen.png`);
              await fs.writeFile(file, Buffer.from(still.png.split(',')[1], 'base64'));
            }
          }
          row.tiers[tier] = { views: result.views, colourShift: result.colourShift, pixelDiff: result.pixelDiff, visible: result.colourShift > LIMITS.colourShift || result.pixelDiff > LIMITS.pixelDiff };
          row.metal = result.metal;
          if (result.metalMaterials) row.tiers[tier].metalMaterials = result.metalMaterials;
        }
        row.status = Object.values(row.tiers).some((t) => t.visible) ? 'DIFFERS' : 'ok';
        rows.push(row);
        continue;
      }
      for (const [tier, url] of [['mid', template.modelMidUrl], ['far', template.modelFarUrl]]) {
        if (!url) continue;
        const result = await page.evaluate(([a, b, size, wantStills, wallOptions, lookOptions]) => window.compareRendered(a, b, size, wantStills, wallOptions, lookOptions), [full, await loadBase64(url), SIZES[tier], Boolean(stillsDir), wall, look]);
        if (stillsDir) {
          await fs.mkdir(stillsDir, { recursive: true });
          for (const still of result.stills) {
            const file = path.join(stillsDir, `${template.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${tier}-view${still.view}.png`);
            await fs.writeFile(file, Buffer.from(still.png.split(',')[1], 'base64'));
          }
        }
        row.tiers[tier] = { views: result.views, colourShift: result.colourShift, pixelDiff: result.pixelDiff, visible: result.colourShift > LIMITS.colourShift || result.pixelDiff > LIMITS.pixelDiff };
        row.metal = result.metal;
        if (result.metalMaterials) row.tiers[tier].metalMaterials = result.metalMaterials;
      }
      row.status = Object.values(row.tiers).some((t) => t.visible) ? 'DIFFERS' : 'ok';
    } catch (error) {
      row.status = `skipped: ${error.message}`;
    }
    rows.push(row);
  }
  if (asJson) console.log(JSON.stringify(rows, null, 2));
  else {
    for (const row of rows) {
      console.log(`${row.status.padEnd(10)} ${row.name} (${row.templateId.slice(0, 8)})${row.metal === undefined ? '' : row.metal ? '  [has a metal surface]' : '  [no metal]'}`);
      if (row.stats) console.log(`    triangles made: ${JSON.stringify(row.stats)}`);
      for (const [tier, t] of Object.entries(row.tiers)) console.log(t.sharesFullModel ? `    ${tier}: the full model itself (no cheaper version passed)` : `    ${tier} at ${SIZES[tier]} px: colour shift ${t.colourShift}, pixel difference ${t.pixelDiff}${t.visible ? '  <-- visible' : ''}`);
      if (showViews) for (const [tier, t] of Object.entries(row.tiers)) for (const v of t.views) console.log(`      ${tier} view ${v.view} (${['+x', '-x', '+y', '-y', '+z', '-z'][v.view]}): colour shift ${v.colourShift}, pixel difference ${v.pixelDiff}${v.meanFull ? `  full ${v.meanFull.join(',')} version ${v.meanTier ? v.meanTier.join(',') : '-'}` : ''}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
