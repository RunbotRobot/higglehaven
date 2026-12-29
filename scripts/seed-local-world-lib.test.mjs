import { describe, it, expect } from 'vitest';
import liveSiteSource from './live-site.mjs?raw';
import { checkLocalUrl, parseSeedArgs, runLocalSql, SEED_ACCOUNTS, SEED_PASSWORD } from './seed-local-world-lib.mjs';

// What `wrangler d1 execute --local --json` leaves on a failed run: exit 1, the database's words as JSON on stdout.
function wranglerRefusal(text) {
  return Object.assign(new Error('Command failed: npx wrangler d1 execute'), { stdout: `\n{\n  "error": {\n    "text": "${text}"\n  }\n}\n`, stderr: 'WARNING Proxy environment variables detected.\n' });
}

describe('seed-local-world direct writes to the local database', () => {
  it('returns the rows of a statement that is let in', () => {
    expect(runLocalSql('SELECT 1 AS x', { exec: () => '[{"results":[{"x":1}],"success":true}]', wait: () => {} })).toEqual([{ x: 1 }]);
    expect(runLocalSql('UPDATE t SET a = 1', { exec: () => '[{"success":true}]', wait: () => {} })).toEqual([]);
  });

  it('runs a statement again when the dev server held the database, waiting longer each time', () => {
    const waits = [];
    let calls = 0;
    const exec = () => {
      calls += 1;
      if (calls === 1) throw wranglerRefusal('database is locked: SQLITE_BUSY');
      if (calls === 2) throw wranglerRefusal('database is locked: SQLITE_BUSY (extended: SQLITE_BUSY_SNAPSHOT)');
      return '[{"results":[],"success":true}]';
    };
    expect(runLocalSql('INSERT INTO t VALUES (1)', { exec, wait: (ms) => waits.push(ms) })).toEqual([]);
    expect(calls).toBe(3);
    expect(waits).toEqual([200, 400]);
  });

  it('gives up on a database that stays locked, and says so with the statement', () => {
    let calls = 0;
    const exec = () => { calls += 1; throw wranglerRefusal('database is locked: SQLITE_BUSY'); };
    expect(() => runLocalSql('INSERT INTO t VALUES (1)', { exec, wait: () => {}, attempts: 3 }))
      .toThrow(/failed after 3 tries: database is locked: SQLITE_BUSY\nINSERT INTO t VALUES \(1\)/);
    expect(calls).toBe(3);
  });

  it('does not run a statement again for any other failure, and says the database\'s own reason', () => {
    let calls = 0;
    const exec = () => { calls += 1; throw wranglerRefusal('UNIQUE constraint failed: purchases.purchase_id: SQLITE_CONSTRAINT'); };
    expect(() => runLocalSql('INSERT INTO purchases VALUES (1)', { exec, wait: () => { throw new Error('must not wait'); } }))
      .toThrow(/failed after 1 try: UNIQUE constraint failed: purchases\.purchase_id/);
    expect(calls).toBe(1);
  });
});

// #3930: the seed is local only, and says so before it sends a single request.
describe('seed-local-world arguments', () => {
  it('defaults to the local wrangler dev address', () => {
    expect(parseSeedArgs([]).url).toBe('http://127.0.0.1:8787');
  });

  it('takes a local --url', () => {
    expect(parseSeedArgs(['--url', 'http://localhost:9000']).url).toBe('http://localhost:9000');
    expect(parseSeedArgs(['--url', 'http://127.0.0.1:8788/']).url).toBe('http://127.0.0.1:8788');
  });

  it('refuses any address that is not this machine, including look-alikes', () => {
    expect(() => checkLocalUrl('https://higglehaven.com')).toThrow(/refusing higglehaven\.com/);
    expect(() => checkLocalUrl('http://127.0.0.1.evil.example')).toThrow(/refusing/);
    expect(() => checkLocalUrl('http://localhost.evil.example:8787')).toThrow(/refusing/);
    expect(() => checkLocalUrl('http://example.com@127.0.0.1:8787@evil.example')).toThrow();
    expect(() => parseSeedArgs(['--url', 'https://higglehaven.com'])).toThrow(/refusing/);
  });

  it('refuses --remote and anything it does not know', () => {
    expect(() => parseSeedArgs(['--remote'])).toThrow(/--remote is refused/);
    expect(() => parseSeedArgs(['--wat'])).toThrow(/unknown argument/);
  });

  it('uses the names and password scripts/live-site.mjs signs a local account in with', () => {
    expect(SEED_ACCOUNTS).toEqual(['looker', 'neighbor']);
    expect(SEED_PASSWORD).toBe('live-site-local-password-123');
    // The two must not drift, or `--login local --name looker` would sign in to a different account.
    expect(liveSiteSource).toContain(`const password = '${SEED_PASSWORD}';`);
    expect(liveSiteSource).toContain("const email = `${name}@e2e.test`;"); // #3944 made the local login take the account name as an argument
  });
});
