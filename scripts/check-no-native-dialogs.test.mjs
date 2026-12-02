import { describe, expect, it } from 'vitest';
import { findNativeDialogs } from './check-no-native-dialogs.mjs';

// #4758: only the pure part is tested here; main() reads the real files and runs as `pretest`.
describe('findNativeDialogs (#4758)', () => {
  it('flags window.-prefixed and bare alert, prompt and confirm', () => {
    const found = findNativeDialogs("window.alert('x');\nconst n = prompt('name');\nif (window.confirm('sure?')) go();\nconfirm('ok')");
    expect(found.map((f) => [f.line, f.call])).toEqual([[1, 'window.alert('], [2, 'prompt('], [3, 'window.confirm('], [4, 'confirm(']]);
  });

  it('ignores comments, other words ending in the name, and member calls', () => {
    expect(findNativeDialogs("// window.alert('x')\n/* prompt('y') */\nmodal.confirm(1); reconfirm(2); showAlert('z'); x.prompt(3);")).toEqual([]);
  });

  it('lets a file that declares its own confirm call it, but never window.confirm', () => {
    expect(findNativeDialogs('async function confirm() {}\nawait confirm();')).toEqual([]);
    expect(findNativeDialogs('export async function run({ confirm, finalize }) { await confirm(); }')).toEqual([]);
    expect(findNativeDialogs('async function confirm() {}\nwindow.confirm("x")')).toHaveLength(1);
  });

  it('does not treat a declaration as a call of alert or prompt', () => {
    expect(findNativeDialogs('function alert(m) {}')).toEqual([]);
  });
});
