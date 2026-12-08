#!/usr/bin/env node
// #5159: on a phone `100vh` is the tall viewport (it counts the part under the address bar and the system bar), so a
// panel capped at `calc(100vh - N)` runs below the visible screen and its last button cannot be scrolled into view (the
// seller set-up form's Next, on the owner's phone). Every full-height cap written in vh needs a dvh line right after it
// (a browser without dvh keeps the vh one). A desktop browser has no difference between the two units, so an e2e run
// cannot show the fault; this reads src/app.css instead. Run by `npm test` (pretest).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Not a panel's cap: the canvas fills the layout viewport on purpose.
const ALLOWED_OWNERS = new Set(['#app']);

// The lines of `css` (a stylesheet's text) that cap a height in vh with no dvh line right after.
export function vhCapsWithoutDvh(css) {
  const lines = css.split('\n');
  const missing = [];
  lines.forEach((line, i) => {
    const m = line.match(/^\s*(max-height|height|min-height):([^;]*);/);
    // Only the full-height forms, `calc(100vh - N)`: a share such as 80vh falls short of the screen on its own margin.
    if (!m || !/\b100vh\b/.test(m[2]) || /dvh|svh|lvh/.test(m[2])) return;
    const owner = lines.slice(0, i).reverse().find((l) => l.includes('{')) ?? '';
    if (ALLOWED_OWNERS.has(owner.trim().replace(/\s*\{.*$/, ''))) return;
    const next = lines.slice(i + 1, i + 4).find((l) => l.trim() && !l.trim().startsWith('/*') && !l.trim().startsWith('*'));
    if (!next || !new RegExp(`^\\s*${m[1]}:[^;]*dvh`).test(next)) missing.push(`src/app.css:${i + 1}: ${line.trim()}`);
  });
  return missing;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const missing = vhCapsWithoutDvh(readFileSync(path.join(root, 'src/app.css'), 'utf8'));
  if (missing.length) {
    console.error('A height cap in vh has no dvh line after it (#5159): on a phone 100vh is taller than what is visible.');
    for (const line of missing) console.error(`  ${line}`);
    console.error('Add the same property in dvh on the next line.');
    process.exit(1);
  }
  console.log('viewport units: every vh height cap has a dvh line');
}
