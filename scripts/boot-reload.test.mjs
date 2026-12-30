// #6055: the head script (public/viewport-refresh.js) notices a build file failing to load while the page opens, says
// so, and asks for the page again by itself, at most twice; then one sentence with Try again. It is a classic script
// with no exports, so each case sets the few globals it reads, evaluates a fresh copy (a distinct query makes a fresh
// module), and drives the listener it registered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';

let handlers;
let appended;
let reloads;
let store;
let storageRefuses;

function element(tag) {
  return {
    tagName: tag.toUpperCase(), style: {}, children: [], listeners: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  handlers = []; appended = []; reloads = 0; store = new Map(); storageRefuses = false;
  globalThis.window = { addEventListener: (type, fn, capture) => { if (type === 'error' && capture === true) handlers.push(fn); } };
  globalThis.document = {
    readyState: 'loading',
    querySelector: () => null,
    createElement: element,
    addEventListener: () => {},
    body: { appendChild: (child) => appended.push(child) },
  };
  globalThis.location = { href: 'https://higglehaven.example/', origin: 'https://higglehaven.example', reload: () => { reloads += 1; } };
  globalThis.sessionStorage = {
    getItem: (key) => { if (storageRefuses) throw new Error('refused'); return store.has(key) ? store.get(key) : null; },
    setItem: (key, value) => { if (storageRefuses) throw new Error('refused'); store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
});
afterEach(() => {
  vi.useRealTimers();
  for (const name of ['window', 'document', 'location', 'sessionStorage']) delete globalThis[name];
});

const failed = (tag, url) => ({ target: { tagName: tag, [tag === 'SCRIPT' ? 'src' : 'href']: url } });
const notice = () => appended[appended.length - 1];
const sentence = () => notice()?.children[0]?.textContent;
const retryButton = () => notice()?.children.find((child) => child.tagName === 'BUTTON');

describe('the page that opens just after a deploy (#6055)', () => {
  it('says so and asks for itself again when its main script is gone, without a button', async () => {
    await import('../public/viewport-refresh.js?boot=first');
    expect(handlers).toHaveLength(1);
    handlers[0](failed('SCRIPT', 'https://higglehaven.example/assets/index-OLD.js'));
    expect(sentence()).toBe('higglehaven was updated a moment ago. Getting the new version.');
    expect(retryButton()).toBeUndefined();
    expect(reloads).toBe(0);
    vi.advanceTimersByTime(3999);
    expect(reloads).toBe(0);
    vi.advanceTimersByTime(1);
    expect(reloads).toBe(1);
    // A second build file failing in the same open (the stylesheet, a preload) changes nothing.
    handlers[0](failed('LINK', 'https://higglehaven.example/assets/index-OLD.css'));
    expect(appended).toHaveLength(1);
    vi.advanceTimersByTime(60000);
    expect(reloads).toBe(1);
  });

  it('waits longer the second time, and the third time stops and offers Try again', async () => {
    store.set('higglehaven.bootReload', JSON.stringify({ count: 1, at: Date.now() }));
    await import('../public/viewport-refresh.js?boot=second');
    handlers[0](failed('LINK', 'https://higglehaven.example/assets/index-OLD.css'));
    vi.advanceTimersByTime(11999);
    expect(reloads).toBe(0);
    vi.advanceTimersByTime(1);
    expect(reloads).toBe(1);
    expect(JSON.parse(store.get('higglehaven.bootReload')).count).toBe(2);

    appended = []; handlers = [];
    await import('../public/viewport-refresh.js?boot=third');
    handlers[0](failed('SCRIPT', 'https://higglehaven.example/assets/index-OLD.js'));
    expect(sentence()).toBe('higglehaven was updated a moment ago, and this page could not get the new version. Try again in a minute.');
    vi.advanceTimersByTime(600000);
    expect(reloads).toBe(1); // nothing by itself any more
    retryButton().listeners.click();
    expect(reloads).toBe(2);
    expect(store.has('higglehaven.bootReload')).toBe(false); // Try again starts the count afresh
  });

  it('forgets reloads made more than two minutes ago', async () => {
    store.set('higglehaven.bootReload', JSON.stringify({ count: 2, at: Date.now() - 121000 }));
    await import('../public/viewport-refresh.js?boot=old');
    handlers[0](failed('SCRIPT', 'https://higglehaven.example/assets/index-OLD.js'));
    expect(retryButton()).toBeUndefined();
    vi.advanceTimersByTime(4000);
    expect(reloads).toBe(1);
  });

  it('never reloads by itself in a tab that cannot keep count', async () => {
    storageRefuses = true;
    await import('../public/viewport-refresh.js?boot=nostore');
    handlers[0](failed('SCRIPT', 'https://higglehaven.example/assets/index-OLD.js'));
    expect(retryButton()).toBeDefined();
    vi.advanceTimersByTime(600000);
    expect(reloads).toBe(0);
  });

  it('leaves everything else alone: a picture, another site\'s script, a script error, and anything after the page has loaded', async () => {
    await import('../public/viewport-refresh.js?boot=others');
    handlers[0](failed('IMG', 'https://higglehaven.example/assets/picture.png'));
    handlers[0](failed('SCRIPT', 'https://js.stripe.example/assets/v3.js'));
    handlers[0](failed('SCRIPT', 'https://higglehaven.example/bud-switch.js'));
    handlers[0]({ target: globalThis.window, message: 'a script threw' });
    globalThis.document.readyState = 'complete';
    handlers[0](failed('LINK', 'https://higglehaven.example/assets/orderThread-OLD.js')); // a part asked for later, in an open tab
    vi.advanceTimersByTime(600000);
    expect(appended).toHaveLength(0);
    expect(reloads).toBe(0);
  });

  it('runs before the page asks for any build file', () => {
    const guard = indexHtml.indexOf('<script src="/viewport-refresh.js"></script>');
    const firstModule = indexHtml.indexOf('<script type="module"');
    const firstStylesheet = indexHtml.indexOf('rel="stylesheet"');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(firstModule);
    if (firstStylesheet !== -1) expect(guard).toBeLessThan(firstStylesheet);
  });
});
