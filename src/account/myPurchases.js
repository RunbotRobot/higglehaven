// "My purchases" (#3197/#3198/#3199): row rendering for the account-menu panel.
// Kept out of menu.js so the plain-language wording is testable. Copy
// describes what the buyer sees, never internals.
import {
  createSellerFeedback, editSellerFeedback, deleteSellerFeedback,
  createProductReview, editProductReview, deleteProductReview,
} from '../api.js';
import {
  disputePromptText, isDigitalPurchase, disputeSuccessText, disputeErrorText, purchaseAfterDispute,
} from './disputeOutcome.js';

import { formatCents as money } from '../../shared/money.js'; // #4681
import { dateText } from '../dateText.js';
import { orderOffersMessages, messageButtonText } from './orderThreadText.js'; // #5602
import { orderAmountText } from '../shop/shippingDisplay.js'; // #4812
import { isTestPurchase, TEST_PURCHASE_NOTE, isOnTab, ON_TAB_NOTE } from './testPurchase.js'; // #5120, #5814
import { bankPaymentWaitingLine, BANK_PAYMENT_WAITING_NOTE, BANK_EARLY_USE_NOTE, BANK_RETURNED_ORDER_STATUS, BANK_OFF_AFTER_RETURN_NOTE } from '../../shared/payment-copy.js'; // #5140, #5141
import { tabOwedNote } from '../../shared/tab-copy.js'; // #5135

// #4617: the heading over the lines of one basket order ("One order · 3 products · $42.00"): the products counted by
// line and the total of what was paid across them. Pure, so the wording is testable.
// #4772: a rating is a choice with consequences for the seller and the next shopper, so a new one starts with nothing
// chosen and Save refuses until it is; an existing rating being edited keeps its own value.
const RATING_CHOICE_NEEDED = 'Choose a rating.';
function fillRatingOptions(select, existingRating) {
  if (existingRating == null) {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Choose a rating';
    select.appendChild(none);
  }
  for (let n = 5; n >= 1; n -= 1) {
    const option = document.createElement('option');
    option.value = String(n);
    option.textContent = `${n} ${n === 1 ? 'star' : 'stars'}`;
    select.appendChild(option);
  }
  select.value = existingRating == null ? '' : String(existingRating);
}

// #5139: the figure is what was paid for the order. `chargedCents` is that for each purchase (its price, plus the card
// companies' charge when a card payment carried one); an order from a server that does not send it yet reads its total.
export function basketHeadText(purchases) {
  const count = purchases.length;
  const total = purchases.reduce((sum, p) => sum + (p.chargedCents ?? p.totalCents ?? 0), 0);
  // #5564: the sales tax the order carried is named beside the price, in the same words each row uses (orderAmountText).
  const tax = purchases.reduce((sum, p) => sum + (Number.isInteger(p.taxCents) && p.taxCents > 0 ? p.taxCents : 0), 0);
  return `One order · ${count} ${count === 1 ? 'product' : 'products'} · ${money(total)}${tax > 0 ? ` + ${money(tax)} Washington sales tax` : ''}`;
}

// #4636: what a view says where an order's address copy has been cleared; the date is when it was removed (older orders
// have none, and then the line says only that it is gone).
export function addressRemovedText(clearedAt) {
  const day = dateText(clearedAt);
  return day ? `Address removed on ${day}` : 'Address no longer kept';
}

// #4599: the address an order was bought for, on one line, in the order it is read aloud. Null for a digital good or an
// order made before addresses were asked for.
export function shippingAddressLine(address) {
  if (!address) return null;
  const place = [address.city, [address.region, address.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [address.name, address.line1, address.line2, place, address.country].filter(Boolean).join(', ');
}

export function purchaseStatusText(purchase) {
  // #5141: cancelled because their bank took the payment back. Not "Refunded": nothing came back to them from us.
  if (purchase.bankReturn) return BANK_RETURNED_ORDER_STATUS;
  if (purchase.refundedAt) return 'Refunded';
  if (isDigitalPurchase(purchase)) return 'Digital: ready';
  if (purchase.shippedAt) return 'Shipped';
  // #4823: the seller cannot ship right now; no reason is given and the word suspended is never used.
  if (purchase.sellerCannotShip) return 'Order placed · The seller cannot ship it right now';
  return 'Order placed';
}

// #4600: "Royal Mail · Tracking RM123456789GB" for a shipped order that has either; empty otherwise.
export function purchaseTrackingText(purchase) {
  if (!purchase.shippedAt || purchase.refundedAt) return '';
  return [purchase.shippingCarrier, purchase.trackingNumber ? `Tracking ${purchase.trackingNumber}` : ''].filter(Boolean).join(' · ');
}

const stars = (rating) => '★'.repeat(rating) + '☆'.repeat(5 - rating);

// Plain words for the failures a buyer can actually hit; anything else shows
// the server's own message. A rate-limit 429 needs no case here: apiError
// already words it with the limit and when it lifts (#3275).
function feedbackErrorText(err) {
  if (err.status === 409) return 'That changed while you were editing, so we reloaded it. Check and try again.';
  if (err.status === 403) return "That feedback isn't yours to change.";
  return err.message || 'Couldn\'t save your feedback. Try again.';
}

function button(label, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'my-purchase-action';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

// #5140: a bank payment still on its way, listed above the orders. It is not an order yet (nothing to rate, track or
// report), so it is a name, what is being paid and one line saying how long a bank takes. `payment` is one entry of
// `bankPayments` from GET /api/purchases/mine.
export function bankPaymentWaitingNameText(payment) {
  const more = (payment.productCount ?? 1) - 1;
  if (more > 0) return `${payment.productName} and ${more} more`;
  return (payment.quantity ?? 1) > 1 ? `${payment.productName} · Qty ${payment.quantity}` : payment.productName;
}
// #5141: an avatar or animation in it is already theirs to use; the row says so and what happens if the payment fails.
export function bankPaymentWaitingNoteText(payment) {
  return payment.usableNow ? `${BANK_PAYMENT_WAITING_NOTE} ${BANK_EARLY_USE_NOTE}` : BANK_PAYMENT_WAITING_NOTE;
}
export function createBankPaymentRow(payment) {
  const row = document.createElement('div');
  row.className = 'my-purchase-row my-purchase-bank-waiting';
  const name = document.createElement('div');
  name.className = 'my-purchase-name';
  name.textContent = bankPaymentWaitingNameText(payment);
  const meta = document.createElement('div');
  meta.className = 'my-purchase-meta';
  const started = dateText(payment.startedAt);
  meta.textContent = [bankPaymentWaitingLine(payment.amountCents), started].filter(Boolean).join(' · ');
  const note = document.createElement('div');
  note.className = 'my-purchase-note';
  note.textContent = bankPaymentWaitingNoteText(payment);
  row.append(name, meta, note);
  return row;
}

// #5135: the tab still owed, listed above the orders. Its products are the shopper's already and are not orders yet (nothing to
// rate or report), so it is a head line with what is owed, one line for each product with its price (and its sales tax, named),
// and one sentence saying when the card is charged. `tab` is `tab` from GET /api/purchases/mine. Pure text first, so it is testable.
export function tabOwedHeadText(tab) {
  return `On your tab · ${money(tab.owedCents)}`;
}
export function tabOwedLineText(line) {
  return [line.productName, line.sellerName, dateText(line.createdAt), orderAmountText({ totalCents: line.priceCents, taxCents: line.taxCents }, money)].filter(Boolean).join(' · ');
}
export function createTabOwedRow(tab) {
  const row = document.createElement('div');
  row.className = 'my-purchase-row my-purchase-tab-owed';
  const name = document.createElement('div');
  name.className = 'my-purchase-name';
  name.textContent = tabOwedHeadText(tab);
  row.appendChild(name);
  for (const line of tab.lines || []) {
    const meta = document.createElement('div');
    meta.className = 'my-purchase-meta';
    meta.textContent = tabOwedLineText(line);
    row.appendChild(meta);
  }
  const note = document.createElement('div');
  note.className = 'my-purchase-note';
  note.textContent = tabOwedNote(tab.state, tab.minimumCents, money, { capCents: tab.capCents ?? null }); // #5813: the model's words while it is on
  row.appendChild(note);
  return row;
}

// callbacks: { onChanged(updatedPurchase) } -- a local update from the API's
// own response; { onReload() } -- re-fetch the list from the server (after a
// delete, or a 409, when the local copy can't be trusted). `dispute(purchaseId)`
// is the "Report a problem" API call (#3199), passed in by menu.js; without it
// no such control is offered.
export function createPurchaseRow(purchase, { onChanged = () => {}, onReload = () => {}, dispute = null } = {}) {
  const row = document.createElement('div');
  row.className = 'my-purchase-row';
  row.dataset.purchaseId = purchase.purchaseId;
  const name = document.createElement('div');
  name.className = 'my-purchase-name';
  name.textContent = purchase.productName;
  const meta = document.createElement('div');
  meta.className = 'my-purchase-meta';
  const date = dateText(purchase.createdAt);
  const renderMeta = () => {
    meta.textContent = `${purchase.sellerName} · ${date} · Qty ${purchase.quantity} · ${orderAmountText(purchase, money)} · ${purchaseStatusText(purchase)}`;
  };
  renderMeta();
  row.append(name, meta);
  // #5187: the code a bank statement shows after the name, plain selectable text so it can be copied.
  if (purchase.orderCode) {
    const code = document.createElement('div');
    code.className = 'my-purchase-meta my-purchase-order-code';
    code.textContent = `Order ${purchase.orderCode}`;
    row.appendChild(code);
  }
  // #4599: where it was sent, from the order's own copy.
  const addressText = shippingAddressLine(purchase.shippingAddress);
  if (addressText) {
    const ship = document.createElement('div');
    ship.className = 'my-purchase-meta my-purchase-ship-to';
    ship.textContent = `Ships to ${addressText}`;
    row.appendChild(ship);
  } else if (purchase.addressClearedAt) {
    const gone = document.createElement('div');
    gone.className = 'my-purchase-meta my-purchase-ship-to';
    gone.textContent = addressRemovedText(purchase.addressClearedAt);
    row.appendChild(gone);
  }
  // #5141: while that return holds paying by bank off for the account, the order says so, why, and what lifts it.
  if (purchase.bankReturn?.bankOff) {
    const bankOff = document.createElement('div');
    bankOff.className = 'my-purchase-note my-purchase-bank-off';
    bankOff.textContent = BANK_OFF_AFTER_RETURN_NOTE;
    row.appendChild(bankOff);
  }
  // #5120: an order made on the no-card path (an admin buying from a seller without finished payouts) says so.
  if (isTestPurchase(purchase)) {
    const test = document.createElement('div');
    test.className = 'my-purchase-meta my-purchase-test';
    test.textContent = TEST_PURCHASE_NOTE;
    row.appendChild(test);
  }
  // #5814: an order bought on a tab that has not been collected yet says so, in the same place.
  if (isOnTab(purchase)) {
    const onTab = document.createElement('div');
    onTab.className = 'my-purchase-meta my-purchase-test';
    onTab.textContent = ON_TAB_NOTE;
    row.appendChild(onTab);
  }
  // #4600: once shipped, the carrier and tracking number the seller gave, as plain selectable text.
  const trackingText = purchaseTrackingText(purchase);
  if (trackingText) {
    const tracking = document.createElement('div');
    tracking.className = 'my-purchase-meta my-purchase-tracking';
    tracking.textContent = trackingText;
    row.appendChild(tracking);
  }

  const feedbackArea = document.createElement('div');
  feedbackArea.className = 'my-purchase-feedback';
  row.appendChild(feedbackArea);

  const status = document.createElement('div');
  status.className = 'my-purchase-feedback-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  function showSummary() {
    feedbackArea.textContent = '';
    if (purchase.feedback) {
      const summary = document.createElement('div');
      summary.className = 'my-purchase-feedback-summary';
      summary.textContent = `Your feedback: ${stars(purchase.feedback.rating)}${purchase.feedback.text ? ` "${purchase.feedback.text}"` : ''}`;
      const actions = document.createElement('div');
      actions.className = 'my-purchase-actions';
      actions.append(
        button('Edit feedback', () => showForm()),
        button('Delete feedback', () => remove()),
      );
      feedbackArea.append(summary, actions);
    } else if (purchase.canLeaveFeedback) {
      const actions = document.createElement('div');
      actions.className = 'my-purchase-actions';
      actions.append(button('Rate this seller', () => showForm()));
      feedbackArea.appendChild(actions);
    }
    feedbackArea.appendChild(status);
  }

  async function remove() {
    status.textContent = '';
    // #4758: deleting is confirmed in the shared in-app modal, which shows the server's refusal if there is one. Loaded
    // here, not at the top, so this file's wording helpers stay importable without the modal's page elements.
    const { confirmDestructive } = await import('../ui/confirmModal.js');
    let refused = null;
    const deleted = await confirmDestructive({
      title: 'Delete your feedback?',
      message: 'Your rating and comment for this seller will be removed.',
      confirmLabel: 'Delete feedback',
      onConfirm: async () => {
        try { await deleteSellerFeedback(purchase.purchaseId); } catch (err) { refused = err; throw new Error(feedbackErrorText(err)); }
      },
    });
    if (refused?.status === 409) onReload();
    if (!deleted) return;
    onReload(); // whether it can be rated again is the server's call
  }

  function showForm() {
    feedbackArea.textContent = '';
    const form = document.createElement('form');
    form.className = 'my-purchase-feedback-form';
    const label = document.createElement('label');
    label.textContent = 'Rating ';
    const select = document.createElement('select');
    select.name = 'rating';
    select.setAttribute('aria-label', 'Rating');
    fillRatingOptions(select, purchase.feedback ? purchase.feedback.rating : null);
    label.appendChild(select);
    const text = document.createElement('textarea');
    text.name = 'text';
    text.maxLength = 280;
    text.rows = 3;
    text.placeholder = 'Add a comment (optional)';
    text.setAttribute('aria-label', 'Comment');
    text.value = purchase.feedback?.text || '';
    const actions = document.createElement('div');
    actions.className = 'my-purchase-actions';
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'my-purchase-action';
    save.textContent = 'Save feedback';
    actions.append(save, button('Cancel', () => showSummary()));
    form.append(label, text, actions, status);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      status.textContent = '';
      if (!select.value) { status.textContent = RATING_CHOICE_NEEDED; return; } // #4772
      save.disabled = true;
      const input = { rating: Number(select.value), text: text.value.trim() };
      try {
        const feedback = purchase.feedback
          ? await editSellerFeedback(purchase.purchaseId, input)
          : await createSellerFeedback(purchase.purchaseId, input);
        purchase = { ...purchase, canLeaveFeedback: false, feedback: { rating: feedback.rating, text: feedback.text } };
        onChanged(purchase);
        showSummary();
      } catch (err) {
        save.disabled = false;
        status.textContent = feedbackErrorText(err);
        if (err.status === 409) onReload();
      }
    });
    feedbackArea.appendChild(form);
    select.focus();
  }

  // #3775: rating the product is one-to-one with this order (owner, 2026-11-18): "Rate this
  // product" beside "Rate this seller", the rating shown here once given, and changed or
  // removed here. The server records it against this exact order.
  const productArea = document.createElement('div');
  productArea.className = 'my-purchase-feedback my-purchase-product-rating';
  row.appendChild(productArea);
  const productStatus = document.createElement('div');
  productStatus.className = 'my-purchase-feedback-status';
  productStatus.setAttribute('role', 'status');
  productStatus.setAttribute('aria-live', 'polite');

  function showProductSummary() {
    productArea.textContent = '';
    if (purchase.productReview) {
      const summary = document.createElement('div');
      summary.className = 'my-purchase-feedback-summary';
      summary.textContent = `Your rating of this product: ${stars(purchase.productReview.rating)}${purchase.productReview.text ? ` "${purchase.productReview.text}"` : ''}`;
      const actions = document.createElement('div');
      actions.className = 'my-purchase-actions';
      actions.append(
        button('Edit product rating', () => showProductForm()),
        button('Delete product rating', () => removeProductRating()),
      );
      productArea.append(summary, actions);
    } else if (purchase.canReviewProduct) {
      const actions = document.createElement('div');
      actions.className = 'my-purchase-actions';
      actions.append(button('Rate this product', () => showProductForm()));
      productArea.appendChild(actions);
    }
    productArea.appendChild(productStatus);
  }

  async function removeProductRating() {
    productStatus.textContent = '';
    // #4758: same in-app confirmation as the seller feedback above.
    const { confirmDestructive } = await import('../ui/confirmModal.js');
    const deleted = await confirmDestructive({
      title: 'Delete your product rating?',
      message: 'Your star rating and comment will be removed from this product.',
      confirmLabel: 'Delete rating',
      onConfirm: async () => {
        try { await deleteProductReview(purchase.templateId, purchase.productReview.reviewId); } catch (err) { throw new Error(feedbackErrorText(err)); }
      },
    });
    if (!deleted) return;
    document.dispatchEvent(new CustomEvent('higglehaven:orders-changed'));
    onReload();
  }

  function showProductForm() {
    productArea.textContent = '';
    const form = document.createElement('form');
    form.className = 'my-purchase-feedback-form';
    const label = document.createElement('label');
    label.textContent = 'Product rating ';
    const select = document.createElement('select');
    select.name = 'rating';
    select.setAttribute('aria-label', 'Product rating');
    fillRatingOptions(select, purchase.productReview ? purchase.productReview.rating : null);
    label.appendChild(select);
    const text = document.createElement('textarea');
    text.name = 'text';
    text.maxLength = 280;
    text.rows = 3;
    text.placeholder = 'Add a comment (optional)';
    text.setAttribute('aria-label', 'Product comment');
    text.value = purchase.productReview?.text || '';
    const actions = document.createElement('div');
    actions.className = 'my-purchase-actions';
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'my-purchase-action';
    save.textContent = 'Save product rating';
    actions.append(save, button('Cancel', () => showProductSummary()));
    form.append(label, text, actions, productStatus);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      productStatus.textContent = '';
      if (!select.value) { productStatus.textContent = RATING_CHOICE_NEEDED; return; } // #4772
      save.disabled = true;
      const input = { rating: Number(select.value), text: text.value.trim() };
      try {
        const review = purchase.productReview
          ? await editProductReview(purchase.templateId, purchase.productReview.reviewId, input)
          : await createProductReview(purchase.templateId, { ...input, text: input.text || undefined, purchaseId: purchase.purchaseId });
        purchase = { ...purchase, canReviewProduct: false, productReview: { reviewId: review.reviewId, rating: review.rating, text: review.text } };
        onChanged(purchase);
        document.dispatchEvent(new CustomEvent('higglehaven:orders-changed'));
        showProductSummary();
      } catch (err) {
        save.disabled = false;
        productStatus.textContent = feedbackErrorText(err);
      }
    });
    productArea.appendChild(form);
    select.focus();
  }

  // "Report a problem" (#3199): a two-step inline confirm (a dispute can move
  // real money), a confirm button that disables while the request is in flight
  // so a double click sends one request, and a plain-words outcome afterwards.
  const disputeArea = document.createElement('div');
  disputeArea.className = 'my-purchase-dispute';
  const disputeNote = document.createElement('div');
  disputeNote.className = 'my-purchase-note';
  disputeNote.setAttribute('role', 'status');
  disputeNote.setAttribute('aria-live', 'polite');
  disputeNote.hidden = true;

  function showDisputeIdle() {
    disputeArea.textContent = '';
    if (purchase.canDispute && dispute) {
      const actions = document.createElement('div');
      actions.className = 'my-purchase-actions';
      const reportBtn = button('Report a problem', () => showDisputeConfirm());
      reportBtn.classList.add('my-purchase-dispute-btn');
      actions.appendChild(reportBtn);
      disputeArea.appendChild(actions);
    }
    disputeArea.appendChild(disputeNote);
  }

  function showDisputeConfirm() {
    disputeArea.textContent = '';
    disputeNote.hidden = true;
    const confirmBox = document.createElement('div');
    confirmBox.className = 'my-purchase-confirm';
    const prompt = document.createElement('span');
    prompt.textContent = disputePromptText(purchase);
    const yesBtn = button('Yes, report it', () => sendDispute(yesBtn, noBtn));
    yesBtn.classList.add('my-purchase-dispute-confirm-btn');
    const noBtn = button('Never mind', () => showDisputeIdle());
    noBtn.classList.add('my-purchase-dispute-cancel-btn');
    confirmBox.append(prompt, yesBtn, noBtn);
    disputeArea.append(confirmBox, disputeNote);
    yesBtn.focus();
  }

  let disputeInFlight = false;
  async function sendDispute(yesBtn, noBtn) {
    if (disputeInFlight) return;
    disputeInFlight = true;
    yesBtn.disabled = true;
    noBtn.disabled = true;
    try {
      const result = await dispute(purchase.purchaseId);
      // A refund turns this row into a "Refunded" one (and takes the rating
      // option away, as the server's list would); a non-refund keeps the
      // order as it was but stops offering the same button again.
      purchase = purchaseAfterDispute(purchase, result);
      onChanged(purchase);
      renderMeta();
      showSummary();
      showProductSummary();
      document.dispatchEvent(new CustomEvent('higglehaven:orders-changed'));
      showDisputeIdle();
      disputeNote.textContent = disputeSuccessText(result);
      disputeNote.hidden = false;
    } catch (err) {
      disputeInFlight = false;
      showDisputeIdle();
      disputeNote.textContent = disputeErrorText(err);
      disputeNote.hidden = false;
    }
  }

  // #5602: a buyer can message the seller about an order that moved money. The thread is a leaf of the bud, so this
  // panel steps aside for it and "Back to my purchases" opens it again.
  if (orderOffersMessages(purchase, isTestPurchase)) {
    const message = document.createElement('button');
    message.type = 'button';
    message.className = 'my-purchase-message-btn';
    message.textContent = messageButtonText('buyer');
    message.addEventListener('click', async () => {
      const { openOrderThreadLeaf } = await import('./orderThread.js');
      document.getElementById('my-purchases-close-btn')?.click();
      openOrderThreadLeaf({ purchaseId: purchase.purchaseId }, { back: { label: 'Back to my purchases', open: () => document.getElementById('my-purchases-btn')?.click() } });
    });
    row.appendChild(message);
  }

  row.appendChild(disputeArea);
  showDisputeIdle();
  showSummary();
  showProductSummary();
  return row;
}
