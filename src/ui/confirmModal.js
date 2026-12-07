// #3278 (owner decision): a confirmation for a destructive action is its own
// in-app modal that takes focus, names the thing being removed, and offers a
// clear destructive button and a cancel. Never the browser's native confirm()
// (a suppressed one returns false at once and the action silently does
// nothing, #3249), and never an inline control that appears somewhere else on
// the page where it is easy to miss. One small reusable modal; call sites
// pass the title/message/button label.
//
// `onConfirm` (optional) runs the action while the modal is still open. If it
// throws, the error message is shown inside the modal, where the person just
// tapped, and the modal stays open so they can retry or cancel -- a refusal
// is never reported somewhere they are not looking. Resolves true once the
// action succeeded (or, with no onConfirm, once confirmed), false on
// cancel/Escape/X.
//
// `successMessage` (optional, #3889): said in the modal's own status line once
// the action succeeded, held for `successMs` so it is read where the person
// tapped, and then the modal closes by itself. It replaces a note that faded
// in over the world after the modal had gone.
//
// The modal opens stacked over whatever modal launched it (same shape as the
// Upload modal over the Seller modal, #2515), and openModalA11y/
// closeModalA11y track a single active modal, so `restoreModalEl` +
// `restoreCloseFn` re-arm that parent's focus trap and Escape on close.
import { openModalA11y, closeModalA11y } from './modal.js';

const modalEl = document.getElementById('confirm-modal');
const closeBtn = document.getElementById('confirm-modal-close-btn');
const titleEl = document.getElementById('confirm-modal-title');
const messageEl = document.getElementById('confirm-modal-message');
const noteEl = document.getElementById('confirm-modal-note');
const noteBeforeEl = document.getElementById('confirm-modal-note-before');
const noteLinkEl = document.getElementById('confirm-modal-note-link');
const noteAfterEl = document.getElementById('confirm-modal-note-after');
const statusEl = document.getElementById('confirm-modal-status');
const cancelBtn = document.getElementById('confirm-modal-cancel-btn');
const confirmBtn = document.getElementById('confirm-modal-confirm-btn');

let session = null;

function setBusy(busy) {
  confirmBtn.disabled = busy;
  cancelBtn.disabled = busy;
  closeBtn.disabled = busy;
}

function finish(result) {
  if (!session) return;
  const { resolve, restoreModalEl, restoreCloseFn, returnFocusEl } = session;
  session = null;
  modalEl.classList.remove('visible');
  closeModalA11y(modalEl);
  statusEl.textContent = '';
  setBusy(false);
  if (restoreModalEl?.classList.contains('visible')) {
    openModalA11y(restoreModalEl, restoreCloseFn);
  }
  if (returnFocusEl?.isConnected && returnFocusEl.offsetParent !== null) {
    returnFocusEl.focus({ preventScroll: true });
  }
  resolve(result);
}

function cancel() {
  if (session?.busy) return;
  finish(false);
}

async function confirm() {
  if (!session || session.busy) return;
  statusEl.textContent = '';
  if (!session.onConfirm) {
    finish(true);
    return;
  }
  session.busy = true;
  setBusy(true);
  try {
    await session.onConfirm();
  } catch (err) {
    if (!session) return;
    session.busy = false;
    setBusy(false);
    statusEl.textContent = err?.message || "That didn't work. Try again.";
    confirmBtn.focus({ preventScroll: true });
    return;
  }
  if (session?.successMessage) {
    // Keep the modal busy (no double submit, no early cancel) while the
    // confirmation is read, then close.
    statusEl.textContent = session.successMessage;
    const ms = session.successMs;
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (session) session.busy = false;
  finish(true);
}

closeBtn.addEventListener('click', cancel);
cancelBtn.addEventListener('click', cancel);
confirmBtn.addEventListener('click', confirm);
noteLinkEl.addEventListener('click', () => session?.noteOnLink?.());

// A panel opened from the note's link stands over this dialog and takes the focus trap and Escape with it; when it closes,
// this puts them back so the purchase being confirmed is not lost.
export function rearmConfirmModal() {
  if (session && modalEl.classList.contains('visible')) {
    openModalA11y(modalEl, cancel);
    cancelBtn.focus({ preventScroll: true });
  }
}

export function confirmDestructive({
  title,
  message,
  // A smaller line under the message with one link in it, e.g. { before: 'Refunds return 99% — see ', linkText: 'Return policy',
  // after: '.', onLink }. The link opens something in place; the dialog stays.
  note = null,
  confirmLabel = 'Delete',
  cancelLabel = 'Never mind',
  // 'danger' (red) for removals; 'primary' (brand green) for a plain
  // are-you-sure that isn't destructive, such as a purchase.
  variant = 'danger',
  onConfirm = null,
  restoreModalEl = null,
  restoreCloseFn = null,
  returnFocusEl = null,
  successMessage = null,
  successMs = 1600,
} = {}) {
  // A second request while one is open would orphan the first's promise:
  // resolve the earlier one as cancelled.
  if (session) finish(false);
  return new Promise((resolve) => {
    session = { resolve, noteOnLink: note?.onLink ?? null, onConfirm, restoreModalEl, restoreCloseFn, returnFocusEl, successMessage, successMs, busy: false };
    titleEl.textContent = title;
    messageEl.textContent = message;
    noteEl.hidden = !note;
    noteBeforeEl.textContent = note?.before ?? '';
    noteLinkEl.textContent = note?.linkText ?? '';
    noteAfterEl.textContent = note?.after ?? '';
    statusEl.textContent = '';
    cancelBtn.textContent = cancelLabel;
    confirmBtn.textContent = confirmLabel;
    confirmBtn.dataset.variant = variant;
    setBusy(false);
    modalEl.classList.add('visible');
    openModalA11y(modalEl, cancel);
    // Land on the safe choice, not the destructive one.
    cancelBtn.focus({ preventScroll: true });
  });
}
