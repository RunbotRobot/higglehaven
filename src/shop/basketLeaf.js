// #4612 (Basket 2/7, part of #4604, under #4394): "Basket", a leaf under Shop's own stem that lists the lines a person
// has gathered, grouped by seller, each with a quantity stepper and Remove. It is always in the stem (menus never
// change), draws nothing until it is opened, and the server holds every rule (caps, what a line is); this only shows
// what the server answers. #4666 slice 1: the leaf also asks for the server's quote (#4613) and shows each line's
// price, a plain sentence for any line that cannot be bought, each seller's shipping when above zero, and the total.
// Slice 2 adds the Pay button: it opens the same payment sheet Buy uses for the basket's one payment.
import { addBudPetals, openLeaf, closeLeaf } from '../ui/bud.js';
import { fetchBasket, fetchBasketQuote, addToBasket, setBasketQuantity, removeFromBasket, startBasketCheckout, getBasketPayWays } from '../api.js';
import { emptyState, EMPTY_COPY } from '../ui/emptyState.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { groupBasketLines } from './basketGroups.js';
import { statusSentence, quoteLinesByInstance, expectedPrices, basketPriceView, basketModelRows, linePriceText, basketTabView, basketTabResult, testLineNote, rememberSeenPrice } from './basketQuote.js';
import { formatPriceCents } from '../main.js';
import { loadBasketConfig, onBasketConfig } from './basketConfig.js';
import { promptShippingAddress } from './shippingAddressModal.js';
import { runBasketCheckoutFlow, celebrateBoughtProducts, chooseHowToPay, abandonCheckoutSheet, askPayWays, bankPaymentNotice } from './productCheckout.js';
import { withTaxZip } from './taxZip.js'; // #5116
import { askForTaxZip } from './taxZipPrompt.js';
import { showNotice } from '../ui/noticeModal.js';
import { refreshOwnedAfterPurchase, closeProductCard } from './productCard.js';
import { setShopTappedProduct } from './worldSprites.js';
import { purchaseConfirmation, bankConfirmation, MY_AVATARS_PLACE } from './purchaseConfirmation.js';
import { showPurchaseConfirmation } from './purchaseConfirmationPanel.js';
import { wearOwnedAvatar } from './mode.js';
import { loadShippingConfig } from '../catalog/shippingCostSwitch.js'; // #4970
import { onSavedAddressesChange } from './addressChange.js'; // #4970
import { buyOnTab } from './tabBuy.js'; // #5784
import { buyTimeAccountRefusal } from './buyAccountRefusal.js'; // #4461
import { requireLogin, requireVerification, currentAuthUser, setCurrentAuthUser } from '../account/auth.js';
import { askForTabCard } from './tabCardModal.js'; // #5784
import { CARD_MINIMUM_CENTS } from '../../shared/card-minimum.js';

function button(label, ariaLabel, onClick, action) {
  const btn = document.createElement('button');
  btn.type = 'button';
  if (action) btn.dataset.action = action;
  btn.className = 'basket-action';
  btn.textContent = label;
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', onClick);
  return btn;
}

function lineRow(line, { maxQuantity, onChange, quoteLine, quote, onAccept }) {
  const row = document.createElement('div');
  row.className = 'basket-row';
  row.dataset.instanceId = line.instanceId;
  const name = document.createElement('div');
  name.className = 'my-purchase-name';
  name.textContent = line.productName || 'A product that is no longer here';
  const controls = document.createElement('div');
  controls.className = 'basket-controls';
  const notes = [];
  if (quoteLine) {
    const sentence = statusSentence(quoteLine, formatPriceCents);
    const note = document.createElement('div');
    note.className = sentence ? 'orders-note error basket-line-note' : 'orders-note basket-line-price';
    note.textContent = sentence || linePriceText(quoteLine, quote, formatPriceCents);
    notes.push(note);
    // #5784: an admin's test purchase (a seller whose payouts are not finished) says so on its line, in the sentence Buy's own
    // confirmation used, so the order it becomes is never read as a real card payment.
    const testNote = testLineNote(quoteLine);
    if (testNote) {
      const test = document.createElement('div');
      test.className = 'orders-note basket-line-test';
      test.textContent = testNote;
      notes.push(test);
    }
    if (quoteLine.status === 'price_changed') {
      notes.push(button('Accept new price', `Accept the new price for ${line.productName || 'this'}`, () => onAccept(line.instanceId, quoteLine.unitPriceCents), 'accept'));
    }
  }
  const quantity = document.createElement('span');
  quantity.className = 'basket-quantity';
  quantity.textContent = String(line.quantity);
  quantity.setAttribute('role', 'status');
  const act = async (task, action) => {
    for (const btn of controls.querySelectorAll('button')) btn.disabled = true;
    try {
      await task();
      await onChange({ instanceId: line.instanceId, action });
    } catch (err) {
      for (const btn of controls.querySelectorAll('button')) btn.disabled = false;
      showInlineActionStatus(row, err.message || 'That did not work. Try again.');
    }
  };
  const less = button('−', `One fewer ${line.productName || 'of this'}`, () => act(() => setBasketQuantity(line.instanceId, line.quantity - 1), 'less'), 'less');
  less.disabled = line.quantity <= 1;
  const more = button('+', `One more ${line.productName || 'of this'}`, () => act(() => setBasketQuantity(line.instanceId, line.quantity + 1), 'more'), 'more');
  more.disabled = line.quantity >= maxQuantity;
  const remove = button('Remove', `Remove ${line.productName || 'this'} from your cart`, () => act(() => removeFromBasket(line.instanceId), 'remove'), 'remove');
  // #5256: an avatar or an animation is bought once, so its line has no quantity to change: only Remove. (A plus that could only
  // be refused is not drawn.)
  if (line.onceOnly) controls.append(remove);
  else controls.append(less, quantity, more, remove);
  row.append(name, ...notes, controls);
  return row;
}

// "Pay $X": disabled with its reason beside it while the quote says some line cannot be bought (each line already says
// why), otherwise one tap asks for an address when anything is shipped, then opens the payment sheet. Money is shown as
// moved only after the server's finalize answers; a refusal redraws the quote with each line's own status.
// #5804: when the order is recorded the cart closes and ONE confirmation follows (src/shop/purchaseConfirmation.js): what became the
// person's, what was charged, and the next thing for that kind of product, a delivery link folded into it. A failure leaves the cart open
// with the reason, as before.
function payControl(quote, repaint) {
  const wrap = document.createElement('div');
  wrap.className = 'basket-pay';
  // #5784: a cart the server offers the tab for (too small for a card, of products a tab takes) says so on its button and in one line under it.
  const tabView = basketTabView(quote, formatPriceCents, CARD_MINIMUM_CENTS);
  const payLabel = tabView ? tabView.pay : basketPriceView(quote, formatPriceCents).pay;
  const pay = button(payLabel, tabView ? payLabel : `${payLabel} for your cart`, () => run(), 'pay');
  pay.classList.add('basket-pay-button');
  pay.disabled = !quote.payable;
  wrap.append(pay);
  if (tabView) {
    const tabNote = document.createElement('p');
    tabNote.className = 'orders-note basket-tab-note';
    tabNote.textContent = tabView.note;
    wrap.append(tabNote);
  }
  if (!quote.payable) {
    const why = document.createElement('p');
    why.className = 'orders-note basket-pay-reason';
    why.textContent = 'Fix the products marked above, then you can pay.';
    wrap.append(why);
  }
  async function run() {
    pay.disabled = true;
    let paymentStarted = false;
    let confirmed = false; // the order is recorded: the cart has closed and the confirmation is on screen
    const confirm = (confirmation) => {
      confirmed = true;
      closeLeaf();
      setShopTappedProduct(null); // the product's card, still open under the cart, closes by itself
      closeProductCard();
      try {
        showPurchaseConfirmation(confirmation, { wear: wearOwnedAvatar, wearPlace: MY_AVATARS_PLACE });
      } catch {
        // The order is recorded and a delivery link is shown only once: if the panel cannot be drawn, the same words and link go to the notice window.
        void showNotice({ title: confirmation.title, message: confirmation.message, copyText: confirmation.copyText });
      }
    };
    try {
      let shippingAddress;
      if (quote.lines.some((line) => line.requiresShippingAddress)) {
        pay.disabled = false;
        shippingAddress = await promptShippingAddress();
        if (!shippingAddress) return;
        pay.disabled = true;
      }
      const expected = Object.fromEntries(expectedPrices(quote));
      // #5784: the tab's door in the cart, which does for the cart what Buy does for one small product. A card is saved first when there is
      // none (the agreement is given there); then the cart goes on the tab, or the saved card is charged once for the tab and the cart. With
      // sales tax the server may ask for one ZIP, and a cart whose tax takes it to the card minimum by itself goes on to the sheet below.
      let tabTaxZip;
      if (tabView) {
        const capCents = quote.tabOffer.capCents ?? null;
        if (!quote.tabOffer.hasCard) {
          pay.disabled = false;
          const card = await askForTabCard({ capCents });
          if (card.outcome === 'cancelled') return;
          pay.disabled = true;
        }
        const tabbed = await buyOnTab({
          buy: (taxZip) => startBasketCheckout({ expected, payOnTab: true, taxZip }),
          askZip: askForTaxZip,
          // The saved card refused the charge that collects the tab: the tab's own window says so and takes another card, and the same
          // payment is made once more.
          askAnotherCard: async () => {
            pay.disabled = false;
            const card = await askForTabCard({ refused: true, capCents });
            if (card.outcome !== 'cancelled') pay.disabled = true;
            return card;
          },
        });
        if (tabbed.outcome === 'cancelled') return;
        if (tabbed.outcome === 'bought') {
          // What became the shopper's: the cart's priced lines in the order the server took them, less any it says are still in the cart.
          const priced = quote.lines.filter((line) => line.status === 'ok' && line.paysWithCard !== false);
          const took = priced.slice(0, priced.length - (tabbed.tab?.remaining || 0));
          const bought = [...took, ...(tabbed.freePurchases || [])];
          celebrateBoughtProducts(bought);
          refreshOwnedAfterPurchase();
          confirm(purchaseConfirmation({ purchases: bought, tabMessage: basketTabResult(tabbed.tab, formatPriceCents).message, money: formatPriceCents }));
          return;
        }
        tabTaxZip = tabbed.taxZip; // `use_card`: the ordinary card payment takes it, with the ZIP already typed
      }
      // #5140: first what each way of paying costs; when the server offers both, the sheet opens on the choice and the cart's one
      // payment is made for the way chosen, exactly as for one product. No choice is drawn while the payment switch is off.
      const asked = quote.choosesHowToPay && quote.totals?.totalCents > 0 ? await askPayWays((taxZip) => getBasketPayWays({ expected, shippingAddress, taxZip: taxZip ?? tabTaxZip }), askForTaxZip) : { ways: null };
      if (!asked) return;
      const paymentMethod = asked.ways ? await chooseHowToPay({ name: 'Your cart', ways: asked.ways }) : undefined;
      // #5116: a cart with a digital line and no address on file asks for the one ZIP, then goes ahead; cancelling stops it, nothing charged.
      const intent = await withTaxZip(async (taxZip) => {
        pay.disabled = true;
        try {
          return await startBasketCheckout({ expected, shippingAddress, taxZip: taxZip ?? asked.taxZip ?? tabTaxZip, paymentMethod });
        } catch (err) {
          abandonCheckoutSheet(); // the sheet the choice left open, if any: the payment it was waiting for was not made
          pay.disabled = false;
          throw err;
        }
      }, askForTaxZip);
      if (!intent) { abandonCheckoutSheet(); return; }
      // #5769: a cart of free products is taken at once; the server answers `requiresPayment: false`, with no payment to make.
      // #5924: so is a cart paid from the buyer's own seller earnings: the server took the money and wrote the orders in the one request, so
      // there is no payment to make here either. The sheet the choice left open is closed, and the confirmation says where the money came
      // from and carries the delivery links of anything shipped.
      if (intent.requiresPayment === false) {
        abandonCheckoutSheet();
        const taken = [...(intent.purchases || []), ...(intent.freePurchases || [])];
        celebrateBoughtProducts(taken);
        refreshOwnedAfterPurchase();
        confirm(purchaseConfirmation({
          purchases: taken,
          ...(intent.paidFromEarnings ? { paid: { cents: intent.totalCents, fromEarnings: true }, links: intent.deliveryConfirmUrls || [] } : {}),
          money: formatPriceCents,
        }));
        return;
      }
      paymentStarted = true; // from here a card can be charged, so "you were not charged" is no longer ours to say
      const finalized = await runBasketCheckoutFlow(intent, { totalCents: intent.totalCents, shippingCents: intent.shippingCents || 0, taxCents: intent.taxCents || 0, tabCents: intent.tabCents || 0, note: asked.bankOffNote });
      // #5140: a bank payment has started (or waits on its deposits): nothing is owned yet. The confirmation says what happens next, in
      // the bank's own words (the server took the products out of the cart when the payment started, and puts them back if it fails).
      if (finalized.bankPayment) {
        confirm(bankConfirmation(bankPaymentNotice(finalized.bankPayment)));
        return;
      }
      const bought = [...(finalized.purchases || []), ...(intent.freePurchases || [])];
      celebrateBoughtProducts(bought); // #5784: confetti where the products stand
      refreshOwnedAfterPurchase();
      // The delivery links of the shipped products are in the same confirmation, shown once (the server keeps only a hash of each).
      confirm(purchaseConfirmation({
        purchases: bought,
        paid: { cents: intent.totalCents, tabCents: intent.tabCents || 0 },
        links: finalized.deliveryConfirmUrls || [],
        money: formatPriceCents,
      }));
    } catch (err) {
      if (err.message !== 'Checkout cancelled.') {
        // #4461, #5784: a refusal that is about the person's own account (the session ended, the age and card step is not done) says so,
        // says nothing was charged (it comes before any payment exists), and then offers the step that fixes it. It was Buy's; paying is here now.
        const accountRefusal = paymentStarted ? null : buyTimeAccountRefusal(err, { requireLogin, requireVerification, currentAuthUser: () => currentAuthUser, setCurrentAuthUser });
        await showNotice({
          title: err.chargedClosed ? 'Your payment went through' : "Payment didn't go through",
          message: accountRefusal?.message || (!paymentStarted && err.body?.lines ? err.serverMessage : err.message) || "Couldn't complete this payment.",
          returnFocusEl: pay,
        });
        if (accountRefusal) await accountRefusal.fix().catch(() => {});
      }
    } finally {
      pay.disabled = false;
      if (!confirmed) repaint({ action: 'pay' }); // a cart that closed on its confirmation has nothing to redraw
    }
  }
  return wrap;
}

// #5969: the prices people saw at Add to cart, and the ones they accepted in the cart; every opening of the cart starts from them.
const seenPrices = new Map();

export function openBasketLeaf() {
  let token = 0;
  let lastQuote = null;
  const accepted = seenPrices;
  // #4750: every change redraws the whole basket, which used to drop a keyboard user's place onto the page behind it.
  // `focusOn` names the control that was pressed ({ instanceId, action }, or just { action: 'pay' }); it gets focus back
  // on the redrawn basket, or the nearest control still enabled in its row, or the first one.
  function restoreFocus(body, focusOn) {
    if (!focusOn) return;
    const row = focusOn.instanceId && [...body.querySelectorAll('.basket-row')].find((r) => r.dataset.instanceId === focusOn.instanceId);
    const scope = row || body;
    const enabled = (el) => el && !el.disabled;
    const exact = scope.querySelector(`[data-action="${focusOn.action}"]`);
    const target = (enabled(exact) && exact)
      || [...scope.querySelectorAll('button')].find(enabled)
      || [...body.querySelectorAll('button')].find(enabled);
    target?.focus();
  }
  async function paint(body, focusOn) {
    const mine = ++token;
    let result;
    let quote = null;
    let quoteError = null;
    try {
      result = await fetchBasket();
    } catch (err) {
      if (mine !== token) return;
      const failed = document.createElement('p');
      failed.className = 'orders-note error';
      failed.textContent = err.message || "Couldn't load your cart.";
      const retry = button('Try again', 'Try loading your cart again', () => paint(body, { action: 'retry' }), 'retry');
      body.replaceChildren(failed, retry);
      return;
    }
    if (mine !== token) return;
    if (!result.lines.length) {
      body.replaceChildren(emptyState(EMPTY_COPY.basket));
      if (focusOn) document.querySelector('.bud-leaf-close')?.focus();
      return;
    }
    try {
      // #4970: with shipping costs on, the server prices the basket for the buyer's saved address (the one price, shipping included).
      quote = await fetchBasketQuote(expectedPrices(lastQuote, accepted), { priceForMe: await loadShippingConfig() });
      lastQuote = quote;
    } catch (err) {
      quoteError = err.message || "Couldn't price your cart.";
    }
    if (mine !== token) return;
    const quoted = quoteLinesByInstance(quote);
    const onAccept = (instanceId, cents) => { rememberSeenPrice(accepted, instanceId, cents); paint(body, { instanceId, action: 'accept' }); };
    const list = document.createElement('div');
    list.className = 'basket-list';
    for (const group of groupBasketLines(result.lines)) {
      const section = document.createElement('section');
      section.className = 'basket-seller-group';
      const heading = document.createElement('h3');
      heading.className = 'basket-seller';
      heading.textContent = group.sellerName;
      section.append(heading);
      for (const line of group.lines) {
        section.append(lineRow(line, { maxQuantity: result.maxQuantity, onChange: (focusOn) => paint(body, focusOn), quoteLine: quoted.get(line.instanceId), quote, onAccept }));
      }
      list.append(section);
    }
    if (quoteError) {
      const failed = document.createElement('p');
      failed.className = 'orders-note error';
      failed.textContent = quoteError;
      list.prepend(failed);
    } else if (quote?.totals) {
      // #4710: nothing buyable is not a free basket. A zero total is not drawn, and Pay names an amount only when the
      // whole basket can be paid (a payable subset cannot be paid on its own).
      const view = basketPriceView(quote, formatPriceCents);
      const rows = basketModelRows(quote, formatPriceCents); // #5813: the one-card-charge line before the Total and the bank total after it, while the price model is on
      if (rows.discount) {
        const discount = document.createElement('p');
        discount.className = 'orders-note basket-discount';
        discount.textContent = rows.discount;
        list.append(discount);
      }
      if (view.total || view.totalNote) {
        const total = document.createElement('p');
        total.className = 'orders-note basket-total';
        total.textContent = view.total || view.totalNote;
        list.append(total);
      }
      if (rows.bank) {
        const bank = document.createElement('p');
        bank.className = 'orders-note basket-bank-total';
        bank.textContent = rows.bank;
        list.append(bank);
      }
      list.append(payControl(quote, (focusOn) => paint(body, focusOn)));
    }
    body.replaceChildren(list);
    restoreFocus(body, focusOn);
  }
  // #4970: the buyer's saved addresses changed, so which address the address step starts on (and so the price) may be another one: ask again.
  let stopListening = () => {};
  let openBody = null;
  openLeaf({
    id: 'basket',
    title: 'Cart',
    render: (body) => {
      const loading = document.createElement('p');
      loading.className = 'orders-note';
      loading.textContent = 'Loading your cart…';
      body.replaceChildren(loading);
      openBody = body;
      stopListening();
      stopListening = onSavedAddressesChange(() => {
        if (!openBody) return;
        // Keep a keyboard person's place across the redraw, like every other repaint here (#4750): the control that holds focus.
        const active = document.activeElement;
        const action = openBody.contains(active) ? active.dataset?.action : null;
        paint(openBody, action ? { instanceId: active.closest('.basket-row')?.dataset.instanceId, action } : undefined);
      });
      paint(body);
    },
    onClose: () => { token += 1; openBody = null; stopListening(); },
  });
}

// "Add to basket" on a product card. Resolves to a sentence for the card to show: what happened, or why not.
export async function addInstanceToBasket(instanceId, seenPriceCents) {
  await addToBasket(instanceId, 1);
  rememberSeenPrice(seenPrices, instanceId, seenPriceCents); // #5969: what the card said, for the cart to compare with when it opens
  return 'Added to your cart.';
}

// #4664: the petal is added when the server says a basket can be paid for, not before; until then (and when the answer
// cannot be read) the Shop stem is the one it always was.
// #5784: the answer can also arrive later (a first read that failed is asked again when a product card opens), so the petal is
// added whenever the cart turns on, once.
let cartPetalAdded = false;
function addCartPetal() {
  if (cartPetalAdded) return;
  cartPetalAdded = true;
  addBudPetals('shop', [{ id: 'basket', label: 'Cart', run: openBasketLeaf }]);
}
onBasketConfig(addCartPetal);
loadBasketConfig().then((enabled) => { if (enabled) addCartPetal(); });
