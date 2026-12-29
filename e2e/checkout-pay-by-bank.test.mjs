// #5140: the payment sheet when a shopper can pay by card or by bank.
//
// Drives the real sheet (src/shop/productCheckout.js) through its e2e-only hooks with Stripe.js stubbed, so no Stripe keys
// are needed: the choice of how to pay, the bank step (the name, the bank window, the authorization, "Agree and pay"), what
// the sheet closes on, and that the card form is what it always was. What each Stripe.js answer means is unit-tested in
// src/shop/checkoutBankAttempt.test.js; this covers what a person sees and can tap.
import { launchPage, chooseIdentity, finish } from './helpers.mjs';

const LABEL = 'Checkout Pay By Bank Suite Shopper';
const { browser, page, errors } = await launchPage({ promptAnswer: LABEL });
await chooseIdentity(page, { mode: 'shop', label: LABEL, isNew: true });
await page.waitForSelector('body.shop-ready', { timeout: 15000 });

let finalizeCalls = 0;
let finalizeFails = false;
await page.route('**/api/purchases/finalize', async (route) => {
  finalizeCalls += 1;
  if (finalizeFails) {
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'upstream exploded: raw provider text' }) });
    return;
  }
  // What the server answers for a bank payment that has started: no purchase yet. `usableNow` (#5141): an avatar or animation
  // in it is already the buyer's to use.
  await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ processing: true, bankPayment: { amountCents: 941, usableNow: true } }) });
});

// Stripe.js, stubbed. Each bank call takes its answer from a queue the test fills, and records what it was sent.
await page.evaluate(() => {
  window.__collectAnswers = [];
  window.__confirmAnswers = [];
  window.__collectCalls = [];
  window.__confirmCalls = 0;
  window.Stripe = () => ({
    elements: () => ({ create: () => ({ mount() {}, unmount() {} }) }),
    confirmCardPayment: async () => ({ paymentIntent: { status: 'succeeded' } }),
    // How the payment stands when the bank step opens: new, unless a test says it was begun on an earlier visit.
    retrievePaymentIntent: async () => window.__standsAt || { paymentIntent: { status: 'requires_payment_method' } },
    collectBankAccountForPayment: async (args) => { window.__collectCalls.push(args); return window.__collectAnswers.shift(); },
    confirmUsBankAccountPayment: async () => { window.__confirmCalls += 1; return window.__confirmAnswers.shift(); },
  });
});

const WAYS = { card: { totalCents: 1000, taxCents: 0 }, bank: { offered: true, totalCents: 941, savingCents: 59, taxCents: 0 }, shippingCents: 0 };
const visible = (selector) => page.evaluate((s) => { const el = document.querySelector(s); return Boolean(el) && !el.hidden && el.offsetParent !== null; }, selector);
const text = (selector) => page.evaluate((s) => document.querySelector(s).textContent.trim(), selector);
const sheetOpen = async () => (await page.locator('#checkout-modal.visible').count()) === 1;
const startChoice = () => page.evaluate((ways) => {
  window.__choice = null;
  window.__testChooseHowToPay({ name: 'Bank Widget', ways }).then((method) => { window.__choice = { method }; }, (err) => { window.__choice = { error: err.message }; });
}, WAYS);
const startBankFlow = () => page.evaluate(() => {
  window.__flow = null;
  window.__testRunCheckoutFlow(
    { clientSecret: 'cs_test', paymentIntentId: 'pi_bank_test', publishableKey: 'pk_test', paymentMethod: 'bank', bankDiscountCents: 59 },
    { name: 'Bank Widget', totalCents: 941 },
  ).then((result) => { window.__flow = { ok: true, result }; }, (err) => { window.__flow = { ok: false, message: err.message }; });
});
const flow = () => page.evaluate(() => window.__flow);
const payEnabled = () => page.waitForFunction(() => !document.getElementById('checkout-pay-btn').disabled, null, { timeout: 10000 });
const statusIs = (pattern) => page.waitForFunction((source) => new RegExp(source).test(document.getElementById('checkout-status').textContent), pattern.source, { timeout: 10000 });
const BANK_ACCOUNT = { paymentIntent: { status: 'requires_confirmation', payment_method: { us_bank_account: { bank_name: 'Example Bank', last4: '6789' } } } };

// 1. The choice: the price, then two rows, and nothing else to tap.
await startChoice();
await page.waitForSelector('#checkout-modal.visible', { timeout: 10000 });
const choice = {
  summary: await text('#checkout-summary'),
  card: await text('#checkout-pay-by-card'),
  bank: await text('#checkout-pay-by-bank'),
  cardFieldShown: await visible('#checkout-card-element'),
  bankStepShown: await visible('#checkout-bank'),
  payShown: await visible('#checkout-pay-btn'),
  // #5924: the rows on screen. The row for paying from earnings is in the page and hidden unless the server offers it, which it does not here.
  rowHeights: await page.evaluate(() => [...document.querySelectorAll('.checkout-way-row')].filter((el) => !el.hidden).map((el) => Math.round(el.getBoundingClientRect().height))),
  earningsRowShown: await visible('#checkout-pay-by-earnings'),
  // #5247: the close control is the cross, named for what it does, and its glyph fits inside it.
  close: await page.evaluate(() => { const el = document.getElementById('checkout-cancel-btn'); return { glyph: el.textContent.trim(), name: el.getAttribute('aria-label'), fits: el.scrollWidth <= el.clientWidth + 1 }; }),
};
console.log('the choice:', JSON.stringify(choice));
const choiceOk = /Bank Widget/.test(choice.summary) && /\$10\.00/.test(choice.summary)
  && choice.card === 'Pay by card'
  && choice.bank === 'Pay by bank: $9.41. You save $0.59, which is what the card companies charge on this payment.'
  && !choice.cardFieldShown && !choice.bankStepShown && !choice.payShown
  && choice.rowHeights.length === 2 && choice.rowHeights.every((h) => h >= 44)
  && !choice.earningsRowShown
  && choice.close.glyph === '×' && choice.close.name === 'Cancel' && choice.close.fits;

// Escape leaves, having started nothing.
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 10000 });
const escaped = await page.evaluate(() => window.__choice);
const closedAfterEscape = !(await sheetOpen());
console.log('Escape on the choice (should be cancelled, sheet closed):', JSON.stringify(escaped), closedAfterEscape);

// Choosing bank answers at once and the sheet stays, saying the payment is being started; it cannot be closed for that moment.
await startChoice();
await page.waitForSelector('#checkout-modal.visible', { timeout: 10000 });
await page.click('#checkout-pay-by-bank');
await page.waitForFunction(() => window.__choice !== null, null, { timeout: 10000 });
const chosen = await page.evaluate(() => window.__choice);
const startingStatus = await text('#checkout-status');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
const stillOpenWhileStarting = await sheetOpen();
console.log('chose (should be bank):', JSON.stringify(chosen), '| status:', startingStatus, '| still open after Escape (should be true):', stillOpenWhileStarting);

// 2. The bank step takes over the open sheet.
await startBankFlow();
await payEnabled();
const bankStep = {
  summary: await text('#checkout-summary'),
  label: await text('#checkout-bank-name-label'),
  help: await text('#checkout-bank-name-help'),
  nameValue: await page.inputValue('#checkout-bank-name'),
  placeholder: await page.getAttribute('#checkout-bank-name', 'placeholder'),
  button: await text('#checkout-pay-btn'),
  waysShown: await visible('#checkout-pay-ways'),
  cardFieldShown: await visible('#checkout-card-element'),
  mandateShown: await visible('#checkout-bank-mandate'),
};
console.log('the bank step:', JSON.stringify(bankStep));
const bankStepOk = /\$9\.41/.test(bankStep.summary) && /You save \$0\.59, which is what the card companies charge on this payment\./.test(bankStep.summary)
  && /Name on the bank account/.test(bankStep.label) && bankStep.help.length > 0
  && bankStep.nameValue === '' && !bankStep.placeholder // a required field starts empty, with no placeholder that reads as a value
  && bankStep.button === 'Choose your bank'
  && !bankStep.waysShown && !bankStep.cardFieldShown && !bankStep.mandateShown;

// The name is asked for on this step, before any bank window.
await page.click('#checkout-pay-btn');
await statusIs(/Enter the name on the bank account\./);
const collectCallsAfterEmptyName = await page.evaluate(() => window.__collectCalls.length);

// The bank window closed without a bank: stay here, nothing charged.
await page.fill('#checkout-bank-name', 'Pat Lee');
await page.evaluate(() => { window.__collectAnswers.push({ paymentIntent: { status: 'requires_payment_method' } }); });
await page.click('#checkout-pay-btn');
await statusIs(/No bank account was chosen\. You were not charged\./);
const buttonAfterNoBank = await text('#checkout-pay-btn');

// A bank is chosen: it is named, the authorization is shown, and the one button agrees and pays.
await page.evaluate((answer) => { window.__collectAnswers.push(answer); }, BANK_ACCOUNT);
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent), null, { timeout: 10000 });
const agreeStep = {
  chosen: await text('#checkout-bank-chosen'),
  mandate: await text('#checkout-bank-mandate'),
  button: await text('#checkout-pay-btn'),
  nameLocked: await page.evaluate(() => document.getElementById('checkout-bank-name').readOnly),
  sent: await page.evaluate(() => window.__collectCalls[window.__collectCalls.length - 1]),
  // The whole sheet fits a phone screen with the authorization on it, or scrolls inside itself: the button can be reached.
  buttonInView: await page.evaluate(() => { const r = document.getElementById('checkout-pay-btn').getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }),
};
console.log('the agree step:', JSON.stringify(agreeStep));
const agreeOk = agreeStep.chosen === 'Example Bank ending in 6789'
  && agreeStep.mandate.startsWith('By clicking "Agree and pay $9.41", you authorize Runbot LLC (higglehaven) to debit the bank account specified above')
  && agreeStep.button === 'Agree and pay $9.41'
  && agreeStep.nameLocked
  && agreeStep.sent.clientSecret === 'cs_test'
  && agreeStep.sent.params.payment_method_type === 'us_bank_account'
  && agreeStep.sent.params.payment_method_data.billing_details.name === 'Pat Lee'
  && agreeStep.buttonInView;

// Stripe refuses, in its own words: the sheet says ours, and goes back to choosing a bank.
await page.evaluate(() => { window.__confirmAnswers.push({ error: { message: 'raw provider text', code: 'whatever' } }); });
await page.click('#checkout-pay-btn');
await statusIs(/can't be used for this payment\. You were not charged\./);
const refusedStatus = await text('#checkout-status');
const refused = { leaked: /raw provider text/.test(refusedStatus), button: await text('#checkout-pay-btn'), mandateShown: await visible('#checkout-bank-mandate'), stillOpen: await sheetOpen() };
console.log('after a refusal:', JSON.stringify(refused));

// Again, and this time the debit starts: the sheet closes on a bank payment on its way, never a purchase.
await page.evaluate((answer) => { window.__collectAnswers.push(answer); window.__confirmAnswers.push({ paymentIntent: { status: 'processing' } }); }, BANK_ACCOUNT);
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent), null, { timeout: 10000 });
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
const onItsWay = await flow();
const closedAfterPaying = !(await sheetOpen());
const finalizeAfterPaying = finalizeCalls;
const onItsWayNotice = await page.evaluate(() => window.__testBankPaymentNotice({ state: 'on_its_way', amountCents: 941 }));
// #5141: what the server said about early use reaches the closing notice, and only then.
const usableNotice = await page.evaluate((bankPayment) => window.__testBankPaymentNotice(bankPayment), onItsWay?.result?.bankPayment || {});
const EARLY_USE = 'You can use it now. If the payment does not go through, it leaves what you own.';
console.log('usable now:', onItsWay?.result?.bankPayment?.usableNow, '| its notice:', JSON.stringify(usableNotice));
console.log('on its way:', JSON.stringify(onItsWay), '| sheet closed:', closedAfterPaying, '| finalize calls (should be 1):', finalizeAfterPaying, '| notice:', JSON.stringify(onItsWayNotice));
const onItsWayOk = onItsWay?.ok === true && onItsWay.result?.bankPayment?.state === 'on_its_way' && onItsWay.result.bankPayment.amountCents === 941
  && !onItsWay.result.purchase && closedAfterPaying && finalizeAfterPaying === 1
  && onItsWayNotice.title === 'Your bank payment is on its way'
  && /\$9\.41/.test(onItsWayNotice.message) && /up to four business days/.test(onItsWayNotice.message) && /My purchases/.test(onItsWayNotice.message)
  && !onItsWayNotice.message.includes(EARLY_USE)
  && onItsWay.result.bankPayment.usableNow === true && usableNotice.message === `${onItsWayNotice.message} ${EARLY_USE}`;

// 3. The server cannot be told: the payment has still started, and the buyer is not kept on the sheet to retry.
finalizeFails = true;
await startBankFlow();
await payEnabled();
await page.fill('#checkout-bank-name', 'Pat Lee');
await page.evaluate((answer) => { window.__collectAnswers.push(answer); window.__confirmAnswers.push({ paymentIntent: { status: 'processing' } }); }, BANK_ACCOUNT);
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent), null, { timeout: 10000 });
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
const untold = await flow();
const untoldOk = untold?.ok === true && untold.result?.bankPayment?.state === 'on_its_way' && untold.result.bankPayment.usableNow === false && !(await sheetOpen());
console.log('with finalize failing (should still be on its way, sheet closed):', JSON.stringify(untold));
finalizeFails = false;

// 4. Two small deposits first: nothing has started, the server is not called, and the notice says what happens next.
const finalizeBeforeDeposits = finalizeCalls;
await startBankFlow();
await payEnabled();
await page.fill('#checkout-bank-name', 'Pat Lee');
await page.evaluate((answer) => {
  window.__collectAnswers.push(answer);
  window.__confirmAnswers.push({ paymentIntent: { status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } } });
}, BANK_ACCOUNT);
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent), null, { timeout: 10000 });
await page.click('#checkout-pay-btn');
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
const deposits = await flow();
const depositsNotice = await page.evaluate(() => window.__testBankPaymentNotice({ state: 'needs_deposits', amountCents: 941 }));
console.log('deposits:', JSON.stringify(deposits), '| finalize calls since (should be 0):', finalizeCalls - finalizeBeforeDeposits, '| notice:', JSON.stringify(depositsNotice));
const depositsOk = deposits?.ok === true && deposits.result?.bankPayment?.state === 'needs_deposits'
  && finalizeCalls === finalizeBeforeDeposits
  && depositsNotice.title === 'One more step with your bank' && /Two small deposits/.test(depositsNotice.message) && /Nothing is taken from your account before then/.test(depositsNotice.message);

// 4b. Coming back to a payment begun on an earlier visit (the server hands the same payment back, never a second one).
// Still waiting on its deposits: nothing is asked again, and the same notice is where the sheet leaves.
await page.evaluate(() => { window.__standsAt = { paymentIntent: { status: 'requires_action', next_action: { type: 'verify_with_microdeposits' } } }; });
const collectCallsBeforeReturn = await page.evaluate(() => window.__collectCalls.length);
await startBankFlow();
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
const cameBackWaiting = await flow();
const cameBackWaitingOk = cameBackWaiting?.ok === true && cameBackWaiting.result?.bankPayment?.state === 'needs_deposits'
  && !(await sheetOpen()) && finalizeCalls === finalizeBeforeDeposits
  && (await page.evaluate(() => window.__collectCalls.length)) === collectCallsBeforeReturn;
console.log('came back while deposits are pending (should be needs_deposits, nothing asked):', JSON.stringify(cameBackWaiting));
// A bank already chosen: the sheet opens on agreeing, with no name to type again.
await page.evaluate(() => { window.__standsAt = { paymentIntent: { status: 'requires_confirmation', payment_method: 'pm_earlier' } }; });
await startBankFlow();
await page.waitForFunction(() => /Agree and pay/.test(document.getElementById('checkout-pay-btn').textContent) && !document.getElementById('checkout-pay-btn').disabled, null, { timeout: 10000 });
const cameBackChosen = {
  nameShown: await visible('#checkout-bank-name'),
  chosen: await text('#checkout-bank-chosen'),
  mandateShown: await visible('#checkout-bank-mandate'),
};
console.log('came back with a bank chosen:', JSON.stringify(cameBackChosen));
const cameBackChosenOk = !cameBackChosen.nameShown && cameBackChosen.chosen === 'Your bank account' && cameBackChosen.mandateShown;
await page.click('#checkout-cancel-btn');
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
await page.evaluate(() => { window.__standsAt = null; });

// 5. Cancel on the bank step settles the flow as cancelled, like the card form's.
await startBankFlow();
await payEnabled();
await page.click('#checkout-cancel-btn');
await page.waitForFunction(() => window.__flow !== null, null, { timeout: 10000 });
const cancelled = await flow();
console.log('cancel on the bank step:', JSON.stringify(cancelled));

// 6. A card payment's sheet is what it always was: the card field and "Pay $X", with no choice and no bank step.
await page.evaluate(() => {
  window.__flow = null;
  window.__testRunCheckoutFlow({ clientSecret: 'cs_card', paymentIntentId: 'pi_card', publishableKey: 'pk_test' }, { name: 'Card Widget', totalCents: 1999 })
    .then((result) => { window.__flow = { ok: true, result }; }, (err) => { window.__flow = { ok: false, message: err.message }; });
});
await payEnabled();
const cardSheet = {
  button: await text('#checkout-pay-btn'),
  cardFieldShown: await visible('#checkout-card-element'),
  waysShown: await visible('#checkout-pay-ways'),
  bankStepShown: await visible('#checkout-bank'),
  summary: await text('#checkout-summary'),
};
console.log('the card sheet:', JSON.stringify(cardSheet));
await page.click('#checkout-cancel-btn');
const cardOk = cardSheet.button === 'Pay $19.99' && cardSheet.cardFieldShown && !cardSheet.waysShown && !cardSheet.bankStepShown && !/You save/.test(cardSheet.summary)
  && !/Paying by bank is off/.test(cardSheet.summary);

// 7. #5141: for an account whose bank returned an earlier payment the choice is not drawn, and the card sheet says why in one
// line under the price (the line the page gets from payWaysForSheet, unit-tested, when pay-ways says `returned_payment`).
const BANK_OFF = 'Paying by bank is off for your account because your bank returned an earlier payment. If your bank made a mistake, tell an assistant and it can be turned back on.';
await page.evaluate((note) => {
  window.__flow = null;
  window.__testRunCheckoutFlow({ clientSecret: 'cs_card2', paymentIntentId: 'pi_card2', publishableKey: 'pk_test' }, { name: 'Card Widget', totalCents: 1999, note })
    .then((result) => { window.__flow = { ok: true, result }; }, (err) => { window.__flow = { ok: false, message: err.message }; });
}, BANK_OFF);
await payEnabled();
const bankOffSheet = {
  button: await text('#checkout-pay-btn'),
  cardFieldShown: await visible('#checkout-card-element'),
  waysShown: await visible('#checkout-pay-ways'),
  summary: await text('#checkout-summary'),
  noteInView: await page.evaluate((note) => {
    const line = [...document.querySelectorAll('#checkout-summary div')].find((el) => el.textContent === note);
    if (!line) return false;
    const box = line.getBoundingClientRect();
    return box.width > 0 && box.top >= 0 && box.bottom <= window.innerHeight && box.left >= 0 && box.right <= window.innerWidth;
  }, BANK_OFF),
};
console.log('the card sheet with the bank off:', JSON.stringify(bankOffSheet));
if (process.env.E2E_SHOT_DIR) await page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/card-sheet-bank-off.png` });
await page.click('#checkout-cancel-btn');
const bankOffOk = bankOffSheet.button === 'Pay $19.99' && bankOffSheet.cardFieldShown && !bankOffSheet.waysShown && bankOffSheet.summary.includes(BANK_OFF) && bankOffSheet.noteInView;

const pass = choiceOk
  && escaped?.error === 'Checkout cancelled.' && closedAfterEscape
  && chosen?.method === 'bank' && /Starting your payment/.test(startingStatus) && stillOpenWhileStarting
  && bankStepOk
  && collectCallsAfterEmptyName === 0
  && buttonAfterNoBank === 'Choose your bank'
  && agreeOk
  && !refused.leaked && refused.button === 'Choose your bank' && !refused.mandateShown && refused.stillOpen
  && onItsWayOk
  && untoldOk
  && depositsOk
  && cameBackWaitingOk && cameBackChosenOk
  && cancelled?.ok === false && cancelled.message === 'Checkout cancelled.'
  && cardOk
  && bankOffOk
  // The one 503 is the stubbed finalize failure itself: the browser logs it.
  && errors.every((e) => /status of 503/.test(e));
await finish(browser, {
  pass,
  label: '#5140: the payment sheet offers card or bank, walks a bank payment to "on its way" (or to its deposits), and leaves the card form as it was',
  errors,
});
