// #3359: the in-app replacement for the window.prompt() the nearby-chat and
// voice report flows used to collect an optional reason. A browser that
// suppresses native dialogs answers prompt() with "cancel", so a person could
// not report anyone at all. Same Promise shape as promptBundleName: resolves
// to { reason } on Report (reason is "" when left blank) or null on
// Cancel/Escape/close, and a cancelled modal submits nothing.
import { openModalA11y, closeModalA11y } from './modal.js';

const modalEl = document.getElementById('report-reason-modal');
const titleEl = document.getElementById('report-reason-modal-title');
const closeBtn = document.getElementById('report-reason-cancel-btn');
const inputEl = document.getElementById('report-reason-input');
const submitBtn = document.getElementById('report-reason-submit-btn');
const choicesEl = document.getElementById('report-reason-choices');

let resolvePrompt = null;

function close(result) {
  modalEl.classList.remove('visible');
  closeModalA11y(modalEl);
  const resolve = resolvePrompt;
  resolvePrompt = null;
  resolve?.(result);
}

closeBtn.addEventListener('click', () => close(null));
submitBtn.addEventListener('click', () => {
  const chosen = choicesEl.hidden ? null : choicesEl.querySelector('input[name="report-reason-choice"]:checked');
  if (!choicesEl.hidden && !chosen) { choicesEl.querySelector('input')?.focus(); return; } // one has to be picked first (the radios say which)
  close({ reason: inputEl.value.trim(), choice: chosen ? chosen.value : null });
});

// #4767: `choices` ([{ id, label }]) adds a list of radios to pick which thing is being reported (a review among
// several on a product); none starts chosen, and Report waits for one. The answer then carries `choice` (the id).
export function promptReportReason({ title, choices = null }) {
  if (resolvePrompt) close(null);
  return new Promise((resolve) => {
    resolvePrompt = resolve;
    titleEl.textContent = title;
    inputEl.value = '';
    choicesEl.querySelectorAll('label').forEach((el) => el.remove());
    choicesEl.hidden = !choices?.length;
    for (const choice of choices || []) {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'report-reason-choice';
      radio.value = choice.id;
      label.append(radio, ` ${choice.label}`);
      choicesEl.append(label);
    }
    modalEl.classList.add('visible');
    openModalA11y(modalEl, () => close(null));
    inputEl.focus({ preventScroll: true });
  });
}
