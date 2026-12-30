// #6055 (part 2): a few parts of the app are fetched the first time they are needed (the Help manuals, the confirmation
// dialog, the order messages). When one cannot be fetched (the connection dropped, or the tab has been open across more
// than a day of deploys and the file is no longer served), the tap used to do nothing and only the console said why.
// A refusal is never silent: the person is told in one plain notice, with a reload offered and never forced, because a
// reload in the middle of Build or a payment is theirs to choose.
//
// Every lazily loaded part goes through the build's own loader, which announces a failure on the window as
// `vite:preloadError` before the caller sees it. One notice at a time: a single failed part can announce itself more
// than once (each file it needs, then the part itself), and those arrive together while the notice is open.
//
// Imports nothing, so it runs in the unit-test pool; src/main.js hands it the notice and the reload.

export const LAZY_PART_TITLE = 'This part did not load';
export const LAZY_PART_MESSAGE = 'higglehaven may have been updated since you opened it, or the connection dropped. Reload to get the latest version. If you are in the middle of something, close this and reload when you are ready.';
export const LAZY_PART_RELOAD_LABEL = 'Reload';

// `showNotice` resolves true when the person chose the notice's button, anything else when they closed it.
export function watchLazyParts({ win, showNotice, reload }) {
  let open = false;
  const onFailure = () => {
    if (open) return;
    open = true;
    Promise.resolve()
      .then(() => showNotice({ title: LAZY_PART_TITLE, message: LAZY_PART_MESSAGE, okLabel: LAZY_PART_RELOAD_LABEL }))
      .then((chose) => { open = false; if (chose === true) reload(); }, () => { open = false; });
  };
  win.addEventListener('vite:preloadError', onFailure);
  return onFailure;
}
