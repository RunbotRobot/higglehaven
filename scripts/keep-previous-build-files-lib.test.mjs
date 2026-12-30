// #6055 (part 3): what a deploy carries over from the builds before it. The whole read of the live site runs here
// against a pretend one (a map of paths to answers), with no disk and no network.
import { describe, expect, it } from 'vitest';
import {
  buildFileNamesIn, gatherPreviousBuildFiles, isBuildFileName, KEEP_FOR_MS, LIST_NAME, MAX_FILES, readKeptList, shouldKeepPreviousBuildFiles,
} from './keep-previous-build-files-lib.mjs';

const NOW = Date.parse('2026-12-30T20:00:00Z');
const js = (body) => ({ status: 200, type: 'text/javascript', body });
const css = (body) => ({ status: 200, type: 'text/css; charset=utf-8', body });

// A pretend live site: { '/path': { status, type, body } }. Anything else answers 404. Records what was asked for.
function site(pages) {
  const asked = [];
  const fetchImpl = async (url, options) => {
    const { pathname } = new URL(url);
    asked.push(pathname);
    expect(options.redirect).toBe('error');
    const page = pages[pathname];
    if (page?.throws) throw Object.assign(new Error('boom'), { name: page.throws });
    if (!page) return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    return new Response(page.body, { status: page.status, headers: { 'content-type': page.type } });
  };
  return { fetchImpl, asked };
}
const text = (bytes) => new TextDecoder().decode(bytes);

const LIVE_PAGE = `<!doctype html><head>
  <script src="/viewport-refresh.js"></script>
  <script type="module" crossorigin src="/assets/index-OLD11111.js"></script>
  <link rel="modulepreload" crossorigin href="/assets/three-SAME2222.js">
  <link rel="stylesheet" crossorigin href="/assets/index-OLD33333.css">
</head>`;
const OLD_MAIN = 'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/confirmModal-OLD44444.js","assets/three-SAME2222.js"])))=>i.map(i=>d[i]);import{a}from"./three-SAME2222.js";const help=()=>import("./assistant-handbook-OLD55555.js");';

describe('the names of build files (#6055)', () => {
  it('reads them from a page, from a script\'s imports and from a stylesheet', () => {
    expect(buildFileNamesIn(LIVE_PAGE).sort()).toEqual(['index-OLD11111.js', 'index-OLD33333.css', 'three-SAME2222.js']);
    expect(buildFileNamesIn(OLD_MAIN).sort()).toEqual(['assistant-handbook-OLD55555.js', 'confirmModal-OLD44444.js', 'three-SAME2222.js']);
    expect(buildFileNamesIn('@import url(/assets/extra-AAAA1111.css);')).toEqual(['extra-AAAA1111.css']);
    expect(buildFileNamesIn('fetch("/api/assets/thing.js"); const s = "./notes.txt"; x = "../escape.js"')).toEqual([]);
  });
  it('accepts only a plain file name ending .js or .css', () => {
    for (const good of ['index-DXcVBQLX.js', 'index-Dme0JZD3.css', 'rolldown-runtime-DK3Fl9T5.js', 'a.b.js']) expect(isBuildFileName(good), good).toBe(true);
    for (const bad of ['../index.js', 'a/b.js', '.hidden.js', 'index.html', 'index.js.map', 'x.png', '', 'a..js', `${'a'.repeat(130)}.js`, null]) expect(isBuildFileName(bad), String(bad)).toBe(false);
  });
});

describe('the list a deploy leaves for the next one (#6055)', () => {
  it('keeps well-formed entries once each and drops the rest', () => {
    const list = readKeptList(JSON.stringify({ files: [
      { name: 'index-AAAA1111.js', since: '2026-12-30T10:00:00Z' },
      { name: 'index-AAAA1111.js', since: '2026-12-30T11:00:00Z' },
      { name: '../../worker/index.js', since: '2026-12-30T10:00:00Z' },
      { name: 'index-BBBB2222.css', since: 'yesterday-ish' },
      'index-CCCC3333.js',
    ] }));
    expect(list).toEqual([{ name: 'index-AAAA1111.js', since: '2026-12-30T10:00:00.000Z' }]);
    expect(readKeptList('not json')).toEqual([]);
    expect(readKeptList('{"files":"all of them"}')).toEqual([]);
  });
});

describe('what a deploy carries over (#6055)', () => {
  it('takes the live page\'s files and what they import, but nothing the new build already has', async () => {
    const { fetchImpl, asked } = site({
      '/': { status: 200, type: 'text/html', body: LIVE_PAGE },
      '/assets/index-OLD11111.js': js(OLD_MAIN),
      '/assets/index-OLD33333.css': css('body{color:green}'),
      '/assets/confirmModal-OLD44444.js': js('import{t}from"./budPanels-OLD66666.js";'),
      '/assets/assistant-handbook-OLD55555.js': js('var e=`# Assistant handbook`;export{e as default};'),
      '/assets/budPanels-OLD66666.js': js('export const t=1;'),
      '/assets/three-SAME2222.js': js('never asked for'),
    });
    const { files, list, notes } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: (name) => name === 'three-SAME2222.js', fetchImpl, now: NOW });
    expect([...files.keys()].sort()).toEqual(['assistant-handbook-OLD55555.js', 'budPanels-OLD66666.js', 'confirmModal-OLD44444.js', 'index-OLD11111.js', 'index-OLD33333.css']);
    expect(text(files.get('index-OLD11111.js'))).toBe(OLD_MAIN);
    expect(asked).not.toContain('/assets/three-SAME2222.js'); // same name, same bytes: already in the new build
    expect(list.map((entry) => entry.name)).toEqual([...files.keys()].sort());
    for (const entry of list) expect(entry.since).toBe('2026-12-30T20:00:00.000Z');
    expect(notes).toEqual([]);
  });

  it('goes on carrying what the last deploy carried while it is under a day old, with its first date', async () => {
    const young = new Date(NOW - 3 * 60 * 60 * 1000).toISOString();
    const old = new Date(NOW - KEEP_FOR_MS - 60000).toISOString();
    const { fetchImpl } = site({
      '/': { status: 200, type: 'text/html', body: '<script type="module" src="/assets/index-OLD11111.js"></script>' },
      '/assets/index-OLD11111.js': js('export{};'),
      [`/assets/${LIST_NAME}`]: { status: 200, type: 'application/json', body: JSON.stringify({ files: [
        { name: 'index-OLDER777.js', since: young },
        { name: 'index-ANCIENT8.js', since: old },
        { name: 'index-OLD11111.js', since: young }, // was already carried, and is in use again: keeps its first date
        { name: 'index-GONE9999.js', since: young }, // listed but no longer served
      ] }) },
      '/assets/index-OLDER777.js': js('export const older=1;'),
      '/assets/index-ANCIENT8.js': js('export const ancient=1;'),
    });
    const { files, list, notes } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW });
    expect([...files.keys()].sort()).toEqual(['index-OLD11111.js', 'index-OLDER777.js']);
    expect(list).toEqual([{ name: 'index-OLD11111.js', since: young }, { name: 'index-OLDER777.js', since: young }]);
    expect(notes).toEqual(['left out index-GONE9999.js: the live site answered 404']);
  });

  it('keeps nothing that is not served as what its name says', async () => {
    const { fetchImpl } = site({
      '/': { status: 200, type: 'text/html', body: '<script type="module" src="/assets/index-OLD11111.js"></script><link rel="stylesheet" href="/assets/index-OLD33333.css">' },
      '/assets/index-OLD11111.js': { status: 200, type: 'text/html; charset=utf-8', body: '<!doctype html>a sign-in page' },
      '/assets/index-OLD33333.css': { status: 200, type: 'text/css', body: '' },
    });
    const { files, list, notes } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW });
    expect(files.size).toBe(0);
    expect(list).toEqual([]);
    expect(notes).toEqual(['left out index-OLD11111.js: not served as a script', 'left out index-OLD33333.css: 0 bytes']);
  });

  it('never throws: a live site that is down, slow or answering oddly yields nothing and a note', async () => {
    for (const pages of [
      { '/': { throws: 'TypeError' } },
      { '/': { throws: 'TimeoutError' }, [`/assets/${LIST_NAME}`]: { throws: 'TimeoutError' } },
      { '/': { status: 503, type: 'text/html', body: 'down' }, [`/assets/${LIST_NAME}`]: { status: 500, type: 'text/plain', body: 'oops' } },
      { '/': { status: 200, type: 'text/html', body: '<p>no scripts here</p>' } },
    ]) {
      const { fetchImpl } = site(pages);
      const result = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW });
      expect(result.files.size).toBe(0);
      expect(result.list).toEqual([]);
      expect(result.notes.length).toBeGreaterThan(0);
    }
  });

  it('lets the oldest go first when there are more than it keeps', async () => {
    const hoursAgo = (h) => new Date(NOW - h * 60 * 60 * 1000).toISOString();
    const carried = Array.from({ length: MAX_FILES + 3 }, (_, i) => ({ name: `index-${String(i).padStart(8, '0')}.js`, since: hoursAgo(i / 10 + 1) })); // 0 is the newest
    const pages = {
      '/': { status: 200, type: 'text/html', body: '<script type="module" src="/assets/index-LIVE0000.js"></script>' },
      '/assets/index-LIVE0000.js': js('export{};'),
      [`/assets/${LIST_NAME}`]: { status: 200, type: 'application/json', body: JSON.stringify({ files: [...carried].reverse() }) }, // listed oldest first
    };
    for (const entry of carried) pages[`/assets/${entry.name}`] = js('export{};');
    const { fetchImpl } = site(pages);
    const { files } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW });
    expect(files.size).toBe(MAX_FILES);
    expect(files.has('index-LIVE0000.js')).toBe(true);
    expect(files.has('index-00000000.js')).toBe(true); // the newest carried file stays
    expect(files.has(`index-${String(MAX_FILES + 2).padStart(8, '0')}.js`)).toBe(false); // the oldest went
  });

  it('stops asking when its time is up, keeping what it has', async () => {
    const names = Array.from({ length: 6 }, (_, i) => `part-${String(i).padStart(8, '0')}.js`);
    const pages = { '/': { status: 200, type: 'text/html', body: names.map((name) => `<script src="/assets/${name}"></script>`).join('') } };
    for (const name of names) pages[`/assets/${name}`] = js('export{};');
    const { fetchImpl, asked } = site(pages);
    let time = 0;
    const clock = () => { time += 25000; return time; }; // every look at the clock is 25 s later
    const { files, notes } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW, clock, budgetMs: 60000 });
    expect(files.size).toBe(2);
    expect(asked.filter((path) => path.startsWith('/assets/part-')).length).toBe(2);
    expect(notes).toEqual(['stopped reading after 60 s; the files not yet read are left out']);
  });

  it('stops at the most files it keeps', async () => {
    const names = Array.from({ length: MAX_FILES + 5 }, (_, i) => `part-${String(i).padStart(8, '0')}.js`);
    const pages = { '/': { status: 200, type: 'text/html', body: names.map((name) => `<script src="/assets/${name}"></script>`).join('') } };
    for (const name of names) pages[`/assets/${name}`] = js('export{};');
    const { fetchImpl } = site(pages);
    const { files, notes } = await gatherPreviousBuildFiles({ origin: 'https://live.example', inNewBuild: () => false, fetchImpl, now: NOW });
    expect(files.size).toBe(MAX_FILES);
    expect(notes.length).toBe(5);
  });
});

describe('when it runs at all (#6055)', () => {
  it('only on a real deploy of main', () => {
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'deploy' }).run).toBe(true);
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'deploy', WORKERS_CI_BRANCH: 'main' }).run).toBe(true);
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'deploy', WORKERS_CI_BRANCH: 'higglehaven3' }).run).toBe(false);
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'dev' }).run).toBe(false);
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'versions upload', WORKERS_CI_BRANCH: 'main' }).run).toBe(false);
    expect(shouldKeepPreviousBuildFiles({}).run).toBe(false);
    expect(shouldKeepPreviousBuildFiles({ WRANGLER_COMMAND: 'deploy', KEEP_PREVIOUS_BUILD_FILES: '0' }).run).toBe(false);
  });
});
