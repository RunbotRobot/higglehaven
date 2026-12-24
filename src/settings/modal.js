// #2565 (leaf of #2504/#2500's src/main.js module split, see #2503's design
// comment for the full dependency map): the Settings modal's chrome (DOM
// refs, tab dispatcher, open/close) plus the General tab now live here,
// extracted wholesale from src/main.js. Per the owner's Option A decision
// (2026-10-28, posted on #2565): each per-mode section is owned by its own
// feature module -- renderShopSettingsSection (src/shop/mode.js),
// renderBuildSettingsSection (src/build/scene.js), renderSellSettingsSection
// (src/sell/mode.js) -- and renderSettingsSection below just calls into
// each rather than reaching into their state directly. This module stays a
// thin chrome shell.
//
// renderIdentityField is a generic helper (kind/fetchProfile/renameProfile/
// deleteProfile/deleteWarning/onDeleted/onRenamed) shared by both Build's
// renderBuilderIdentityField and Sell's renderSellerIdentityField -- lives
// here (it reads/writes justDeletedIdentityKind and calls renderSettingsSection
// on delete, both chrome-owned) and is exported for those two modules to
// import.
//
// settingsRenderToken is read (never written) by every per-mode section
// below General's own helpers -- exported as a live `let` binding, same
// shape world/state.js's own builderId/currentLandletId already establish
// for cross-module state only one module ever writes.
//
// trimUnitLabelEls stays declared in main.js (it also needs an independent,
// Settings-unrelated initial paint there at load) -- exported, imported
// back here for refreshUnitDisplays' own repaint.
import { mountLegalLinks } from '../ui/legalLinks.js';
import { firstBlankFieldMessage, plainPayoutMessage } from '../payoutFormText.js';
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { promptBundleName } from '../ui/bundleNameModal.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { openFeedbackModal } from '../feedback/submitFeedbackUI.js';
import { getUnits, setUnits, unitSuffix } from '../settings.js';
import { loadingTipsEnabled, setLoadingTipsEnabled } from '../ui/loadingTipPrefs.js';
import { currentMode } from '../world/state.js';
import { currentAuthUser, setCurrentAuthUser } from '../account/auth.js';
import { saveLoadingTipsPreference, fetchMyTaxEducation, fetchNotificationPreferences, updateNotificationPreferences, submitTaxIdForm, fetchTaxSummary } from '../api.js';
import {
  updateTrimLengthInput, measurePointA, measurePointB, updateMeasureResultText,
} from '../build/scene.js';
import { sellerModalEl, renderActiveSellerView } from '../sell/mode.js';
import { trimUnitLabelEls } from '../main.js';
import { renderShopSettingsSection } from '../shop/mode.js';
import { renderAddressesField } from './addressesField.js';
import { renderBuildSettingsSection, resetBuildSettingsFolds } from '../build/scene.js';
import { dateText } from '../dateText.js';

// Settings: local, per-device display preferences — nothing here is ever
// sent to the server (see settings.js). Four sections exist as fixed tabs
// per the product ask even though only General/Units has a real setting
// today; Shop/Build/Sell show a placeholder rather than inventing controls
// nobody asked for yet.
const settingsModalEl = document.getElementById('settings-modal');
const settingsTabsEl = document.getElementById('settings-tabs');
export const settingsSectionEl = document.getElementById('settings-section');
// #3652: where the account and tax fields of the General tab are mounted (a closed disclosure).
let accountFoldEl = null;
const accountHost = () => accountFoldEl || settingsSectionEl;
const settingsBtn = document.getElementById('settings-btn');
const settingsCloseBtn = document.getElementById('settings-close-btn');

let activeSettingsTab = 'general';

// #1124: set right before renderSettingsSection() redraws the tab a
// Delete account click just fired from, so the freshly re-rendered
// identity field (renderIdentityField below) can still show its own
// "Deleted" confirmation even though the DOM node that would have shown
// it got torn down along with everything else in the tab. Consumed
// (cleared) by the one renderIdentityField call whose kind matches, so a
// later, unrelated render never picks it up.
let justDeletedIdentityKind = null;

// #905: renderLandCapField/renderRedeemHigglesField/renderAuctionSection
// each await ensureBuilderIdentity() (a real network round-trip whenever
// Settings was opened from Shop mode before Build mode ever established
// builderId) before appending their own content to settingsSectionEl —
// but switching tabs (or reopening the modal) is synchronous and
// unconditional, so a tab switch mid-await let a since-superseded call's
// financially-relevant controls (Redeem Higgles, Start Auction) land on
// whatever tab is now showing. Bumped once per renderSettingsSection()
// call (covers both a tab click and a modal reopen, since both call it);
// same generation-counter idiom notificationsLoadToken/landletRenderToken
// already use elsewhere for the identical shape of race. Exported as a
// live binding — every per-mode section's own render function (Build/Sell,
// plus this module's own General-tab helpers) reads it, never writes it.
export let settingsRenderToken = 0;

// Called whenever the Units preference changes, so every on-screen length
// reflects it immediately rather than only after the next selection change
// or modal reopen.
function refreshUnitDisplays() {
  for (const el of trimUnitLabelEls) el.textContent = unitSuffix();
  updateTrimLengthInput();
  // #1939: the Measure tool's own live readout is unit-dependent (formatLength)
  // but was never covered here, unlike its sibling updateTrimLengthInput().
  if (measurePointA && measurePointB) updateMeasureResultText();
  if (sellerModalEl.classList.contains('visible')) renderActiveSellerView();
}

export function renderSettingsSection() {
  settingsRenderToken += 1;
  settingsSectionEl.innerHTML = '';
  accountFoldEl = null;
  for (const btn of settingsTabsEl.querySelectorAll('.settings-tab-btn')) {
    btn.classList.toggle('active', btn.dataset.section === activeSettingsTab);
    btn.setAttribute('aria-pressed', String(btn.dataset.section === activeSettingsTab));
  }

  if (activeSettingsTab === 'general') {
    renderGeneralSettingsSection();
    return;
  }
  if (activeSettingsTab === 'shop') {
    renderShopSettingsSection();
    return;
  }
  if (activeSettingsTab === 'build') {
    renderBuildSettingsSection();
    return;
  }

  const note = document.createElement('div');
  note.className = 'settings-empty-note';
  note.textContent = 'Nothing to configure here yet.';
  settingsSectionEl.appendChild(note);
}

// Shown in Settings' General tab rather than an always-on-screen HUD
// overlay — decluttering the main view, now that it's the only way to
// read/copy exactly which commit is deployed.
const BUILD_INFO_TEXT = `build ${__BUILD_COMMIT__} · ${__BUILD_TIME__}`;

function renderGeneralSettingsSection() {
  const field = document.createElement('div');
  field.className = 'settings-field';
  const fieldLabel = document.createElement('span');
  fieldLabel.textContent = 'Units';
  field.appendChild(fieldLabel);

  const radioRow = document.createElement('div');
  radioRow.className = 'settings-radio-row';
  const currentUnits = getUnits();
  for (const [value, optionLabel] of [['m', 'Meters'], ['ft', 'Feet']]) {
    const optionLabelEl = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'settings-units';
    radio.value = value;
    radio.checked = currentUnits === value;
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      setUnits(value);
      refreshUnitDisplays();
    });
    optionLabelEl.appendChild(radio);
    optionLabelEl.appendChild(document.createTextNode(optionLabel));
    radioRow.appendChild(optionLabelEl);
  }
  field.appendChild(radioRow);
  settingsSectionEl.appendChild(field);

  const versionField = document.createElement('div');
  versionField.className = 'settings-field';
  const versionLabel = document.createElement('span');
  versionLabel.textContent = 'Version';
  versionField.appendChild(versionLabel);
  const versionValue = document.createElement('div');
  versionValue.className = 'settings-empty-note';
  versionValue.textContent = BUILD_INFO_TEXT;
  versionField.appendChild(versionValue);
  settingsSectionEl.appendChild(versionField);

  renderLoadingTipsField();
  // #3652: paperwork and account matters sit behind one closed row, so the General tab's first
  // screen holds only what is changed often (units, tips, version).
  const fold = document.createElement('details');
  fold.className = 'settings-account-fold';
  const foldSummary = document.createElement('summary');
  foldSummary.textContent = 'Account and tax';
  fold.appendChild(foldSummary);
  settingsSectionEl.appendChild(fold);
  accountFoldEl = fold;
  renderTaxPaperworkField();
  renderTaxEducationField();
  renderNotificationPreferencesField();
  // #4598 (Shipping 1/8): the places a person ships to; only for someone signed in.
  if (currentAuthUser) {
    const addressesToken = settingsRenderToken;
    renderAddressesField(accountHost(), {
      isCurrent: () => addressesToken === settingsRenderToken,
      confirmOptions: { restoreModalEl: settingsModalEl, restoreCloseFn: closeSettingsModal },
    });
  }
}

// #3763 (part of #3759, #3738): the opening screen's tips can be switched off.
// On by default and kept on this device only; nearly everyone will never open
// this, so the tips are paced for a slow reader without it (src/ui/loadingTips.js).
// The choice is kept on this device and, when signed in, on the account (#3763).
function renderLoadingTipsField() {
  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.id = 'settings-loading-tips';
  box.checked = loadingTipsEnabled();
  box.addEventListener('change', () => {
    setLoadingTipsEnabled(box.checked);
    // Best effort: the device already honours the switch; the account copy is
    // what lets another device follow it.
    if (currentAuthUser) saveLoadingTipsPreference(!box.checked).catch(() => {});
  });
  label.appendChild(box);
  label.appendChild(document.createTextNode('Show tips while the app opens'));
  field.appendChild(label);
  settingsSectionEl.appendChild(field);
}

// #2843 (sub-issue of #2841, docs/SPEC.md §7): general, jurisdiction-
// matched tax info (not advice) — read-only, right below the tax
// paperwork field above since the jurisdiction match comes from that same
// on-file W-9/W-8BEN. Same async-field-in-General shape as
// renderNotificationPreferencesField below (currentAuthUser-gated,
// settingsRenderToken-guarded against a tab switch/modal reopen racing
// the fetch).
async function renderTaxEducationField() {
  if (!currentAuthUser) return;
  const myToken = settingsRenderToken;

  const field = document.createElement('div');
  field.className = 'settings-field';
  const fieldLabel = document.createElement('span');
  fieldLabel.textContent = 'Tax education';
  field.appendChild(fieldLabel);
  const status = document.createElement('div');
  status.className = 'settings-empty-note';
  status.textContent = 'Loading…';
  field.appendChild(status);
  accountHost().appendChild(field);

  let result;
  try {
    result = await fetchMyTaxEducation();
  } catch (err) {
    status.textContent = err.message || 'Couldn\'t load tax education content.';
    status.classList.add('error');
    return;
  }
  if (myToken !== settingsRenderToken) return;

  if (!result.jurisdiction) {
    // #2858/e2e fallout: deliberately avoids the substring "tax paperwork"
    // (case-insensitive) -- e2e/tax-paperwork-settings.test.mjs's own
    // `taxField` locator matches every .settings-field whose text contains
    // that phrase (it already relies on this to reach the submit button's
    // own "Submit tax paperwork" label via .last()), so this field's own
    // status text can't contain it too without becoming a second/third
    // match that locator's own .last() would then pick up instead of the
    // real form-submission status it's checking.
    status.textContent = 'Submit the form above to see general tax info for your jurisdiction.';
    return;
  }
  if (!result.entries.length) {
    status.textContent = 'No general tax info is available for your jurisdiction yet.';
    return;
  }
  field.removeChild(status);

  const note = document.createElement('div');
  note.className = 'settings-empty-note';
  note.textContent = 'General information only — not personalized tax advice.';
  field.appendChild(note);

  for (const entry of result.entries) {
    const entryWrap = document.createElement('details');
    entryWrap.className = 'tax-education-entry';
    const summary = document.createElement('summary');
    summary.textContent = entry.title;
    entryWrap.appendChild(summary);
    const body = document.createElement('p');
    body.textContent = entry.body;
    entryWrap.appendChild(body);
    field.appendChild(entryWrap);
  }
}

// #2067 (leaf sub-issue of #1973, part of #1947): account-level opt-in
// for an email alert on top of the dashboard notification already fired
// unconditionally when one of this builder's placed products sells out.
// Same async-field-in-General shape as renderTaxPaperworkField just
// above (currentAuthUser-gated, settingsRenderToken-guarded against a
// tab switch/modal reopen racing the fetch).
async function renderNotificationPreferencesField() {
  if (!currentAuthUser) return;
  const myToken = settingsRenderToken;

  const field = document.createElement('div');
  field.className = 'settings-field';
  const fieldLabel = document.createElement('span');
  fieldLabel.textContent = 'Notifications';
  field.appendChild(fieldLabel);
  const status = document.createElement('div');
  status.className = 'settings-empty-note';
  status.textContent = 'Loading…';
  field.appendChild(status);
  accountHost().appendChild(field);

  let prefs;
  try {
    prefs = await fetchNotificationPreferences();
  } catch (err) {
    status.textContent = err.message || 'Couldn\'t load your notification preferences.';
    status.classList.add('error');
    return;
  }
  if (myToken !== settingsRenderToken) return;
  field.removeChild(status);

  const row = document.createElement('div');
  row.className = 'settings-radio-row';
  const labelEl = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = !!prefs.notifySoldOutEmail;
  checkbox.addEventListener('change', async () => {
    const desired = checkbox.checked;
    checkbox.disabled = true;
    showInlineActionStatus(row, '');
    try {
      await updateNotificationPreferences({ notifySoldOutEmail: desired });
    } catch (err) {
      checkbox.checked = !desired;
      // #3359: shown beside the checkbox, not in a window.alert() a browser can drop.
      showInlineActionStatus(row, err.message || 'Couldn\'t update this preference.');
    } finally {
      checkbox.disabled = false;
    }
  });
  labelEl.appendChild(checkbox);
  labelEl.appendChild(document.createTextNode('Email me when one of my placed products sells out'));
  row.appendChild(labelEl);
  field.appendChild(row);

  const note = document.createElement('div');
  note.className = 'settings-empty-note';
  note.textContent = 'You always get a dashboard notification when this happens — this adds an email on top.';
  field.appendChild(note);
}

// #614: POST /api/tax/id-form (W-9/W-8BEN collection) has existed on the
// backend since #621, and the earnings-threshold gate that actually blocks
// redemption/payout without it (#615) has been live just as long — but
// nothing in this file ever called the submission endpoint, leaving a real
// account with no in-app way to unblock itself once it crosses the
// threshold (worker/index.js's taxThresholdPayoutBlockedError literally
// tells the user to call the raw API). Lives in General (not Build/Sell)
// since the combined threshold spans both a builder's higgles commissions
// and a seller's real-money payouts.
async function renderTaxPaperworkField() {
  if (!currentAuthUser) return;

  const statusField = document.createElement('div');
  statusField.className = 'settings-field';
  const statusLabel = document.createElement('span');
  statusLabel.textContent = 'Tax paperwork';
  statusField.appendChild(statusLabel);
  const statusNote = document.createElement('div');
  statusNote.className = 'settings-empty-note';
  statusNote.setAttribute('role', 'status');
  statusNote.setAttribute('aria-live', 'polite');
  statusField.appendChild(statusNote);
  accountHost().appendChild(statusField);

  function refreshStatusNote() {
    if (currentAuthUser.taxFormType) {
      const formLabel = currentAuthUser.taxFormType === 'w9' ? 'W-9' : 'W-8BEN';
      const completedDate = dateText(currentAuthUser.taxFormCompletedAt);
      statusNote.textContent = `${formLabel} on file${completedDate ? ` since ${completedDate}` : ''}. Submitting again below replaces it.`;
    } else {
      statusNote.textContent = 'Not needed yet. No tax paperwork on file; it is required once your combined earnings ' +
        'cross this year\'s reporting threshold. Your Account screen tells you when you are getting close.'; // #4948: it only shows from half the threshold, so it is not promised as a place to see where you stand
    }
  }
  refreshStatusNote();

  // #3566: the form is the heaviest thing this tab holds (a legal name, an
  // address and an SSN or EIN) and it is only needed once earnings cross the
  // threshold, so it starts closed behind one button and opens by itself only
  // when the account has crossed (or is replacing paperwork on file by choice).
  const toggleField = document.createElement('div');
  toggleField.className = 'settings-field';
  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'version-action-btn';
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleField.appendChild(toggleBtn);
  accountHost().appendChild(toggleField);

  const formField = document.createElement('div');
  formField.className = 'settings-field';
  formField.id = 'tax-paperwork-form-field';
  toggleBtn.setAttribute('aria-controls', formField.id);
  accountHost().appendChild(formField);

  function setFormOpen(open) {
    formField.hidden = !open;
    toggleBtn.setAttribute('aria-expanded', String(open));
    toggleBtn.textContent = open ? 'Hide the tax form' : 'Show the tax form';
  }
  setFormOpen(false);
  toggleBtn.addEventListener('click', () => setFormOpen(formField.hidden));

  const typeRow = document.createElement('div');
  typeRow.className = 'settings-radio-row';
  const typeInputs = {};
  for (const [value, optionLabel] of [['w9', 'W-9 (US person)'], ['w8ben', 'W-8BEN (non-US person)']]) {
    const optionLabelEl = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'tax-form-type';
    radio.value = value;
    radio.checked = (currentAuthUser.taxFormType || 'w9') === value;
    optionLabelEl.appendChild(radio);
    optionLabelEl.appendChild(document.createTextNode(optionLabel));
    typeRow.appendChild(optionLabelEl);
    typeInputs[value] = radio;
  }
  formField.appendChild(typeRow);

  // #2344: maxLength here mirrors this form's own server-side caps --
  // legalName/addressLine1 go through taxFormTextValue's 200-char
  // MAX_TAX_FORM_TEXT_LENGTH, every other field through labelValue's
  // 100-char MAX_LABEL_LENGTH (worker/index.js's validateTaxIdForm).
  const commonFields = [
    ['legalName', 'Legal name', 'text', 200],
    ['addressLine1', 'Street address', 'text', 200],
    ['city', 'City', 'text', 100],
  ];
  const w9Fields = [
    ['state', 'State', 'text', 100],
    ['postalCode', 'ZIP code', 'text', 100],
    ['taxIdNumber', 'SSN or EIN', 'text', 100],
  ];
  const w8benFields = [
    ['country', 'Country', 'text', 100],
    ['countryOfCitizenship', 'Country of citizenship', 'text', 100],
    ['foreignTaxId', 'Foreign tax ID', 'text', 100],
  ];
  const form = document.createElement('div');
  form.className = 'stripe-onboarding-form';
  const inputs = {};
  function addFormInputs(specs) {
    const labels = [];
    for (const [key, fieldLabel, type, maxLength] of specs) {
      const label = document.createElement('label');
      label.textContent = fieldLabel;
      const input = document.createElement('input');
      input.type = type;
      input.maxLength = maxLength;
      label.appendChild(input);
      form.appendChild(label);
      inputs[key] = input;
      labels.push(label);
    }
    return labels;
  }
  addFormInputs(commonFields);
  const w9Labels = addFormInputs(w9Fields);
  const w8benLabels = addFormInputs(w8benFields);

  function refreshFieldVisibility() {
    const isW9 = typeInputs.w9.checked;
    for (const label of w9Labels) label.hidden = !isW9;
    for (const label of w8benLabels) label.hidden = isW9;
  }
  refreshFieldVisibility();
  typeInputs.w9.addEventListener('change', refreshFieldVisibility);
  typeInputs.w8ben.addEventListener('change', refreshFieldVisibility);

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'version-action-btn';
  submitBtn.textContent = currentAuthUser.taxFormType ? 'Update tax paperwork' : 'Submit tax paperwork';
  form.appendChild(submitBtn);
  const formStatus = document.createElement('div');
  formStatus.className = 'settings-empty-note';
  form.appendChild(formStatus);

  submitBtn.addEventListener('click', async () => {
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    submitBtn.disabled = true;
    try {
      const formType = typeInputs.w9.checked ? 'w9' : 'w8ben';
      const specificFields = formType === 'w9' ? w9Fields : w8benFields;
      const payload = { formType };
      for (const [key] of commonFields) payload[key] = inputs[key].value;
      for (const [key] of specificFields) payload[key] = inputs[key].value;
      // #4339: a blank field is refused here, by its label, before anything is sent.
      const blank = firstBlankFieldMessage([...commonFields, ...specificFields].map(([key, label]) => [key, label]), payload);
      if (blank) {
        formStatus.textContent = blank;
        formStatus.classList.add('error');
        return;
      }
      const result = await submitTaxIdForm(payload);
      setCurrentAuthUser({ ...currentAuthUser, taxFormType: result.taxFormType, taxFormCompletedAt: result.taxFormCompletedAt });
      refreshStatusNote();
      submitBtn.textContent = 'Update tax paperwork';
      formStatus.textContent = 'Submitted.';
    } catch (err) {
      formStatus.textContent = plainPayoutMessage(err.message) || 'Couldn\'t submit — check the fields above.';
      formStatus.classList.add('error');
    } finally {
      submitBtn.disabled = false;
    }
  });

  formField.appendChild(form);

  // Open by itself only when paperwork is actually required now. A failed or
  // slow summary leaves it closed: the button is one tap away.
  try {
    const summary = await fetchTaxSummary();
    if (summary && summary.noticeLevel === 'crossed' && !currentAuthUser.taxFormType) {
      statusNote.textContent = 'Needed now. Your earnings have crossed this year\'s reporting threshold, so tax paperwork is required to access earnings above it.';
      setFormOpen(true);
    }
  } catch {
    // Closed is the safe default.
  }
}

// #724: renameBuilder/deleteBuilder/renameSeller had real, working,
// documented backend endpoints (docs/API.md's "Builders"/"Sellers") but no
// UI ever called any of them. Shared between the Build and Sell settings
// tabs since a builder identity and a seller identity work identically
// here — only the fetch/rename/delete calls and the delete warning differ.
// Exported for src/build/scene.js's renderBuilderIdentityField and
// src/sell/mode.js's renderSellerIdentityField (#2565) -- lives here rather
// than either of those modules since it reads/writes justDeletedIdentityKind
// and calls renderSettingsSection, both chrome-owned.
// #3142 (one alias per person): user-visible wording for the two profile
// kinds. A person has exactly one name, their username (the builder profile's
// label follows it); the seller profile's name is a shop name, a different
// thing. Public copy never says "builder identity"/"seller identity"
// (AGENTS.md: "Public-facing copy describes what the user sees, never
// internals").
const IDENTITY_FIELD_COPY = {
  Builder: {
    label: 'Username',
    renamePrompt: 'Change your username',
    renameFieldLabel: 'Username (letters and numbers only)', // #5646: the rule is said on the field, as at sign-up
    loadError: 'Couldn\'t load your username.',
    resetDone: 'Reset — a fresh profile was created.',
  },
  Seller: {
    label: 'Shop name',
    renamePrompt: 'Rename your shop',
    loadError: 'Couldn\'t load your shop details.',
    resetDone: 'Reset — a fresh seller profile was created.',
  },
};

// #3704: `container`/`rerender` let a leaf of the bud host the field (Sell's Storefront leaf) instead of
// Settings; with neither given it behaves exactly as before.
export async function renderIdentityField(kind, { fetchProfile, idKey, renameProfile, deleteProfile, deleteWarning, onDeleted, onRenamed, container = null, rerender = null }) {
  const host = container || settingsSectionEl;
  const redraw = rerender || renderSettingsSection;
  const field = document.createElement('div');
  field.className = 'settings-field';
  const label = document.createElement('span');
  const copy = IDENTITY_FIELD_COPY[kind];
  label.textContent = copy.label;
  field.appendChild(label);
  const status = document.createElement('div');
  status.className = 'settings-empty-note';
  status.textContent = 'Loading…';
  field.appendChild(status);
  host.appendChild(field);

  let profile;
  try {
    profile = await fetchProfile();
  } catch (err) {
    status.textContent = err.message || copy.loadError;
    status.classList.add('error');
    return;
  }

  const nameRow = document.createElement('div');
  field.insertBefore(nameRow, status);

  const actions = document.createElement('div');
  actions.className = 'version-row-actions';
  field.insertBefore(actions, status);

  const renameBtn = document.createElement('button');
  renameBtn.type = 'button';
  renameBtn.className = 'version-action-btn';
  renameBtn.textContent = 'Rename';
  actions.appendChild(renameBtn);

  const deleteBtn = document.createElement('button');
  if (deleteProfile) {
    deleteBtn.type = 'button';
    deleteBtn.className = 'version-action-btn';
    // #1149: this used to say "Delete account," which was never true — it
    // only ever reset this one profile (land/build/balance released, a
    // fresh profile auto-created), while the real login account kept
    // working the whole time. Real account deletion now lives in the
    // Account panel (see auth-delete-account-btn); this stays what it
    // always actually was, just honestly labeled.
    deleteBtn.textContent = 'Reset profile';
    actions.appendChild(deleteBtn);
  }

  function renderName() {
    nameRow.textContent = profile.label;
  }
  renderName();
  // #1124: this render may be the one renderSettingsSection() triggered
  // right after a Reset Profile click redrew the whole tab — if so, show
  // the same confirmation the old, identity-field-only refresh used to,
  // rather than a blank status now that a fresh profile (not the deleted
  // one) is what fetchProfile() above actually returned.
  if (justDeletedIdentityKind === kind) {
    justDeletedIdentityKind = null;
    status.textContent = copy.resetDone;
  } else {
    status.textContent = '';
  }

  renameBtn.addEventListener('click', async () => {
    // #3359: the shared in-app name modal instead of window.prompt() (see the
    // land rename in src/account/menu.js); its input is maxlength 100.
    const result = await promptBundleName({ title: copy.renamePrompt, initialName: profile.label, ...(copy.renameFieldLabel ? { fieldLabel: copy.renameFieldLabel } : {}) });
    if (!result || result.name === profile.label) return;
    const next = result.name;
    status.textContent = '';
    status.classList.remove('error');
    renameBtn.disabled = true;
    try {
      profile = await renameProfile(profile[idKey], next);
      renderName();
      // #741: shopBuilderLabels (a Shop-mode-only cache) has no other way
      // to learn about a rename that happens mid-session — let the caller
      // patch whatever cache it keeps, same shape as onDeleted above.
      onRenamed?.(profile[idKey], profile.label);
    } catch (err) {
      status.textContent = err.message || 'Couldn\'t rename.';
      status.classList.add('error');
    } finally {
      renameBtn.disabled = false;
    }
  });

  if (deleteProfile) {
    deleteBtn.addEventListener('click', async () => {
      // #740: deleteWarning may be a function of the current profile (e.g.
      // to disclose a real-money-backed balance that's about to be
      // forfeited) rather than a fixed string — resolved fresh on every
      // click since `profile` can have changed since renderIdentityField
      // was first called.
      const warningText = typeof deleteWarning === 'function' ? deleteWarning(profile) : deleteWarning;
      status.textContent = '';
      status.classList.remove('error');
      // #3278: its own in-app modal (not window.confirm), opened over
      // Settings; a refusal is shown inside it, where the person just tapped.
      const confirmed = await confirmDestructive({
        title: 'Reset this profile?',
        message: warningText,
        confirmLabel: 'Reset profile',
        returnFocusEl: deleteBtn,
        restoreModalEl: container ? null : settingsModalEl,
        restoreCloseFn: container ? null : closeSettingsModal,
        onConfirm: async () => {
          try {
            await deleteProfile(profile[idKey]);
          } catch (err) {
            throw new Error(err.message || 'Couldn\'t delete.');
          }
        },
      });
      if (!confirmed) return;
      deleteBtn.disabled = true;
      try {
        // #738: the caller's cached module-level id (builderId/sellerId)
        // must be cleared here, before fetchProfile() re-provisions a
        // fresh identity server-side -- ensureBuilderIdentity()'s own
        // `if (builderId) return builderId;` short-circuit would otherwise
        // keep every later action (claim, bid, build) pinned to the
        // just-deleted, now-nonexistent id until a full page reload.
        onDeleted?.();
        // #1124: Land Cap/Redeem Higgles/Active Auctions (Build tab) and
        // Payout Account (Sell tab) each fetch their own data once at
        // tab-render time and never re-fetch on their own — patching only
        // this field's own nameRow/status (the old behavior) left them
        // showing the just-deleted identity's stale figures. A full
        // renderSettingsSection() redraw — the same thing a manual tab
        // switch already triggers — is what actually refreshes every
        // sibling field against the fresh, auto-provisioned identity, not
        // just this one.
        justDeletedIdentityKind = kind;
        redraw();
        return;
      } catch (err) {
        status.textContent = err.message || 'Couldn\'t delete.';
        status.classList.add('error');
      } finally {
        deleteBtn.disabled = false;
      }
    });
  }
}

// Owner (Control Room feedback): "When a user opens the menu, it should
// default to the menu tab of the site tab they're already in (Shop,
// Build, or Sell)." activeSettingsTab used to just persist whatever tab
// was last clicked (starting at 'general'), so opening Settings from
// Build mode after a previous session left it on e.g. Shop showed the
// wrong tab first. currentMode's own values ('shop'/'build'/'sell')
// match the settings-tab-btn dataset values exactly.
export function openSettingsModal() {
  // #3704: Sell has no tab (payouts and the storefront are leaves of the bud), so Settings opens on
  // General there.
  if (currentMode === 'shop' || currentMode === 'build') {
    activeSettingsTab = currentMode;
  } else if (currentMode === 'sell' && activeSettingsTab === 'sell') {
    activeSettingsTab = 'general';
  }
  // #4019: the Build tab's "Profile, lándlet cap and stock" row starts closed each time Settings opens.
  resetBuildSettingsFolds();
  renderSettingsSection();
  settingsModalEl.classList.add('visible');
  openModalA11y(settingsModalEl, closeSettingsModal);
}
export function closeSettingsModal() {
  settingsModalEl.classList.remove('visible');
  closeModalA11y(settingsModalEl);
}
// #4498: a tap on an auction notice opens Settings on the Build tab, where Active Auctions and bidding live.
export function openSettingsOnBuildTab() {
  openSettingsModal();
  activeSettingsTab = 'build';
  renderSettingsSection();
}
settingsBtn.addEventListener('click', openSettingsModal);
// #3302: Send feedback, in every mode. Opens the Submit feedback modal over
// Settings; closing it returns to Settings (see openFeedbackModal's returnTo).
mountLegalLinks(document.getElementById('settings-legal-links')); // #4983: Terms and Privacy, once the pages may be shown
document.getElementById('settings-feedback-btn').addEventListener('click', () => {
  // #3676: Settings steps aside while the feedback card is the thing being done
  // (two cards stacked pushed the description and Submit off a phone screen), and
  // comes back when the card closes (the #3302 return-to-Settings behaviour).
  closeSettingsModal();
  openFeedbackModal({ el: settingsModalEl, close: closeSettingsModal });
});
// #3448 / #3762: "Ask an assistant" is under "?" in the bud now (src/ui/helpLeaf.js), in every mode; it
// is no longer a button here.
settingsCloseBtn.addEventListener('click', closeSettingsModal);

for (const btn of settingsTabsEl.querySelectorAll('.settings-tab-btn')) {
  btn.addEventListener('click', () => {
    activeSettingsTab = btn.dataset.section;
    renderSettingsSection();
  });
}
