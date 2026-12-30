// #6055 (part 3): scripts/keep-previous-build-files.mjs, run as wrangler runs it before a deploy, against a pretend live
// site on this machine and a throwaway dist/. It never touches the real dist/ or the real site. Read back:
//   1. a deploy: the live page's files (and what they import, and what the last deploy was carrying) land in
//      dist/assets beside the new build's own, nothing the new build made is overwritten, and the list is left;
//   2. the live site down: nothing is added, and the script still exits 0 (a deploy must never fail here);
//   3. a local server or a test run (`wrangler dev`): nothing is read and nothing is written.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const check = (ok, msg) => { if (!ok) { failures.push(msg); console.log(`FAIL check: ${msg}`); } };

const young = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
const ancient = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();
const OLD_MAIN = 'import{a}from"./three-SAME2222.js";const d=["assets/confirmModal-OLD44444.js"];const help=()=>import("./assistant-handbook-OLD55555.js");';
const pages = {
  '/': ['text/html', '<script type="module" crossorigin src="/assets/index-OLD11111.js"></script><link rel="modulepreload" href="/assets/three-SAME2222.js"><link rel="stylesheet" href="/assets/index-OLD33333.css">'],
  '/assets/index-OLD11111.js': ['text/javascript', OLD_MAIN],
  '/assets/index-OLD33333.css': ['text/css', 'body{color:green}'],
  '/assets/confirmModal-OLD44444.js': ['text/javascript', 'export const confirm=1;'],
  '/assets/assistant-handbook-OLD55555.js': ['text/javascript', 'export default "handbook";'],
  '/assets/three-SAME2222.js': ['text/javascript', 'THE LIVE COPY, WHICH MUST NOT REPLACE THE NEW BUILD\'S'],
  '/assets/index-OLDER777.js': ['text/javascript', 'export const older=1;'],
  '/assets/index-ANCIENT8.js': ['text/javascript', 'export const ancient=1;'],
  '/assets/previous-builds.json': ['application/json', JSON.stringify({ files: [
    { name: 'index-OLDER777.js', since: young },
    { name: 'index-ANCIENT8.js', since: ancient },
    { name: '../../escape.js', since: young },
  ] })],
};
const asked = [];
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  asked.push(pathname);
  const page = pages[pathname];
  if (!page) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not Found'); return; }
  res.writeHead(200, { 'content-type': page[0] });
  res.end(page[1]);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

function freshDist() {
  const dist = mkdtempSync(path.join(tmpdir(), 'hh-previous-build-'));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'assets', 'index-NEW00000.js'), 'export const fresh=1;');
  writeFileSync(path.join(dist, 'assets', 'three-SAME2222.js'), 'the new build\'s own copy');
  return dist;
}
// Asynchronous on purpose: the pretend live site is served by this same process, and a synchronous child would stop it answering.
function run(dist, env) {
  return new Promise((resolve) => {
    const child = spawn('node', ['scripts/keep-previous-build-files.mjs'], {
      cwd: root,
      env: { ...process.env, WORKERS_CI_BRANCH: '', KEEP_PREVIOUS_BUILD_FILES: '', KEEP_PREVIOUS_BUILD_FILES_DIST: dist, KEEP_PREVIOUS_BUILD_FILES_ORIGIN: origin, ...env },
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => child.kill(), 120000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
}
const names = (dist) => readdirSync(path.join(dist, 'assets')).sort();
const read = (dist, name) => readFileSync(path.join(dist, 'assets', name), 'utf8');

// 1. A deploy.
const deployDist = freshDist();
const deploy = await run(deployDist, { WRANGLER_COMMAND: 'deploy' });
console.log(deploy.out.trim());
check(deploy.status === 0, `a deploy: the script exits 0 (${deploy.status})`);
check(JSON.stringify(names(deployDist)) === JSON.stringify([
  'assistant-handbook-OLD55555.js', 'confirmModal-OLD44444.js', 'index-NEW00000.js', 'index-OLD11111.js', 'index-OLD33333.css', 'index-OLDER777.js', 'previous-builds.json', 'three-SAME2222.js',
]), `dist/assets holds the new build, the live page's files with what they import, and the young file the last deploy carried (${names(deployDist).join(', ')})`);
check(read(deployDist, 'index-OLD11111.js') === OLD_MAIN, 'the old main script is the live site\'s bytes');
check(read(deployDist, 'three-SAME2222.js') === 'the new build\'s own copy', 'a file the new build made is not replaced by the live site\'s');
check(!asked.includes('/assets/three-SAME2222.js'), 'and is not even asked for');
check(!existsSync(path.join(deployDist, 'escape.js')) && !existsSync(path.join(deployDist, '..', 'escape.js')), 'a listed name with a path in it writes nothing anywhere');
const left = JSON.parse(read(deployDist, 'previous-builds.json')).files;
check(JSON.stringify(left.map((entry) => entry.name)) === JSON.stringify(['assistant-handbook-OLD55555.js', 'confirmModal-OLD44444.js', 'index-OLD11111.js', 'index-OLD33333.css', 'index-OLDER777.js']),
  `the list left for the next deploy names the five kept files (${left.map((entry) => entry.name).join(', ')})`);
check(left.find((entry) => entry.name === 'index-OLDER777.js')?.since === young, 'a file carried before keeps its first date, so it ages out a day after it was first carried');
check(/kept 5 files from earlier builds/.test(deploy.out), 'the build log says what was kept');

// 2. The live site cannot be reached: nothing is added and the deploy goes on.
const downDist = freshDist();
const down = await run(downDist, { WRANGLER_COMMAND: 'deploy', KEEP_PREVIOUS_BUILD_FILES_ORIGIN: 'http://127.0.0.1:9' });
console.log(down.out.trim());
check(down.status === 0, `the live site down: the script still exits 0 (${down.status})`);
check(JSON.stringify(names(downDist)) === JSON.stringify(['index-NEW00000.js', 'previous-builds.json', 'three-SAME2222.js']), `and adds no file (${names(downDist).join(', ')})`);
check(/could not be read/.test(down.out), 'and says so in the build log');

// 3. Not a deploy: a local server, a test run, another branch's build. Nothing is read, nothing is written.
for (const [label, env] of [['wrangler dev', { WRANGLER_COMMAND: 'dev' }], ['no wrangler command', { WRANGLER_COMMAND: '' }], ['another branch', { WRANGLER_COMMAND: 'deploy', WORKERS_CI_BRANCH: 'higglehaven3' }]]) {
  const dist = freshDist();
  const before = asked.length;
  const result = await run(dist, env);
  check(result.status === 0 && /skipped/.test(result.out), `${label}: skipped, exit 0 (${result.status}: ${result.out.trim()})`);
  check(asked.length === before, `${label}: the live site is not asked for anything`);
  check(JSON.stringify(names(dist)) === JSON.stringify(['index-NEW00000.js', 'three-SAME2222.js']), `${label}: dist/assets is untouched (${names(dist).join(', ')})`);
  rmSync(dist, { recursive: true, force: true });
}

rmSync(deployDist, { recursive: true, force: true });
rmSync(downDist, { recursive: true, force: true });
await new Promise((resolve) => server.close(resolve));
console.log(failures.length ? `FAIL: #6055 keep-previous-build-files (${failures.length} failed)` : 'PASS: #6055 a deploy carries the previous builds\' files, never fails for lack of them, and nothing else reads the live site');
process.exit(failures.length ? 1 : 0);
