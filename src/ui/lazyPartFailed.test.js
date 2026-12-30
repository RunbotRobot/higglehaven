import { describe, expect, it } from 'vitest';
import { LAZY_PART_MESSAGE, LAZY_PART_RELOAD_LABEL, LAZY_PART_TITLE, watchLazyParts } from './lazyPartFailed.js';

function setUp() {
  const listeners = {};
  const win = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  const notices = [];
  let reloads = 0;
  const showNotice = (options) => new Promise((resolve, reject) => { notices.push({ options, resolve, reject }); });
  watchLazyParts({ win, showNotice, reload: () => { reloads += 1; } });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { fail: () => listeners['vite:preloadError'](), notices, reloads: () => reloads, settle };
}

describe('a part that could not be fetched (#6055)', () => {
  it('is said in one notice that offers a reload', async () => {
    const page = setUp();
    page.fail();
    await page.settle();
    expect(page.notices).toHaveLength(1);
    expect(page.notices[0].options).toEqual({ title: LAZY_PART_TITLE, message: LAZY_PART_MESSAGE, okLabel: LAZY_PART_RELOAD_LABEL });
    expect(page.reloads()).toBe(0); // nothing happens until the person chooses
  });

  it('reloads only when the person chooses Reload', async () => {
    const page = setUp();
    page.fail();
    await page.settle();
    page.notices[0].resolve(true);
    await page.settle();
    expect(page.reloads()).toBe(1);

    const other = setUp();
    other.fail();
    await other.settle();
    other.notices[0].resolve(false); // closed with the corner button or Escape
    await other.settle();
    expect(other.reloads()).toBe(0);
    other.fail();
    await other.settle();
    other.notices[1].resolve(undefined); // an older notice that resolves with nothing never reloads either
    await other.settle();
    expect(other.reloads()).toBe(0);
  });

  it('shows one notice for the several failures one part announces, and a new one for a later try', async () => {
    const page = setUp();
    page.fail();
    page.fail();
    page.fail();
    await page.settle();
    expect(page.notices).toHaveLength(1);
    page.notices[0].resolve(false);
    await page.settle();
    page.fail(); // the person taps again: it is said again, never silently nothing
    await page.settle();
    expect(page.notices).toHaveLength(2);
  });

  it('is not stuck if the notice itself fails', async () => {
    const page = setUp();
    page.fail();
    await page.settle();
    page.notices[0].reject(new Error('no dialog'));
    await page.settle();
    page.fail();
    await page.settle();
    expect(page.notices).toHaveLength(2);
    expect(page.reloads()).toBe(0);
  });

  it('says it in plain words, with no file name or internal term', () => {
    expect(LAZY_PART_MESSAGE).not.toMatch(/chunk|module|bundle|import|404|asset|\.js/i);
    expect(LAZY_PART_TITLE).not.toMatch(/error|failed/i);
  });
});
