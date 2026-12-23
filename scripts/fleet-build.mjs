#!/usr/bin/env node
// #5576 (leaf T of #5572): places one zone's brick list on the fleet's own lándlet, by the same batch writes Build makes, and takes it
// away again by prefix. The rules this keeps for the sessions sharing that lot are in AGENTS.md ("The fleet has a lándlet of its own")
// and the plan on #5572; the checks are in scripts/fleet-build-lib.mjs.
//
//   node scripts/fleet-build.mjs <spec.json | spec.mjs> [--dry-run] [--manifest <file>] [--pause-ms 1500]
//   node scripts/fleet-build.mjs --remove <zone> [--landlet central-mosaic-012] [--dry-run]
//   node scripts/fleet-build.mjs --publish [--version-name "..."] [--landlet central-mosaic-012] [--dry-run]   (#5611)
//
// --publish saves ONE version of the whole draft and activates it, which is what makes the build visible in Shop (a lándlet with no
// active version shows shoppers nothing). It publishes every zone's work and everything else in the draft at once and adds a version to
// the lot's history (20 saves per 15 minutes), so when to run it is the plan's call (#5572), not a zone's; --dry-run lists what it would.
//
// A spec is { zone, landletId, templateId, placements: [{ x, y, z, rotationX?, rotationY?, rotationZ?, scale?, id? }] } (a .mjs spec
// may default-export that object, or a function returning it, so a zone's arch or dome can be a formula). Every id is `fb-<zone>-<n>`;
// a run that is refused is refused whole, before the first write; a re-run places nothing twice (what already stands as specified is
// left alone). Batches of 100, one at a time, with a pause between: this is not a load test.
//
// On the live site it signs in as the shared fleet account `higglehaven0` through the fleet login (the proxy adds the key; nothing here
// reads or prints a cookie) and writes only to central-mosaic-012. `--url http://127.0.0.1:8787 --login local --name looker` runs it
// against a local world (npm run seed:local-world), where any lándlet its account owns is allowed.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { needsProxyRelaunch, resolveBaseUrl, parseArgs } from './assistant-lib.mjs';
import { SEED_PASSWORD } from './seed-local-world-lib.mjs';
import {
  FLEET_ACCOUNT, FLEET_LANDLET_ID, FleetBuildError, assertLandletAllowed, assertPublishable, checkPlacements, chunk, idsToRemove, idPrefix, planWrites,
  readSpec, versionName, zoneCounts,
} from './fleet-build-lib.mjs';

const fail = (message) => { console.error(`fleet-build: ${message}`); process.exit(1); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run'); // flags with no value: --dry-run and --publish
const publishRequested = argv.includes('--publish');
let options; let positional;
try {
  ({ options, positional } = parseArgs(argv.filter((token) => token !== '--dry-run' && token !== '--publish'), ['url', 'login', 'name', 'remove', 'landlet', 'manifest', 'pause-ms', 'version-name']));
} catch (error) { fail(error.message); }

let baseUrl;
try { baseUrl = resolveBaseUrl(options.url); } catch (error) { fail(error.message); }
if (needsProxyRelaunch(baseUrl, process.env)) {
  const child = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1', NODE_NO_WARNINGS: '1' } });
  process.exit(child.status ?? 1);
}
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(baseUrl);
const pauseMs = Number(options['pause-ms'] ?? 1500);
if (!(pauseMs >= 0)) fail('--pause-ms must be a number of milliseconds');
const loginMode = options.login ?? (isLocal ? 'local' : 'fleet');
if (loginMode !== 'fleet' && loginMode !== 'local') fail('--login is fleet or local');
if (loginMode === 'local' && !isLocal) fail('--login local is only for a local server');
if (loginMode === 'fleet' && isLocal) fail('--login fleet is for the live site; use --login local --name <account> against a local world');
const accountName = loginMode === 'fleet' ? FLEET_ACCOUNT : (options.name ?? 'looker');
if (loginMode === 'fleet' && options.name && options.name !== FLEET_ACCOUNT) fail(`on the live site this signs in as ${FLEET_ACCOUNT} only`);

let cookie = '';
async function raw(method, route, body) {
  const response = await fetch(`${baseUrl}/api${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}
async function call(method, route, body) {
  const { status, json } = await raw(method, route, body);
  if (status >= 400) throw new FleetBuildError(`${method} ${route} failed (${status}): ${json?.error ?? 'no reason given'}`);
  return json;
}
async function signIn() {
  if (loginMode === 'fleet') {
    const { status } = await raw('POST', '/auth/fleet-login', { name: FLEET_ACCOUNT });
    if (status === 401) throw new FleetBuildError('the live site answered 401: the fleet key is not configured for this environment');
    if (status !== 200 && status !== 201) throw new FleetBuildError(`fleet sign-in refused (${status})`);
    return;
  }
  const { status } = await raw('POST', '/auth/login', { email: `${accountName}@e2e.test`, password: SEED_PASSWORD });
  if (status !== 200) throw new FleetBuildError(`local sign-in as ${accountName} refused (${status}); run npm run seed:local-world first`);
}

async function loadSpec(file) {
  const resolved = path.resolve(file);
  if (resolved.endsWith('.json')) return JSON.parse(await readFile(resolved, 'utf8'));
  const loaded = (await import(pathToFileURL(resolved).href)).default;
  return typeof loaded === 'function' ? loaded() : loaded;
}

// Each write batch is one request; a stale or refused item is reported and the run says so at the end instead of pretending.
async function writeBatches(method, items, key) {
  const done = [];
  const skipped = [];
  const batches = chunk(items);
  for (let i = 0; i < batches.length; i += 1) {
    const body = method === 'DELETE' ? { instanceIds: batches[i] } : { instances: batches[i], ...(method === 'PUT' ? { updateOnly: true } : {}) };
    const result = await call(method, '/instances/batch', body);
    const rejected = new Set([...(result.rejectedInstanceIds ?? []), ...(result.staleInstanceIds ?? []), ...(result.missingInstanceIds ?? [])]);
    for (const item of batches[i]) (rejected.has(key(item)) ? skipped : done).push(key(item));
    console.log(`  ${method} batch ${i + 1}/${batches.length}: ${batches[i].length} sent, ${rejected.size} not applied`);
    if (i < batches.length - 1) await sleep(pauseMs);
  }
  return { done, skipped };
}

async function place(file) {
  const spec = readSpec(await loadSpec(file));
  assertLandletAllowed(spec.landletId, { isLocal });
  await signIn();
  const [landlet, levelsBody, draft, template] = await Promise.all([
    call('GET', `/landlets/${spec.landletId}`),
    call('GET', `/landlets/${spec.landletId}/levels`),
    call('GET', `/landlets/${spec.landletId}/draft`),
    call('GET', `/catalog/${encodeURIComponent(spec.templateId)}`),
  ]);
  const landletRecord = landlet.landlet ?? landlet;
  const levels = (levelsBody.levels ?? []).map((level) => level.levelIndex).filter((n) => Number.isFinite(n));
  checkPlacements(spec.placements, { landlet: landletRecord, levels, template: template.template ?? template });
  const existing = draft.instances ?? [];
  const plan = planWrites(spec.placements, existing);
  console.log(`zone ${spec.zone}: ${spec.placements.length} placements (${plan.create.length} to create, ${plan.update.length} to move, ${plan.unchanged} already standing)`);
  if (dryRun) { console.log('dry run: nothing was written'); return; }
  const created = await writeBatches('POST', plan.create, (item) => item.instanceId);
  if (plan.create.length > 0 && plan.update.length > 0) await sleep(pauseMs);
  const moved = await writeBatches('PUT', plan.update, (item) => item.instanceId);
  const manifestPath = options.manifest ?? `fleet-build-${spec.zone}.manifest.json`;
  const manifest = {
    zone: spec.zone, landletId: spec.landletId, templateId: spec.templateId, placedAt: new Date().toISOString(),
    created: created.done, moved: moved.done, unchanged: plan.unchanged, notApplied: [...created.skipped, ...moved.skipped],
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`placed ${created.done.length}, moved ${moved.done.length}, left ${plan.unchanged}, not applied ${manifest.notApplied.length}; manifest ${manifestPath}`);
  if (manifest.notApplied.length > 0) process.exitCode = 2;
}

async function remove(zone) {
  idPrefix(zone);
  const landletId = options.landlet ?? FLEET_LANDLET_ID;
  assertLandletAllowed(landletId, { isLocal });
  await signIn();
  const draft = await call('GET', `/landlets/${landletId}/draft`);
  const ids = idsToRemove(zone, draft.instances ?? []);
  console.log(`zone ${zone}: ${ids.length} placements carry the prefix ${idPrefix(zone)} on ${landletId}`);
  if (dryRun || ids.length === 0) { console.log(dryRun ? 'dry run: nothing was removed' : 'nothing to remove'); return; }
  const removed = await writeBatches('DELETE', ids, (id) => id);
  console.log(`removed ${removed.done.length}, not removed ${removed.skipped.length}`);
  if (removed.skipped.length > 0) process.exitCode = 2;
}

async function publish() {
  const landletId = options.landlet ?? FLEET_LANDLET_ID;
  assertLandletAllowed(landletId, { isLocal });
  const name = versionName(options['version-name']);
  await signIn();
  const draft = await call('GET', `/landlets/${landletId}/draft`);
  const instances = draft.instances ?? [];
  assertPublishable(instances);
  const counts = [...zoneCounts(instances)].map(([zone, n]) => `${zone} ${n}`).join(', ');
  console.log(`${landletId}: ${instances.length} placements in the draft (${counts}) would be published as "${name}"`);
  if (dryRun) { console.log('dry run: nothing was published'); return; }
  const saved = await call('POST', `/landlets/${landletId}/versions`, { name });
  const version = saved.version ?? saved;
  if (!version.versionId) throw new FleetBuildError('the version was saved but its id was not returned, so it was not activated');
  await call('POST', `/landlets/${landletId}/versions/${version.versionId}/activate`);
  console.log(`published version ${version.versionNumber ?? '?'} "${name}" (${instances.length} placements); Shop shows it now`);
}

try {
  if (publishRequested) await publish();
  else if (options.remove) await remove(options.remove);
  else if (positional.length === 1) await place(positional[0]);
  else fail('usage: fleet-build.mjs <spec.json | spec.mjs> [--dry-run]   or   fleet-build.mjs --remove <zone> [--dry-run]');
} catch (error) {
  if (error instanceof FleetBuildError) fail(error.message);
  throw error;
}
