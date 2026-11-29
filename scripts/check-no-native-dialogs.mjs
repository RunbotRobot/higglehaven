#!/usr/bin/env node
// #4758: the owner ruled (#3278, #3249, #3359) that a confirmation, notice or question is an in-app modal, never the
// browser's own alert()/confirm()/prompt(): a browser that suppresses native dialogs answers them at once with "cancel", so the
// action silently does nothing, and the text cannot be selected or copied. Every call was replaced; this runs as `pretest`
// so a new one fails loudly instead of quietly returning. There is no allow list.
//
// Flagged, in code (comments are ignored): window.alert/confirm/prompt( ; a bare alert( or prompt( ; and a bare confirm( unless
// the same file declares its own `confirm` (a function or a parameter, as the pay attempt's injected one is).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const declaresConfirm = (code) => /\b(?:function|const|let|var)\s+confirm\b|[{,(]\s*confirm\s*[,}=)]/.test(code);

// Returns [{ line, call }] for each native dialog call in one file's text.
export function findNativeDialogs(text) {
  const code = stripComments(text);
  const own = declaresConfirm(code);
  const found = [];
  const pattern = /(^|[^\w$.])(window\s*\.\s*)?(alert|confirm|prompt)\s*\(/g;
  let match;
  while ((match = pattern.exec(code)) !== null) {
    const [, , windowPrefix, name] = match;
    if (name === 'confirm' && !windowPrefix && own) continue;
    if (!windowPrefix && /(?:function|async)\s*$/.test(code.slice(0, match.index + match[1].length))) continue;
    found.push({ line: code.slice(0, match.index + match[1].length).split('\n').length, call: `${windowPrefix ? 'window.' : ''}${name}(` });
  }
  return found;
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(js|mjs|html)$/.test(name) && !/\.test\.(js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

function main() {
  const files = [join(repoRoot, 'index.html')];
  for (const dir of ['src', 'public']) walk(join(repoRoot, dir), files);
  const problems = [];
  for (const file of files) {
    for (const f of findNativeDialogs(readFileSync(file, 'utf8'))) problems.push(`${relative(repoRoot, file)}:${f.line}: ${f.call}`);
  }
  if (problems.length) {
    console.error('A native browser dialog was called (use the in-app modal: src/ui/confirmModal.js, noticeModal.js, textNoteModal.js; #4758):');
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
