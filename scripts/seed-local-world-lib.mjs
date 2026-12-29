// #3930: the pure parts of scripts/seed-local-world.mjs (what it refuses and what it is called with),
// kept apart so a unit test can read them without the script's own file and network access.
export const SEED_PASSWORD = 'live-site-local-password-123'; // the one live-site.mjs signs local accounts up with
export const SEED_ACCOUNTS = ['looker', 'neighbor'];

// Only this machine. The check is on the host actually dialled, so a look-alike name cannot pass.
export function checkLocalUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(`seed-local-world: "${raw}" is not a URL`); }
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error(`seed-local-world: refusing ${url.hostname}: this seeds a local wrangler dev only, never a deployed site`);
  }
  return url.origin;
}

export function parseSeedArgs(argv) {
  const options = { url: 'http://127.0.0.1:8787' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--remote') throw new Error('seed-local-world: --remote is refused; this seeds a local wrangler dev only');
    if (arg === '--url') { options.url = argv[i + 1]; i += 1; } else throw new Error(`seed-local-world: unknown argument ${arg}`);
  }
  options.url = checkLocalUrl(options.url);
  return options;
}

// One direct write to this machine's own D1, run until it is let in. The dev server writes to the same database file
// when it likes (work it finishes after answering a request), and SQLite lets one writer in at a time: a statement
// that arrives meanwhile is refused whole with "database is locked" and nothing of it is written, so running it again
// is safe. e2e/helpers.mjs's localD1 has always done this; the seed did not, and threw the reason away, so one seed in
// three died in a walk with only "Command failed" to read (#5975's stability run). `exec` runs wrangler and returns
// what it printed, or throws with `stdout` and `stderr` on it, the way execFileSync does; `wait` pauses for ms.
const LOCAL_D1_LOCKED = /SQLITE_BUSY|database is locked/i;
export function runLocalSql(statement, { exec, wait, attempts = 8 }) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return JSON.parse(exec(statement))[0]?.results ?? [];
    } catch (error) {
      const said = `${error.stdout || ''}${error.stderr || ''}`;
      if (attempt < attempts && LOCAL_D1_LOCKED.test(said)) { wait(200 * attempt); continue; }
      // wrangler prints the database's own words as JSON on stdout; a failure that is not the lock is said with them.
      const reason = said.match(/"text":\s*"([^"]*)"/)?.[1] || said.trim().split('\n').pop() || error.message;
      throw new Error(`seed-local-world: a direct write to the local database failed after ${attempt} ${attempt === 1 ? 'try' : 'tries'}: ${reason}\n${statement}`);
    }
  }
}
