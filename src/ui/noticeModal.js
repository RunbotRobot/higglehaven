// #3249: an in-app notice for an outcome the person has to be able to read,
// select and copy -- the replacement for window.alert() where the message
// matters (a purchase result, a refusal). A browser can suppress alert() and
// drop it without a trace, which for "Purchase complete" would also lose the
// one-time delivery-confirm link (the server stores only its hash). Unlike a
// toast, it stays until the person closes it (#3303: an error or refusal is
// never timed out), its text is selectable, and `copyText` (a link, an error
// to send on) sits in a read-only field the person selects from themselves
// (#3303 as amended: copying is the platform's own selection, never a Copy
// button).
import { ADULT_GATE_MESSAGE } from '../errorCopy.js';
import { openModalA11y, closeModalA11y } from './modal.js';

const modalEl = document.getElementById('notice-modal');
const titleEl = document.getElementById('notice-modal-title');
const messageEl = document.getElementById('notice-modal-message');
const copyRowEl = document.getElementById('notice-modal-copy-row');
const copyFieldEl = document.getElementById('notice-modal-copy-field');
const closeBtn = document.getElementById('notice-modal-close-btn');
const okBtn = document.getElementById('notice-modal-ok-btn');

let session = null;

// `choseOk` is true only for the notice's own button; the corner button and Escape close it without choosing.
function finish(choseOk) {
  if (!session) return;
  const { resolve, returnFocusEl, restoreModalEl, restoreCloseFn } = session;
  session = null;
  modalEl.classList.remove('visible');
  closeModalA11y(modalEl);
  // Opened over another modal (the bundle picker): hand focus trapping and
  // Escape back to it, the way confirmModal.js does.
  if (restoreModalEl?.classList.contains('visible')) {
    openModalA11y(restoreModalEl, restoreCloseFn);
  }
  if (returnFocusEl?.isConnected && returnFocusEl.offsetParent !== null) {
    returnFocusEl.focus({ preventScroll: true });
  }
  resolve(choseOk === true);
}

closeBtn.addEventListener('click', () => finish(false));
okBtn.addEventListener('click', () => finish(true));

function present({
  title, message, copyText = null, okLabel = 'OK', returnFocusEl = null, restoreModalEl = null, restoreCloseFn = null,
}) {
  return new Promise((resolve) => {
    session = { resolve, returnFocusEl, restoreModalEl, restoreCloseFn };
    titleEl.textContent = title;
    messageEl.textContent = message;
    copyRowEl.hidden = !copyText;
    copyFieldEl.value = copyText || '';
    okBtn.textContent = okLabel;
    modalEl.classList.add('visible');
    openModalA11y(modalEl, finish);
    okBtn.focus({ preventScroll: true });
  });
}

// Notices queue, one at a time, like the alert() calls they replace: a second
// one raised while the first is open waits its turn instead of replacing it
// (several Build sync failures can land together, and each must be read).
let queue = Promise.resolve();

// Resolves once the person closes it: true when they pressed its button (`okLabel`), false when they closed it with
// the corner button or Escape, for the one notice whose button does something (#6055: Reload). `copyText` (optional)
// is shown in a read-only, selectable field.
export function showNotice(options = {}) {
  // #5180: the adult gate's refusal is answered by the card-or-ID step itself; a notice repeating it over the step is noise.
  if (options.message === ADULT_GATE_MESSAGE) return Promise.resolve();
  const shown = queue.then(() => present(options));
  queue = shown.catch(() => {});
  return shown;
}

// E2E hook, same idea as window.__openProductReviewModal.
window.__showNotice = showNotice;
