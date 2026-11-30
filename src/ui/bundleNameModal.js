// #2761: replaces the native prompt()/confirm() pair this app's bundle
// flow was the last holdout still using (Save bundle's name prompt plus
// its own follow-up share confirm in src/main.js, and the bundle-tile
// rename prompt in src/catalog/picker.js). One small reusable modal
// covers both call sites -- the public/private choice (public selected by default, #3326) only shown for the Save
// Bundle case.
import { openModalA11y, closeModalA11y } from './modal.js';

const modalEl = document.getElementById('bundle-name-modal');
const titleEl = document.getElementById('bundle-name-modal-title');
const cancelBtn = document.getElementById('bundle-name-cancel-btn');
const inputEl = document.getElementById('bundle-name-input');
const shareLabelEl = document.getElementById('bundle-name-share-label');
const sharePublicEl = document.getElementById('bundle-name-share-public');
const sharePrivateEl = document.getElementById('bundle-name-share-private');
const saveBtn = document.getElementById('bundle-name-save-btn');
const fieldLabelEl = document.getElementById('bundle-name-field-label');

let resolvePrompt = null;

function close(result) {
  modalEl.classList.remove('visible');
  closeModalA11y(modalEl);
  const resolve = resolvePrompt;
  resolvePrompt = null;
  resolve?.(result);
}

function trySave() {
  const name = inputEl.value.trim();
  if (!name) return;
  close({ name, shared: shareLabelEl.hidden ? undefined : sharePublicEl.checked });
}

cancelBtn.addEventListener('click', () => close(null));
saveBtn.addEventListener('click', trySave);
inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    trySave();
  }
});

// Resolves to `{ name, shared }` (`shared` only set when `showShare` is
// true) on Save, or `null` on Cancel/Escape -- same "null means cancelled"
// shape the native prompt() this replaces returned.
// #4931: `fieldLabel` and `saveLabel` let a caller whose job is not "name a bundle" say what the field asks and what the
// button does (Add friend: "Send request", not "Save"); each call sets both, so one call's words never carry to the next.
export function promptBundleName({
  title, initialName = '', showShare = false, initialShared = true, fieldLabel = 'Name', saveLabel = 'Save',
} = {}) {
  return new Promise((resolve) => {
    resolvePrompt = resolve;
    titleEl.textContent = title;
    fieldLabelEl.textContent = fieldLabel;
    saveBtn.textContent = saveLabel;
    inputEl.value = initialName;
    shareLabelEl.hidden = !showShare;
    sharePublicEl.checked = initialShared;
    sharePrivateEl.checked = !initialShared;
    modalEl.classList.add('visible');
    openModalA11y(modalEl, () => close(null));
    inputEl.focus();
    inputEl.select();
  });
}
