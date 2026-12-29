// #3704 (Sell in the bud, 6/6, slice 1; part of #3655 and #3648; covers audit finding #3590): the
// seller's payouts are a leaf of the bud instead of a field at the bottom of Settings > Sell.
//
// Money paths are NOT touched. Every call is the one the Settings field made (fetchSellerStripeAccount,
// submitSellerStripeAccount, fetchSellerPayouts, requestSellerPayout), the same fields go in the same
// shape, the status words are the same, and anything only Stripe collects is still handed to Stripe's
// own step (src/stripeStep.js), so that data never passes through us. No value typed here is logged or
// kept. Only where it opens from, and how the form is laid out, change:
//   - labels sit above their inputs, all at one width (they used to stagger from x=64 to x=165);
//   - the date of birth is one row (month, day, year), not three unrelated boxes;
//   - the thirteen fields are two short steps ("About you", then "Where you live" and "Your bank"),
//     each with a one-line reason, and the buttons stay in view at the foot of the leaf;
//   - an account that is already complete shows its status, balance and Cash out first, and the
//     form only when asked ("Update payout account").
// #4042 (found by the job walk on #3887): the leaf answers the seller's first question first, what they are
// owed (read from the server, even when it is $0.00), then what is needed to be paid, and the form is behind one
// button in every state (it used to be the first screen for a seller who had not set up payouts, a request for
// the last four digits of an SSN before any word about money). The same calls, fields and words as before.
import { startWorking, PAYOUT_WORKING_LINE } from '../ui/workingState.js';
import { attachSsnLast4 } from '../ui/ssnField.js';
import { attachDobAutoAdvance } from '../ui/dobField.js';
import { attachPhoneFormat, phoneToSend } from '../ui/phoneField.js';
import { fixCountryToUnitedStates } from '../ui/countryField.js';
import { openLeaf } from '../ui/bud.js';
import {
  firstBlankFieldMessage, plainPayoutMessage, bankNumbersMessage, BANK_ONLY_WHY, BANK_ONLY_WORKING_LINE,
  ownRequirementsSentence, businessDetailsMessage, BUSINESS_ONLY_WHY, BUSINESS_ONLY_WORKING_LINE,
} from '../payoutFormText.js';
import {
  fetchSellerStripeAccount, submitSellerStripeAccount, fetchSellerPayouts, requestSellerPayout, fetchSellerPayoutNow, takeSellerPayoutNow, changeSellerBankAccount, correctSellerBusinessDetails,
} from '../api.js';
import { payoutDestinationText } from './payoutDestinationLine.js'; // #5913
import { payoutNowView, payoutRuleLine, owedView } from './payoutNowLine.js'; // #5910 leaf 7
import { confirmDestructive } from '../ui/confirmModal.js';
import {
  consumeStripeReturnMarker, ownRequirementsDue, syncStripeStepPrompt, stripeStepIsDue, isStripeChecking, watchStripeCheck, STRIPE_CHECKING_TEXT,
  businessDetailsDue,
} from '../stripeStep.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { formatPriceCents, daysInMonth } from '../main.js';
import { dateText } from '../dateText.js';

// A render that was superseded (the leaf closed, or it redrew after a submit) must not write into
// a body that is no longer the current one.
let renderToken = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// #5228 (leaf 5): "Change bank account", for a payout account that already exists. Two fields and one sentence saying nothing else
// changes; the whole form ("Change payout details") stays for everything else. `change({ routingNumber, accountNumber })` makes the
// request (the seller's or the builder's), `onSaved` redraws with the answer, `onCancel` puts the two buttons back. Exported for Build's
// redeem panel, which offers the same thing ("Parity across sibling surfaces").
export function buildBankOnlyForm({ change, onSaved, onCancel }) {
  const form = el('form', 'payout-form payout-bank-only');
  form.noValidate = true;
  form.append(el('h3', 'payout-step-title', 'Change bank account'), el('p', 'payout-why', BANK_ONLY_WHY));
  const routing = field('Routing number', 'text', { inputMode: 'numeric' });
  const number = field('Account number', 'text', { inputMode: 'numeric' });
  routing.input.autocomplete = 'off';
  number.input.autocomplete = 'off';
  const note = el('div', 'payout-note');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  const actions = el('div', 'payout-actions');
  const cancel = el('button', 'payout-btn', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'payout-btn payout-primary', 'Save bank account');
  save.type = 'submit';
  actions.append(cancel, save);
  form.append(routing.wrap, number.wrap, note, actions);
  const say = (text) => { note.textContent = text; note.classList.toggle('error', Boolean(text)); };
  cancel.addEventListener('click', () => { say(''); routing.input.value = ''; number.input.value = ''; onCancel(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const wrong = bankNumbersMessage(routing.input.value, number.input.value);
    if (wrong) { say(wrong); (wrong.startsWith('The routing') ? routing.input : number.input).focus({ preventScroll: true }); return; }
    say('');
    save.disabled = true;
    cancel.disabled = true;
    const stopWorking = startWorking(form, BANK_ONLY_WORKING_LINE, { after: note });
    try {
      const fresh = await change({ routingNumber: routing.input.value, accountNumber: number.input.value });
      stopWorking();
      onSaved(fresh);
    } catch (error) {
      stopWorking();
      save.disabled = false;
      cancel.disabled = false;
      say(plainPayoutMessage(error?.message) || 'The bank account could not be changed just now. Nothing was changed. Try again in a moment.');
    }
  });
  return form;
}

// #5228 (leaf 4): "Correct business name or EIN", offered when Stripe still needs one of the two (most often an EIN that did not match
// the IRS record for the name as it was typed). Two fields, both typed again since neither is kept; nothing about the person or the
// bank is asked. `correct({ legalName, taxId })` makes the request, `onSaved` redraws with the answer, `onCancel` puts the buttons back.
export function buildBusinessOnlyForm({ correct, onSaved, onCancel }) {
  const form = el('form', 'payout-form payout-business-only');
  form.noValidate = true;
  form.append(el('h3', 'payout-step-title', 'Correct business name or EIN'), el('p', 'payout-why', BUSINESS_ONLY_WHY));
  const name = field('Legal name', 'text');
  const taxId = field('EIN (tax number)', 'text', { inputMode: 'numeric' });
  name.input.autocomplete = 'organization';
  taxId.input.autocomplete = 'off';
  const note = el('div', 'payout-note');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  const actions = el('div', 'payout-actions');
  const cancel = el('button', 'payout-btn', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'payout-btn payout-primary', 'Save name and EIN');
  save.type = 'submit';
  actions.append(cancel, save);
  form.append(name.wrap, taxId.wrap, note, actions);
  const say = (text) => { note.textContent = text; note.classList.toggle('error', Boolean(text)); };
  cancel.addEventListener('click', () => { say(''); name.input.value = ''; taxId.input.value = ''; onCancel(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const wrong = businessDetailsMessage(name.input.value, taxId.input.value);
    if (wrong) { say(wrong); (wrong.startsWith('The legal') ? name.input : taxId.input).focus({ preventScroll: true }); return; }
    say('');
    save.disabled = true;
    cancel.disabled = true;
    const stopWorking = startWorking(form, BUSINESS_ONLY_WORKING_LINE, { after: note });
    try {
      const fresh = await correct({ legalName: name.input.value, taxId: taxId.input.value });
      stopWorking();
      onSaved(fresh);
    } catch (error) {
      stopWorking();
      save.disabled = false;
      cancel.disabled = false;
      say(plainPayoutMessage(error?.message) || 'That could not be sent just now. Nothing was changed. Try again in a moment.');
    }
  });
  return form;
}

export function describePayoutStatus(account) {
  if (!account.configured) {
    return "Stripe payouts aren't set up on this server yet — check back later.";
  }
  if (account.status === 'complete') return 'Your payout account is fully set up.';
  if (account.status === 'requirements_due') {
    // #5228 (leaf 4): when Stripe says which check failed, its plain reason is what a seller needs, more than the field's name.
    if ((account.requirementProblems || []).length > 0) return account.requirementProblems.join(' ');
    const own = ownRequirementsDue(account);
    // Anything only Stripe collects is covered by the "Continue with Stripe" step, not listed here.
    return own.length > 0
      ? ownRequirementsSentence(own) // #5228: the form's own labels, never Stripe's requirement names
      : 'Your account needs one more step with Stripe.';
  }
  if (account.status === 'action_needed') {
    // #5228: Stripe holds the details of what it flagged; the step below takes the person to them.
    // #5228: Stripe's own reasons, one plain line each, when the read just asked it.
    if ((account.requirementProblems || []).length > 0) return account.requirementProblems.join(' ');
    return (account.stripeStepRequirements || []).length > 0
      ? 'Stripe could not verify your details yet and needs a bit more from you.'
      : 'Stripe flagged an issue with this account — resubmit below.';
  }
  if (isStripeChecking(account)) return STRIPE_CHECKING_TEXT; // #5228
  if (account.connected) return 'Your account was created — verification is pending.';
  return 'Not set up yet. Real-money sales are held until this is complete.';
}

// One labelled input. The label is above the input and both fill the leaf's width.
function field(label, type, extra = {}) {
  const wrap = el('label', 'payout-field');
  wrap.append(el('span', 'payout-label', label));
  const input = document.createElement('input');
  input.type = type;
  if (extra.inputMode) input.inputMode = extra.inputMode;
  if (extra.value) input.value = extra.value;
  if (extra.min) input.min = extra.min;
  if (extra.max) input.max = extra.max;
  wrap.append(input);
  return { wrap, input };
}

// #4339: required fields by step, in the order they appear (the date of birth is three boxes).
const STEP_ONE_FIELDS = [
  ['firstName', 'First name'], ['lastName', 'Last name'], ['dobMonth', 'Birth month'], ['dobDay', 'Birth day'],
  ['dobYear', 'Birth year'], ['ssnLast4', 'SSN (last 4 digits)'], ['phone', 'Phone number'],
];
// #5185: a business as the seller. These come first when the business is being paid.
const STEP_BUSINESS_FIELDS = [
  ['companyLegalName', 'Legal name'], ['companyStructure', 'Business structure'], ['companyTaxId', 'EIN (tax number)'],
  ['companyPhone', 'Business phone number'], ['companyAddressLine1', 'Street address'], ['companyAddressCity', 'City'],
  ['companyAddressState', 'State'], ['companyAddressPostalCode', 'ZIP code'], ['companyAddressCountry', 'Country'],
];
const BUSINESS_STRUCTURES = [
  ['single_member_llc', 'LLC with one owner'], ['multi_member_llc', 'LLC with more than one owner'],
  ['private_corporation', 'Corporation'], ['private_partnership', 'Partnership'],
  ['unincorporated_association', 'Unincorporated association'],
  ['incorporated_non_profit', 'Nonprofit'],
];
// A structure with one owner needs no share to be typed: the person representing it owns all of it.
// A sole proprietorship is not offered: with no EIN it files under the owner's SSN, and this field must never invite a full
// SSN into a request that crosses the Worker; that person chooses "A person", which asks for the last 4 only.
const SOLE_OWNER_STRUCTURES = new Set(['single_member_llc']);
const STEP_TWO_FIELDS = [
  ['addressLine1', 'Street address'], ['addressCity', 'City'], ['addressState', 'State'], ['addressPostalCode', 'ZIP code'],
  ['addressCountry', 'Country'], ['routingNumber', 'Bank routing number'], ['accountNumber', 'Bank account number'],
];
// #5233: put a step's top at the top of whichever ancestor scrolls (never the page). #5164: stop STEP_TOP_GAP_PX short of
// the edge, so the heading is not left under the soft fade that edge casts once there is more above (seen at large text).
const STEP_TOP_GAP_PX = 8;
function scrollStepToTop(step) {
  let node = step.parentElement;
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      const offset = step.getBoundingClientRect().top - node.getBoundingClientRect().top;
      node.scrollTop += offset - STEP_TOP_GAP_PX;
      return;
    }
    node = node.parentElement;
  }
}

const valuesOf = (inputs) => Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));

function buildForm(account, onSubmitted) {
  const inputs = {};
  const add = (host, key, label, type, extra) => {
    const made = field(label, type, extra);
    inputs[key] = made.input;
    host.append(made.wrap);
  };

  const form = el('div', 'payout-form');

  // #5185: who is being paid. A person is today's form and stays the default; a business adds a
  // step of its own first, and the person's step then describes whoever represents it.
  let business = false;
  const who = el('div', 'payout-who');
  who.setAttribute('role', 'radiogroup');
  who.setAttribute('aria-label', 'Who is being paid?');
  who.append(el('span', 'payout-label', 'Who is being paid?'));
  const whoRow = el('div', 'payout-who-row');
  const whoButtons = {};
  for (const [key, label] of [['person', 'A person'], ['business', 'A business']]) {
    const btn = el('button', 'payout-btn payout-who-btn', label);
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.dataset.who = key;
    whoButtons[key] = btn;
    whoRow.append(btn);
  }
  who.append(whoRow);

  // The business's own step.
  const stepBusiness = el('div', 'payout-step');
  stepBusiness.hidden = true;
  stepBusiness.append(el('h3', 'payout-step-title', 'Your business'));
  stepBusiness.append(el('p', 'payout-why', 'The business that is being paid, as it is registered.'));
  add(stepBusiness, 'companyLegalName', 'Legal name', 'text');
  const structureWrap = el('label', 'payout-field');
  structureWrap.append(el('span', 'payout-label', 'Business structure'));
  const structureSelect = document.createElement('select');
  structureSelect.append(new Option('Choose one', ''));
  for (const [value, label] of BUSINESS_STRUCTURES) structureSelect.append(new Option(label, value));
  structureWrap.append(structureSelect);
  inputs.companyStructure = structureSelect;
  stepBusiness.append(structureWrap);
  add(stepBusiness, 'companyTaxId', 'EIN (tax number)', 'text', { inputMode: 'numeric' });
  add(stepBusiness, 'companyPhone', 'Business phone number', 'tel');
  attachPhoneFormat(inputs.companyPhone);
  add(stepBusiness, 'companyAddressLine1', 'Street address', 'text');
  add(stepBusiness, 'companyAddressCity', 'City', 'text');
  const bizPlace = el('div', 'payout-pair');
  for (const [key, label] of [['companyAddressState', 'State'], ['companyAddressPostalCode', 'ZIP code']]) {
    const made = field(label, 'text');
    inputs[key] = made.input;
    bizPlace.append(made.wrap);
  }
  stepBusiness.append(bizPlace);
  add(stepBusiness, 'companyAddressCountry', 'Country', 'text');
  fixCountryToUnitedStates(inputs.companyAddressCountry); // #5164

  // Step 1: the person.
  const stepOne = el('div', 'payout-step');
  const stepOneTitle = el('h3', 'payout-step-title', 'About you');
  stepOne.append(stepOneTitle);
  const stepOneWhy = el('p', 'payout-why', 'Needed to confirm who is being paid. Only the last 4 digits of your SSN are asked for here.');
  stepOne.append(stepOneWhy);
  add(stepOne, 'firstName', 'First name', 'text');
  add(stepOne, 'lastName', 'Last name', 'text');
  const dob = el('div', 'payout-dob');
  dob.append(el('span', 'payout-label', 'Date of birth'));
  const dobRow = el('div', 'payout-dob-row');
  const dobAdd = (key, label, extra) => {
    const made = field(label, 'number', { inputMode: 'numeric', ...extra });
    made.input.setAttribute('aria-label', `Birth ${label.toLowerCase()}`);
    inputs[key] = made.input;
    dobRow.append(made.wrap);
  };
  dobAdd('dobMonth', 'Month', { min: '1', max: '12' });
  dobAdd('dobDay', 'Day', { min: '1', max: '31' });
  dobAdd('dobYear', 'Year');
  attachDobAutoAdvance({ month: inputs.dobMonth, day: inputs.dobDay, year: inputs.dobYear }); // #5164 B
  dob.append(dobRow);
  stepOne.append(dob);
  add(stepOne, 'ssnLast4', 'SSN (last 4 digits)', 'text', { inputMode: 'numeric' });
  attachSsnLast4(inputs.ssnLast4); // #5164 C
  // #2927: Stripe started requiring this once account creation moved to Accounts v2 (#2924).
  add(stepOne, 'phone', 'Phone number', 'tel');
  attachPhoneFormat(inputs.phone); // #5164
  // #5185: only for a business, on the person who represents it.
  const repExtras = el('div', 'payout-rep-extras');
  repExtras.hidden = true;
  const roleMade = field('Your role in the business (for example Owner)', 'text');
  inputs.title = roleMade.input;
  repExtras.append(roleMade.wrap);
  const shareMade = field('Share of the business you own, in percent', 'number', { inputMode: 'numeric', min: '1', max: '100' });
  inputs.percentOwnership = shareMade.input;
  const shareNote = el('p', 'payout-why', 'Leave blank if you do not own part of it.');
  repExtras.append(shareMade.wrap, shareNote);
  stepOne.append(repExtras);

  // Step 2: where you live, and where to pay you.
  const stepTwo = el('div', 'payout-step');
  stepTwo.hidden = true;
  stepTwo.append(el('h3', 'payout-step-title', 'Where you live'));
  stepTwo.append(el('p', 'payout-why', 'Your address, as your bank has it.'));
  add(stepTwo, 'addressLine1', 'Street address', 'text');
  add(stepTwo, 'addressCity', 'City', 'text');
  const place = el('div', 'payout-pair');
  const placeAdd = (key, label, extra) => {
    const made = field(label, 'text', extra);
    inputs[key] = made.input;
    place.append(made.wrap);
  };
  placeAdd('addressState', 'State');
  placeAdd('addressPostalCode', 'ZIP code');
  stepTwo.append(place);
  add(stepTwo, 'addressCountry', 'Country', 'text');
  fixCountryToUnitedStates(inputs.addressCountry); // #5164
  const stepTwoBank = el('h3', 'payout-step-title', 'Your bank');
  const stepTwoBankWhy = el('p', 'payout-why', 'Where your payouts are sent.');
  stepTwo.append(stepTwoBank, stepTwoBankWhy);
  // #5494: asked here, in our own words, so the seller does not first meet Stripe's blank business-review box. Optional.
  add(stepTwo, 'productDescription', 'What will you sell? (optional)', 'text');
  inputs.productDescription.maxLength = 300;
  // #5494: filled from the products the seller has prepared, once, only while the box is still empty; they can change or clear it.
  // (mode.js imports this file, so it is loaded when asked for rather than at the top.)
  import('./mode.js').then((mode) => import('./productDescriptionFromNames.js').then((names) => {
    if (inputs.productDescription.value) return;
    inputs.productDescription.value = names.productDescriptionFromNames(mode.myProducts().map((product) => product.name));
  })).catch(() => {});
  stepTwo.append(el('p', 'payout-why', 'One sentence is plenty, for example "Handmade ceramic mugs". It goes to our payment provider with your details.'));
  add(stepTwo, 'routingNumber', 'Bank routing number', 'text', { inputMode: 'numeric' });
  add(stepTwo, 'accountNumber', 'Bank account number', 'text', { inputMode: 'numeric' });

  // #1940: the day box's ceiling follows the month and year, as it did in Settings.
  const refreshDobDayMax = () => {
    const month = parseInt(inputs.dobMonth.value, 10);
    const year = parseInt(inputs.dobYear.value, 10);
    if (!Number.isFinite(month) || month < 1 || month > 12) return;
    inputs.dobDay.max = String(daysInMonth(Number.isFinite(year) ? year : new Date().getUTCFullYear(), month));
  };
  inputs.dobMonth.addEventListener('input', refreshDobDayMax);
  inputs.dobYear.addEventListener('input', refreshDobDayMax);

  const formStatus = el('div', 'payout-note');
  formStatus.setAttribute('role', 'status');
  formStatus.setAttribute('aria-live', 'polite');

  // The buttons live in one row at the foot of the leaf, in view whichever step is showing.
  const actions = el('div', 'payout-actions');
  const backBtn = el('button', 'payout-btn', 'Back');
  backBtn.type = 'button';
  backBtn.hidden = true;
  const nextBtn = el('button', 'payout-btn payout-primary', 'Next');
  nextBtn.type = 'button';
  const submitBtn = el('button', 'payout-btn payout-primary', account.connected ? 'Update payout account' : 'Set up payout account');
  submitBtn.type = 'button';
  submitBtn.hidden = true;
  actions.append(backBtn, nextBtn, submitBtn);

  // The steps in order: the business's own (a business only), the person, then where they live and the bank.
  let stepIndex = 0;
  const stepList = () => (business ? [stepBusiness, stepOne, stepTwo] : [stepOne, stepTwo]);
  const stepFields = () => {
    const list = business ? [STEP_BUSINESS_FIELDS, STEP_ONE_FIELDS, STEP_TWO_FIELDS] : [STEP_ONE_FIELDS, STEP_TWO_FIELDS];
    return list[stepIndex];
  };
  const showStep = (index) => {
    stepIndex = index;
    const steps = stepList();
    const last = index === steps.length - 1;
    for (const [n, step] of steps.entries()) step.hidden = n !== index;
    for (const step of [stepBusiness, stepOne, stepTwo]) if (!steps.includes(step)) step.hidden = true;
    who.hidden = index !== 0;
    backBtn.hidden = index === 0;
    nextBtn.hidden = last;
    submitBtn.hidden = !last;
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    const first = steps[index].querySelector('input, select');
    if (first) first.focus({ preventScroll: true });
    // #5233: a new step opens at its top. The leaf was left scrolled where the last step's Next
    // button sat, so the person landed part-way down. Only the panel that scrolls is moved.
    scrollStepToTop(steps[index]);
  };
  const applyWho = (isBusiness) => {
    business = isBusiness;
    for (const [key, btn] of Object.entries(whoButtons)) btn.setAttribute('aria-checked', String((key === 'business') === isBusiness));
    stepOneTitle.textContent = isBusiness ? 'About you, as the business\'s representative' : 'About you';
    stepOneWhy.textContent = isBusiness
      ? 'Needed to confirm who runs the business. Only the last 4 digits of your SSN are asked for here.'
      : 'Needed to confirm who is being paid. Only the last 4 digits of your SSN are asked for here.';
    repExtras.hidden = !isBusiness;
    if (isBusiness) stepTwo.after(stepBusiness);
    else stepBusiness.remove();
    stepTwoBank.textContent = isBusiness ? 'The business\'s bank' : 'Your bank';
    stepTwoBankWhy.textContent = isBusiness ? 'Where the business\'s payouts are sent. The account must be in the business\'s name.' : 'Where your payouts are sent.';
    showStep(0);
  };
  whoButtons.person.addEventListener('click', () => applyWho(false));
  whoButtons.business.addEventListener('click', () => applyWho(true));
  // #4339: a blank or impossible field is refused on the step that holds it, in the label's own words.
  const showFormError = (text) => { formStatus.textContent = text; formStatus.classList.add('error'); };
  nextBtn.addEventListener('click', () => {
    const blank = firstBlankFieldMessage(stepFields(), valuesOf(inputs));
    if (blank) { showFormError(blank); return; }
    if (business && stepList()[stepIndex] === stepBusiness) {
      if (!/^\d{9}$/.test(inputs.companyTaxId.value.replace(/[\s-]/g, ''))) { showFormError('EIN (tax number) must be 9 digits.'); return; }
    }
    if (business && stepList()[stepIndex] === stepOne) {
      if (!inputs.title.value.trim()) { showFormError('Your role in the business is needed.'); return; }
      if (!SOLE_OWNER_STRUCTURES.has(inputs.companyStructure.value) && inputs.percentOwnership.value !== '') {
        const share = Number(inputs.percentOwnership.value);
        if (!Number.isInteger(share) || share < 1 || share > 100) { showFormError('Share of the business you own must be a whole number from 1 to 100.'); return; }
      }
    }
    showStep(stepIndex + 1);
  });
  backBtn.addEventListener('click', () => showStep(stepIndex - 1));

  submitBtn.addEventListener('click', async () => {
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    const blank = firstBlankFieldMessage(STEP_TWO_FIELDS, valuesOf(inputs));
    if (blank) { showFormError(blank); return; }
    submitBtn.disabled = true;
    backBtn.disabled = true;
    // #5233: the set-up takes a while; from the first second the form is locked (what was typed stays) and says it is working.
    const stopWorking = startWorking(form, PAYOUT_WORKING_LINE, { after: formStatus });
    try {
      const individual = {
        firstName: inputs.firstName.value,
        lastName: inputs.lastName.value,
        dobDay: Number(inputs.dobDay.value),
        dobMonth: Number(inputs.dobMonth.value),
        dobYear: Number(inputs.dobYear.value),
        ssnLast4: inputs.ssnLast4.value,
        phone: phoneToSend(inputs.phone.value),
        addressLine1: inputs.addressLine1.value,
        addressCity: inputs.addressCity.value,
        addressState: inputs.addressState.value,
        addressPostalCode: inputs.addressPostalCode.value,
        addressCountry: inputs.addressCountry.value,
      };
      const body = {
        individual,
        externalAccount: {
          routingNumber: inputs.routingNumber.value,
          accountNumber: inputs.accountNumber.value,
          currency: 'usd',
        },
      };
      if (inputs.productDescription.value.trim()) body.productDescription = inputs.productDescription.value;
      if (business) {
        body.entityType = 'company';
        body.company = {
          legalName: inputs.companyLegalName.value,
          taxId: inputs.companyTaxId.value,
          structure: inputs.companyStructure.value,
          phone: phoneToSend(inputs.companyPhone.value),
          addressLine1: inputs.companyAddressLine1.value,
          addressCity: inputs.companyAddressCity.value,
          addressState: inputs.companyAddressState.value,
          addressPostalCode: inputs.companyAddressPostalCode.value,
          addressCountry: inputs.companyAddressCountry.value,
        };
        individual.title = inputs.title.value.trim();
        if (!SOLE_OWNER_STRUCTURES.has(inputs.companyStructure.value) && inputs.percentOwnership.value !== '') {
          individual.isOwner = true;
          individual.percentOwnership = Number(inputs.percentOwnership.value);
        }
      }
      const updated = await submitSellerStripeAccount(body);
      // #1373: the balance and Cash out only exist once an account does, so a first-time submit
      // redraws the whole leaf (as it redrew Settings) rather than patching one part of it.
      onSubmitted(updated);
      return;
    } catch (err) {
      // The server names the field by its API name; say it by the label, and Back reaches the earlier steps.
      // Nothing typed is cleared: the form stays as it is, so one tap tries again (#5173).
      formStatus.textContent = plainPayoutMessage(err.message) || 'Couldn\'t submit — check the fields and go Back to fix them.';
      formStatus.classList.add('error');
    } finally {
      stopWorking();
      submitBtn.disabled = false;
      backBtn.disabled = false;
    }
  });

  // The business's step is in the document only while a business is chosen (it sits after the person's steps there,
  // and is shown first): a person's form is exactly what it was, with no second set of the same labels beside it.
  form.append(who, stepOne, stepTwo, formStatus, actions);
  applyWho(false);
  return form;
}

// #4042: what is owed, first in the leaf, whether or not an account exists to be paid into: the server's own
// figures (GET /api/sellers/me/payouts answers for any seller). Cash out only where there is an account.
function buildOwed(account) {
  let lastPayouts = null;
  const block = el('div', 'payout-balance');
  block.append(el('h3', 'payout-step-title', 'Owed to you'));
  const total = el('p', 'payout-owed', 'Loading…');
  total.setAttribute('role', 'status');
  total.setAttribute('aria-live', 'polite');
  block.append(total);
  const note = el('div', 'payout-note');
  block.append(note);
  // Cash out exists only once there is an account that can be paid into: the server refuses a payout for any account
  // whose status is not complete, so offering it earlier is a button that can only fail (#5492).
  const canCashOut = account.connected && account.status === 'complete';
  const cashOutBtn = canCashOut ? el('button', 'payout-btn payout-primary', 'Cash out') : null;
  if (cashOutBtn) {
    cashOutBtn.type = 'button';
    cashOutBtn.hidden = true;
    block.append(cashOutBtn);
  }

  // #5910 leaf 7: a payout sooner than the free one, for the payment provider's charge, named as theirs in dollars before it is confirmed.
  // Nothing is drawn while the server says it is closed (the switch is off).
  const nowBlock = el('div', 'payout-now');
  nowBlock.hidden = true;
  const nowRule = el('p', 'payout-note payout-rule'); // the rule in dollars, drawn whenever the switch is on
  const nowText = el('p', 'payout-note');
  const nowBtn = el('button', 'payout-btn', 'Take a payout now');
  nowBtn.type = 'button';
  nowBtn.hidden = true;
  nowBlock.append(nowRule, nowText, nowBtn);
  block.append(nowBlock);
  let nowView = null;
  async function refreshPayoutNow() {
    nowBlock.hidden = true;
    if (!canCashOut) return;
    let quote = null;
    try {
      quote = await fetchSellerPayoutNow();
      nowView = payoutNowView(quote);
    } catch { nowView = null; quote = null; } // no line, never an error: the screen is whole without it
    const rule = payoutRuleLine(quote);
    nowRule.textContent = rule || '';
    nowRule.hidden = !rule;
    nowText.hidden = !nowView;
    if (!nowView && !rule) return;
    if (nowView) nowText.textContent = nowView.text;
    nowBtn.hidden = !nowView?.action;
    if (nowView?.action) nowBtn.textContent = nowView.confirmLabel;
    nowBlock.hidden = false;
  }
  nowBtn.addEventListener('click', async () => {
    if (!nowView?.action) return;
    const view = nowView;
    const confirmed = await confirmDestructive({
      title: 'Take a payout now', message: view.confirmMessage, confirmLabel: view.confirmLabel, variant: 'primary', returnFocusEl: nowBtn,
    });
    if (!confirmed) return;
    nowBtn.disabled = true;
    showInlineActionStatus(nowBlock, '');
    try {
      await takeSellerPayoutNow(view.chargeCents);
      await refresh();
      showInlineActionStatus(nowBlock, 'Payout requested.', { error: false });
    } catch (err) {
      showInlineActionStatus(nowBlock, err.message || 'Couldn\'t take a payout just now.');
      await refreshPayoutNow(); // the charge may have moved: the new figure is shown
    } finally {
      nowBtn.disabled = false;
    }
  });

  async function refresh() {
    try {
      const payouts = await fetchSellerPayouts();
      lastPayouts = payouts; // #5913: the line that says where payouts go reads it from the same answer
      // #5910: with the payout rule on, a seller with a payout account is owed what their balance with the payment provider holds, and that
      // is what is said (owedView); the figures worked out from the orders stay for everyone else. No Cash out then: the rule's own lines
      // below say when the balance is paid and what a payout now costs.
      const owed = owedView(payouts, { hasAccount: canCashOut, format: formatPriceCents, nextEligible: dateText(payouts.nextEligibleAt) || '' });
      total.textContent = owed.total;
      note.textContent = owed.parts.join(' · ');
      // #4745: held money says what releases it, with the length from the server (never a second copy here).
      if (!owed.byRule && payouts.heldCents > 0 && payouts.holdDays) {
        const why = document.createElement('div');
        why.className = 'payout-note';
        why.textContent = `Held money is released once the buyer confirms delivery, or ${payouts.holdDays} days after you mark the order shipped.`;
        note.append(why);
      }
      // #5272: sales made before payouts were set up are held for the seller; said here, with the way forward. The amount comes
      // from the server (always 0 while held sales are switched off, so nothing shows).
      const waitingCents = Number(payouts.heldWaiting?.cents) || 0;
      if (waitingCents > 0) {
        const waiting = document.createElement('div');
        waiting.className = 'payout-note payout-held-waiting';
        // `stopped`: a cap is reached or the oldest sale has waited past the longest hold, so their priced products are not on sale.
        waiting.textContent = `${formatPriceCents(waitingCents)} from your sales is waiting for you. Set up payouts to receive it${payouts.heldWaiting?.stopped ? ' and sell again. Your priced products are not on sale until you do.' : '.'}`;
        note.append(waiting);
      }
      note.classList.remove('error');
      refreshPayoutNow();
      if (cashOutBtn) cashOutBtn.hidden = owed.byRule || payouts.availableCents <= 0;
      // #5492: said instead of a button that would only be refused.
      else if (!owed.byRule && account.connected && payouts.availableCents > 0) {
        const wait = document.createElement('div');
        wait.className = 'payout-note';
        wait.textContent = 'This is paid out once your payout account is set up.';
        note.append(wait);
      }
    } catch (err) {
      total.textContent = '';
      note.textContent = err.message || 'Couldn\'t load what you are owed.';
      note.classList.add('error');
    }
  }

  cashOutBtn?.addEventListener('click', async () => {
    cashOutBtn.disabled = true;
    showInlineActionStatus(block, '');
    try {
      await requestSellerPayout();
      await refresh();
      // #3249: shown beside the balance, not alert() (a suppressed dialog is silent).
      showInlineActionStatus(block, 'Payout requested.', { error: false });
    } catch (err) {
      showInlineActionStatus(block, err.message || 'Couldn\'t request a payout.');
    } finally {
      cashOutBtn.disabled = false;
    }
  });

  return { block, refresh, payouts: () => lastPayouts };
}

// `known`: an account view just read from Stripe (the checking watch below), drawn as it is instead of being read again.
async function renderPayouts(body, known = null) {
  renderToken += 1;
  const myToken = renderToken;
  const stale = () => myToken !== renderToken || !body.isConnected;
  body.textContent = '';

  const accountBlock = el('div', 'payout-account');
  const status = el('p', 'payout-note', 'Loading…');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  accountBlock.append(status);

  let account = known;
  if (!account) {
    try {
      // #2928: back from Stripe's own onboarding step, re-read Stripe's view.
      const backFromStripe = consumeStripeReturnMarker();
      account = await fetchSellerStripeAccount({ refresh: backFromStripe });
      // #5228: a stored status that is not yet complete may be older than Stripe's own checks (the
      // snapshot is written the moment the account is made, and Stripe finishes verifying later), so
      // read Stripe once more instead of showing a list that may be empty or out of date (unless the
      // read above already asked Stripe).
      if (!backFromStripe && account.connected && account.status !== 'complete') {
        try { account = await fetchSellerStripeAccount({ refresh: true }); } catch { /* the stored view is still shown */ }
      }
    } catch (err) {
      if (stale()) return;
      body.append(accountBlock);
      status.textContent = err.message || 'Couldn\'t load your payout account status.';
      status.classList.add('error');
      return;
    }
  }
  // The leaf was closed, or redrawn, during that wait.
  if (stale()) return;

  // What is owed comes first, then what it takes to be paid, then the form behind one button.
  const owed = buildOwed(account);
  body.append(owed.block, accountBlock);
  status.textContent = describePayoutStatus(account);
  status.classList.remove('error');
  syncStripeStepPrompt(accountBlock, 'seller', account);
  if (account.configured && !account.connected) {
    // Why the details are asked, and who gets them (they go to the payment provider so money can be paid out).
    accountBlock.append(el('p', 'payout-why', 'To pay you out, our payment provider needs a few details about you and your bank. They go straight to the provider, so your sales can be paid out.'));
  }

  const form = buildForm(account, () => { if (!stale()) void renderPayouts(body); });
  form.hidden = true;
  // #5492: when the step that is due is one only Stripe collects, Stripe's own step above is the one door; our form stays
  // reachable for changing details, as a quiet link and not a second thing to press.
  // #5228 (leaf 4): the same when what is due of ours is only the business's name or EIN, which has a short form of its own below.
  const businessDue = account.configured && account.connected && businessDetailsDue(account);
  const ownBeyondBusiness = ownRequirementsDue(account).filter((item) => item !== 'company.name' && item !== 'company.tax_id');
  const stripeIsTheStep = account.connected && account.status !== 'complete' && (stripeStepIsDue(account) || businessDue)
    && ownBeyondBusiness.length === 0;
  const openLabel = account.connected && (account.status === 'complete' || stripeIsTheStep) ? 'Change payout details'
    : account.connected ? 'Continue setup' : 'Set up payouts';
  const open = el('button', stripeIsTheStep ? 'payout-btn payout-open payout-quiet' : 'payout-btn payout-open', openLabel);
  open.type = 'button';
  open.setAttribute('aria-expanded', 'false');
  open.addEventListener('click', () => {
    form.hidden = false;
    open.hidden = true;
    open.setAttribute('aria-expanded', 'true');
    form.querySelector('input')?.focus({ preventScroll: true });
  });
  // #5228 (leaves 4 and 5): the short forms. Each opens in place of the buttons and puts them back on Cancel; a saved one redraws the
  // leaf with the status Stripe just gave and says once what was done (the result of the person's own action).
  const openers = [open];
  const shortForm = (label, quiet, build, doneLine) => {
    const opener = el('button', quiet ? 'payout-btn payout-open payout-quiet' : 'payout-btn payout-open', label);
    opener.type = 'button';
    opener.setAttribute('aria-expanded', 'false');
    const short = build({
      onSaved: (fresh) => {
        if (stale()) return;
        void renderPayouts(body, fresh).then(() => showInlineActionStatus(body, doneLine, { error: false }));
      },
      onCancel: () => {
        short.hidden = true;
        for (const other of openers) other.hidden = false;
        opener.setAttribute('aria-expanded', 'false');
        opener.focus({ preventScroll: true });
      },
    });
    short.hidden = true;
    opener.addEventListener('click', () => {
      short.hidden = false;
      for (const other of openers) other.hidden = true;
      opener.setAttribute('aria-expanded', 'true');
      short.querySelector('input')?.focus({ preventScroll: true });
    });
    openers.push(opener);
    return { opener, short };
  };
  // Leaf 4: Stripe still needs the business's name or EIN. First, since it is the thing to do.
  const business = businessDue
    ? shortForm('Correct business name or EIN', false,
      (handlers) => buildBusinessOnlyForm({ correct: correctSellerBusinessDetails, ...handlers }), 'The business name and EIN were sent to Stripe.')
    : null;
  // Leaf 5: an account that exists can have only its bank account changed, without retyping who it belongs to.
  const bank = account.configured && account.connected
    ? shortForm('Change bank account', true, (handlers) => buildBankOnlyForm({ change: changeSellerBankAccount, ...handlers }), 'Your bank account was changed.')
    : null;
  open.addEventListener('click', () => { for (const other of openers) other.hidden = true; });
  if (business) body.append(business.opener, business.short);
  body.append(open, form);
  // #5913: where payouts go, read from the provider when this screen opened (never kept here), beside the control that changes it. Left off
  // when the provider could not say; nothing about it is an error on the screen.
  const bankLine = el('p', 'payout-note payout-bank-line');
  bankLine.hidden = true;
  if (bank) body.append(bankLine, bank.opener, bank.short);

  // #5228: while Stripe is still checking, ask again a few times and show the answer when it has one. A form the person
  // has opened is never redrawn under them: only the status line and the Stripe step change then.
  if (isStripeChecking(account)) {
    watchStripeCheck({
      read: () => fetchSellerStripeAccount({ refresh: true }),
      isStale: stale,
      onSettled: (fresh) => {
        if (form.hidden) { void renderPayouts(body, fresh); return; }
        status.textContent = describePayoutStatus(fresh);
        syncStripeStepPrompt(accountBlock, 'seller', fresh);
      },
    });
  }

  await owed.refresh();
  if (stale()) return;
  const destinationText = account.configured && account.connected ? payoutDestinationText(owed.payouts()?.payoutDestination) : null;
  if (destinationText) {
    bankLine.textContent = destinationText;
    bankLine.hidden = false;
  }
}

export function openPayoutsLeaf() {
  openLeaf({
    id: 'payouts',
    title: 'Payouts',
    render: (body) => { void renderPayouts(body); },
    onClose: () => { renderToken += 1; },
  });
}
