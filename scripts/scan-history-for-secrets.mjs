// #5290 (history scan for secrets): scans every line ever ADDED anywhere in git history for secret-shaped strings and prints, per
// match, only the pattern's name, the commit, the file and the line number (and the match's length). It never prints a matched
// value, so its output is safe to paste on an issue.
//   node scripts/scan-history-for-secrets.mjs            (needs full history: git fetch --unshallow)
// Matches on the first run (2026-12-25, 4,153 commits) were all test fixtures, documented local values and the NAMES of
// environment variables; read each hit's line (masked) before deciding anything, and never paste a value into a comment.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { scanLine } from './secret-patterns-lib.mjs';

async function main() {
  const git = spawn('git', ['log', '--all', '-p', '-U0', '--no-color', '--no-renames', '--format=@@C %H', '--diff-filter=AMR'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let commit = ''; let file = ''; let lineNo = 0; const totals = {};
  for await (const line of createInterface({ input: git.stdout, crlfDelay: Infinity })) {
    if (line.startsWith('@@C ')) { commit = line.slice(4).trim(); continue; }
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : line.slice(4); continue; }
    if (line.startsWith('@@ ')) { const m = /\+(\d+)/.exec(line); lineNo = m ? Number(m[1]) - 1 : 0; continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    lineNo += 1;
    for (const hit of scanLine(line.slice(1))) {
      totals[hit.name] = (totals[hit.name] ?? 0) + 1;
      console.log(`${hit.name}\t${commit.slice(0, 10)}\t${file}\t${lineNo}\tlen=${hit.length}`);
    }
  }
  console.error('## totals', JSON.stringify(totals));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
