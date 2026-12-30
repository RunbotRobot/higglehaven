#!/usr/bin/env node
// #6055 (part 3): run by wrangler before a deploy (wrangler.jsonc `build.command`, after the migrations manifest), once
// `vite build` has written dist/. On a real deploy of main it copies the build files the live site is serving now,
// and the ones that deploy was itself carrying for up to a day, into dist/assets, so the new release still answers a
// page from the build before. See scripts/keep-previous-build-files-lib.mjs for why and for every rule.
//
// It ALWAYS exits 0. Not being able to read the old files (the live site down, a timeout, a full disk) costs only the
// old pages their files, which is how every deploy behaved before this; failing here would stop the deploy.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatherPreviousBuildFiles, isBuildFileName, LIST_NAME, shouldKeepPreviousBuildFiles } from './keep-previous-build-files-lib.mjs';

const LIVE_ORIGIN = 'https://higglehaven.com';
const say = (line) => console.log(`[previous build files] ${line}`);

// The tests point this at a server on this machine; nothing else is accepted, so a stray variable in a build
// environment cannot make a deploy carry files from somewhere that is not the live site.
function originFor(env) {
  const asked = env.KEEP_PREVIOUS_BUILD_FILES_ORIGIN;
  if (!asked) return LIVE_ORIGIN;
  try {
    const url = new URL(asked);
    if (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) return url.origin;
  } catch { /* falls through */ }
  say(`KEEP_PREVIOUS_BUILD_FILES_ORIGIN is not an address on this machine; using ${LIVE_ORIGIN}`);
  return LIVE_ORIGIN;
}

async function main() {
  const decision = shouldKeepPreviousBuildFiles(process.env);
  if (!decision.run) { say(`skipped: ${decision.why}`); return; }
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const assetsDir = join(process.env.KEEP_PREVIOUS_BUILD_FILES_DIST || join(repoRoot, 'dist'), 'assets');
  if (!existsSync(assetsDir)) { say(`skipped: ${assetsDir} does not exist (the build has not run)`); return; }

  const { files, list, notes, totalBytes } = await gatherPreviousBuildFiles({
    origin: originFor(process.env),
    inNewBuild: (name) => existsSync(join(assetsDir, name)),
    fetchImpl: fetch,
  });
  for (const note of notes) say(note);
  let written = 0;
  for (const [name, bytes] of files) {
    const target = join(assetsDir, name);
    // Checked again here: a name is only ever written as a plain file directly inside dist/assets, never over one the build made.
    if (!isBuildFileName(name) || existsSync(target)) continue;
    writeFileSync(target, bytes);
    written += 1;
  }
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, LIST_NAME), `${JSON.stringify({ files: list }, null, 1)}\n`);
  say(`kept ${written} file${written === 1 ? '' : 's'} from earlier builds (${Math.round(totalBytes / 1024)} KB): ${list.map((entry) => entry.name).join(', ') || 'none'}`);
}

// A last resort above the library's own time budget: whatever happens, a deploy waits on this at most a minute and a half.
setTimeout(() => { say('gave up after 90 s; kept nothing more'); process.exit(0); }, 90000).unref();
try {
  await main();
} catch (error) {
  say(`kept nothing: ${error?.message ?? error}`);
}
process.exit(0);
