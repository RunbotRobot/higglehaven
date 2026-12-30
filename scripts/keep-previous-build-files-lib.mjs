// #6055 (part 3): a new release carries the previous releases' build files.
//
// Each deploy holds only its own files under /assets/. A page from the build before (a tab left open, or a page handed
// out while the deploy was still spreading) then asks the new deploy for a file it no longer has: the main script, the
// stylesheet, or a part loaded later (the Help manuals, the confirmation dialog, the order messages), and gets a 404.
// The provider's own answer for older pages is to include the earlier releases' files in the new one ("Version skew
// and static assets" in its Workers documentation). The files are content-hashed, so a name always means the same
// bytes, and a file already uploaded once is only listed again, not sent again.
//
// This module is the part with no disk and no process in it, so the unit tests can run all of it: it reads what the
// live site names (its page, what those files import, and the list the previous deploy left), and returns the files to
// add and the list to leave for the next deploy. scripts/keep-previous-build-files.mjs is the thin shell that decides
// whether to run at all and writes the result into dist/assets. Nothing here may throw past gatherPreviousBuildFiles:
// a deploy must never fail because the old files could not be read.

export const LIST_NAME = 'previous-builds.json';
export const KEEP_FOR_MS = 24 * 60 * 60 * 1000; // a tab open longer than a day meets the plain "updated" line instead
export const MAX_FILES = 80;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 80 * 1024 * 1024;

// A build file's name: letters, digits, dashes, underscores and dots, ending .js or .css, with no path in it.
const SAFE_NAME = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:js|css)$/;
export function isBuildFileName(name) {
  return typeof name === 'string' && name.length <= 120 && SAFE_NAME.test(name);
}

// The build files a page or a build file names: `/assets/x.js` in the page, `"./x.js"` between build files (a static
// or a lazy import), `"assets/x.js"` in the list a lazy import preloads from, `url(/assets/x.css)` in a stylesheet.
// Each must open a quoted string or a url(...): `/api/assets/x.js` inside a longer path is not one.
const NAMED = /["'`(](?:\/assets\/|assets\/|\.\/)([A-Za-z0-9_.-]+\.(?:js|css))(?=["'`)?#])/g;
export function buildFileNamesIn(text) {
  const names = new Set();
  if (typeof text !== 'string') return [];
  for (const match of text.matchAll(NAMED)) if (isBuildFileName(match[1])) names.add(match[1]);
  return [...names];
}

// The list a deploy leaves at /assets/previous-builds.json: [{ name, since }], `since` being when a deploy first
// carried the file as an old one. Anything else in it is dropped.
export function readKeptList(json) {
  let parsed;
  try { parsed = typeof json === 'string' ? JSON.parse(json) : json; } catch { return []; }
  const files = Array.isArray(parsed?.files) ? parsed.files : [];
  const seen = new Set();
  const list = [];
  for (const entry of files) {
    if (!entry || !isBuildFileName(entry.name) || seen.has(entry.name)) continue;
    const since = Date.parse(entry.since);
    if (!Number.isFinite(since)) continue;
    seen.add(entry.name);
    list.push({ name: entry.name, since: new Date(since).toISOString() });
  }
  return list;
}

const typeFits = (name, contentType) => {
  const type = String(contentType || '').toLowerCase();
  return name.endsWith('.css') ? type.includes('text/css') : type.includes('javascript');
};

// Reads the live site and returns what to add to the new build:
//   files: Map of name -> Uint8Array (never a name the new build already has)
//   list:  the entries to write as previous-builds.json
//   notes: plain lines for the build log
// `origin` is the live site, `inNewBuild(name)` says whether the new build already has that file, `fetchImpl` is fetch.
// The whole read stops asking after `budgetMs` (a live site that answers slowly must not hold a deploy for long);
// what was read by then is kept.
export async function gatherPreviousBuildFiles({ origin, inNewBuild, fetchImpl, now = Date.now(), keepForMs = KEEP_FOR_MS, timeoutMs = 15000, budgetMs = 60000, clock = Date.now }) {
  const files = new Map();
  const notes = [];
  let totalBytes = 0;
  const startedAt = clock();
  let outOfTime = false;
  const get = async (path) => {
    const response = await fetchImpl(`${origin}${path}`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'cache-control': 'no-cache' } });
    return response;
  };
  // One build file from the live site, or null with a note. Never a file the new build has, never one fetched already.
  const take = async (name) => {
    if (!isBuildFileName(name) || name === LIST_NAME || inNewBuild(name) || files.has(name)) return null;
    if (clock() - startedAt > budgetMs) {
      if (!outOfTime) notes.push(`stopped reading after ${Math.round(budgetMs / 1000)} s; the files not yet read are left out`);
      outOfTime = true;
      return null;
    }
    if (files.size >= MAX_FILES) { notes.push(`left out ${name}: ${MAX_FILES} files are kept at most`); return null; }
    try {
      const response = await get(`/assets/${name}`);
      if (response.status !== 200) { notes.push(`left out ${name}: the live site answered ${response.status}`); return null; }
      if (!typeFits(name, response.headers.get('content-type'))) { notes.push(`left out ${name}: not served as ${name.endsWith('.css') ? 'a stylesheet' : 'a script'}`); return null; }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) { notes.push(`left out ${name}: ${bytes.byteLength} bytes`); return null; }
      if (totalBytes + bytes.byteLength > MAX_TOTAL_BYTES) { notes.push(`left out ${name}: the kept files would pass ${MAX_TOTAL_BYTES} bytes`); return null; }
      totalBytes += bytes.byteLength;
      files.set(name, bytes);
      return bytes;
    } catch (error) {
      notes.push(`left out ${name}: ${error?.name === 'TimeoutError' ? 'the live site did not answer in time' : 'the request failed'}`);
      return null;
    }
  };

  // 1. What the live page uses now: its own files and everything they import. These become "the build before".
  const since = new Map();
  try {
    const page = await get(`/?before-deploy=${now}`);
    if (page.status !== 200) throw new Error(`the live page answered ${page.status}`);
    const queue = buildFileNamesIn(await page.text());
    if (queue.length === 0) throw new Error('the live page names no build files');
    const asked = new Set(queue);
    while (queue.length > 0) {
      const name = queue.shift();
      const bytes = await take(name);
      if (!bytes) continue;
      since.set(name, new Date(now).toISOString());
      for (const next of buildFileNamesIn(new TextDecoder().decode(bytes))) {
        if (!asked.has(next)) { asked.add(next); queue.push(next); }
      }
    }
  } catch (error) {
    notes.push(`the live page could not be read (${error?.message ?? 'unknown'}); nothing from it is kept`);
  }

  // 2. What the previous deploy was itself carrying, while it is still young.
  try {
    const response = await get(`/assets/${LIST_NAME}?before-deploy=${now}`);
    if (response.status === 200) {
      // Newest first: if the most files it keeps is reached, it is the oldest that are let go.
      const carried = readKeptList(await response.text()).sort((a, b) => Date.parse(b.since) - Date.parse(a.since));
      for (const entry of carried) {
        if (now - Date.parse(entry.since) > keepForMs) continue;
        if (files.has(entry.name)) { since.set(entry.name, entry.since); continue; } // still in use by the live page: keep its first date
        if (await take(entry.name)) since.set(entry.name, entry.since);
      }
    } else if (response.status !== 404) {
      notes.push(`the list of older files answered ${response.status}; only the live page's files are kept`);
    }
  } catch {
    notes.push('the list of older files could not be read; only the live page\'s files are kept');
  }

  const list = [...files.keys()].sort().map((name) => ({ name, since: since.get(name) ?? new Date(now).toISOString() }));
  return { files, list, notes, totalBytes };
}

// Whether this run is a real deploy of main. wrangler sets WRANGLER_COMMAND for the build command it runs ("deploy",
// "dev", "versions upload", ...); the deploy service sets WORKERS_CI_BRANCH. A local server, a test run and a preview
// of another branch never read the live site.
export function shouldKeepPreviousBuildFiles(env) {
  if (env.KEEP_PREVIOUS_BUILD_FILES === '0') return { run: false, why: 'switched off by KEEP_PREVIOUS_BUILD_FILES=0' };
  if (env.WRANGLER_COMMAND !== 'deploy') return { run: false, why: `not a deploy (${env.WRANGLER_COMMAND || 'no wrangler command'})` };
  if (env.WORKERS_CI_BRANCH && env.WORKERS_CI_BRANCH !== 'main') return { run: false, why: `a build of ${env.WORKERS_CI_BRANCH}, not main` };
  return { run: true, why: 'a deploy of main' };
}
