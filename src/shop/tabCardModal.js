// #5135: the small modal that saves a card for a tab (a purchase too small for a card goes on a running tab). It draws the plain-words
// agreement and a tick; ticking asks the server for the SetupIntent (beginTabCard), which is when Stripe's own card field can be made
// (the key comes with the answer) and mounted; Save confirms with the same Stripe instance (finishTabCard). Every outcome is decided and
// unit tested in src/shop/tabCardStep.js; this file only draws it. Not reached from anywhere yet: Buy under the minimum opens it in the
// next slice, and the whole tab is behind TAB_PURCHASES_ENABLED (off), so nothing a shopper meets changes.
import { openModalA11y, closeModalA11y } from '../ui/modal.js';
import { loadStripeJs, formatPriceCents } from '../main.js';
import { tabCardSetup, tabCardConfirm } from '../api.js';
import { beginTabCard, finishTabCard } from './tabCardStep.js';
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';
import { tabAgreementSentence, TAB_AGREE_LABEL, TAB_SAVE_LABEL, TAB_CARD_REFUSED_LEAD } from '../../shared/tab-copy.js';

const modalEl = document.getElementById('tab-card-modal');
const closeBtn = document.getElementById('tab-card-close-btn');
const leadEl = document.getElementById('tab-card-lead');
const agreementEl = document.getElementById('tab-card-agreement');
const agreeEl = document.getElementById('tab-card-agree');
const agreeTextEl = document.getElementById('tab-card-agree-text');
const cardElementEl = document.getElementById('tab-card-element');
const statusEl = document.getElementById('tab-card-status');
const saveBtn = document.getElementById('tab-card-save-btn');

const api = { setup: tabCardSetup, confirm: tabCardConfirm };

// One open modal at a time; these are reset on every open.
let settle = null;
let begun = null; // the beginTabCard answer once the box has been ticked and the server has answered ('ready' | 'simulated')
let stripe = null; // the Stripe.js instance that made cardElement: Stripe requires the same one to confirm (see src/account/auth.js)
let cardElement = null;
let busy = false; // asking the server or confirming the card: not interrupted half way
let token = 0;

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function refreshSave() {
  closeBtn.disabled = busy; // held while a call is in flight, setup or save alike
  saveBtn.disabled = busy || !agreeEl.checked || !begun || (begun.outcome === 'ready' && !cardElement);
}

function close(result) {
  if (busy) return;
  token += 1;
  modalEl.classList.remove('visible');
  closeModalA11y(modalEl);
  if (cardElement) {
    cardElement.unmount();
    cardElement = null;
  }
  stripe = null;
  begun = null;
  const resolve = settle;
  settle = null;
  resolve?.(result);
}

async function onAgreeChange() {
  refreshSave();
  if (!agreeEl.checked || begun || busy) return;
  const mine = token;
  busy = true;
  refreshSave();
  setStatus('Loading card form…');
  const started = await beginTabCard({ agreed: true, api });
  if (mine !== token) return;
  if (started.outcome === 'failed' || started.outcome === 'not_agreed') {
    busy = false;
    setStatus(started.message, true);
    agreeEl.checked = false; // the next tick asks again
    refreshSave();
    return;
  }
  begun = started;
  if (started.outcome === 'ready') {
    try {
      const Stripe = await loadStripeJs();
      if (mine !== token) return;
      stripe = Stripe(started.setup.publishableKey);
      // disableLink: same reason as the checkout card field (#5247)
      cardElement = stripe.elements().create('card', { disableLink: true });
      cardElement.mount(cardElementEl);
      cardElementEl.hidden = false;
    } catch {
      busy = false;
      begun = null;
      stripe = null;
      cardElement = null;
      setStatus('The card form could not load. You were not charged. Untick and tick the box to try again.', true);
      refreshSave();
      return;
    }
  }
  busy = false;
  setStatus('');
  refreshSave();
}

async function onSave() {
  if (busy || !begun || !agreeEl.checked) return;
  const mine = token;
  busy = true;
  refreshSave();
  closeBtn.disabled = true;
  setStatus('Saving your card…');
  const done = await finishTabCard({ setup: begun.setup, stripe, cardElement, api });
  if (mine !== token) return;
  busy = false;
  closeBtn.disabled = false;
  if (done.outcome === 'saved' || done.outcome === 'simulated') {
    close(done);
    return;
  }
  setStatus(done.message, true); // refused or failed: its sentence stays so the shopper can change the card and try again
  refreshSave();
}

agreeEl.addEventListener('change', onAgreeChange);
saveBtn.addEventListener('click', onSave);
closeBtn.addEventListener('click', () => close({ outcome: 'cancelled' }));

// Resolves with { outcome: 'saved', card: { brand, last4 } }, { outcome: 'simulated' } or { outcome: 'cancelled' } (the shopper closed it).
// `refused: true` is the window opened because the saved card refused the tab's charge: it says so first, and the card saved replaces the
// old one (the server detaches it at Stripe). The agreement and its tick are the same either way; the server asks for them on every set-up.
// #5813: `capCents` is the tab offer's, present while the price model is on; the agreement is then said in the model's words.
export function askForTabCard({ refused = false, capCents = null } = {}) {
  return new Promise((resolve) => {
    token += 1;
    settle = resolve;
    begun = null;
    stripe = null;
    cardElement = null;
    busy = false;
    leadEl.textContent = refused ? TAB_CARD_REFUSED_LEAD : '';
    leadEl.hidden = !refused;
    agreementEl.textContent = tabAgreementSentence(CARD_MINIMUM_CENTS, formatPriceCents, { capCents });
    agreeTextEl.textContent = TAB_AGREE_LABEL;
    agreeEl.checked = false;
    cardElementEl.hidden = true;
    saveBtn.textContent = TAB_SAVE_LABEL;
    closeBtn.disabled = false;
    setStatus('');
    refreshSave();
    modalEl.classList.add('visible');
    openModalA11y(modalEl, () => close({ outcome: 'cancelled' }));
  });
}
