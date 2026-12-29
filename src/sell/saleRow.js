// One sale of one of the signed-in seller's products, with its Mark shipped and Refund actions. It
// is the row the product's own Sales panel (src/sell/mode.js) always drew, moved here unchanged so
// the Orders leaf (#3704, src/sell/ordersLeaf.js) shows exactly the same row: the same server
// routes, the same rules for when each action is offered, nothing about money changes.
// `onChanged` redraws the list after an action succeeds; `showProduct` adds the product's name
// (the leaf lists every product's sales together).
import { markPurchaseShipped, setPurchaseTracking, refundPurchase } from '../api.js';
import { showInlineActionStatus } from '../ui/inlineActionStatus.js';
import { confirmDestructive } from '../ui/confirmModal.js';
import { formatPriceCents } from '../main.js';
import { formatCentsExact, SHARE_UNITS_PER_CENT } from '../../shared/money.js'; // #5248
import { sellerKeepsCents, saleSummaryText } from './saleEarnings.js';
import { shippingAddressLine, addressRemovedText } from '../account/myPurchases.js';
import { disputeSentence } from './saleDispute.js'; // #4651
import { BANK_RETURNED_SALE_STATUS } from '../../shared/payment-copy.js'; // #5142
import { dateText, dateTimeText } from '../dateText.js';
import { tabRefundConfirmText } from './saleEarnings.js'; // #5814
import { orderOffersMessages, messageButtonText } from '../account/orderThreadText.js'; // #5602

// #4600: the two optional boxes a seller can fill when they ship an order (and later correct): who carried it and the
// number the buyer can follow it by. Both start empty, with their words in the box and as the accessible name.
function buildTrackingBoxes(carrier, trackingNumber) {
  const box = document.createElement('div');
  box.className = 'product-sale-row-tracking';
  // #4815: the box is about 170px wide beside Refund on a 320px phone, where "Tracking number (optional)" showed as
  // "Tracking number (op"; the box says the short words, the accessible name keeps "(optional)".
  const make = (label, value, max, shortWords) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'product-sale-row-tracking-input';
    input.maxLength = max;
    input.placeholder = shortWords;
    input.setAttribute('aria-label', label);
    input.value = value || '';
    return input;
  };
  const carrierInput = make('Carrier (optional)', carrier, 40, 'Carrier');
  const numberInput = make('Tracking number (optional)', trackingNumber, 64, 'Tracking number');
  box.append(carrierInput, numberInput);
  return { box, values: () => ({ carrier: carrierInput.value, trackingNumber: numberInput.value }) };
}


// #4340, #4982: a card order sends back 99% of what it is worth, and the server says how much. When items were bought
// together and the seller still has to ship the others, the part of shipping those need is kept, so the figure is not
// 99% of this line's total; say which it is, in the seller's terms.
// #5139: when the order carried the card companies' charge on top of the price, the row's total is larger than the price the
// 99% is taken on, so the note names that price and says the charge is not returned.
export function refundNote(purchase) {
  if (purchase.refundCents == null || purchase.refundCents === purchase.totalCents) return '';
  const cardChargeCents = Number(purchase.cardChargeCents) || 0;
  const kept = cardChargeCents > 0 ? `; the card companies keep their ${formatPriceCents(cardChargeCents)} charge` : '';
  if (purchase.refundCents === Math.round(purchase.totalCents * 0.99)) {
    return cardChargeCents > 0 ? ` (99% of the ${formatPriceCents(purchase.totalCents)} price${kept})` : ` (99% of ${formatPriceCents(purchase.totalCents)})`;
  }
  return ` (99% of the price, with the shipping the buyer\'s other products still need kept${kept})`;
}

export function buildSaleRow(purchase, { onChanged, showProduct = false, onMessage = null }) {
  const saleRow = document.createElement('div');
  saleRow.className = 'product-sale-row';
  const body = document.createElement('div');
  body.className = 'product-sale-row-body';
  if (showProduct && purchase.productName) {
    // #3704: the Orders leaf lists every product's sales together, so each row says which product.
    const product = document.createElement('div');
    product.className = 'product-sale-row-product';
    product.textContent = purchase.productName;
    body.appendChild(product);
  }
  const summary = document.createElement('div');
  summary.className = 'product-sale-row-summary';
  summary.textContent = saleSummaryText(purchase, formatPriceCents);
  body.appendChild(summary);
  const commission = document.createElement('div');
  commission.className = 'product-sale-row-commission';
  // #4585: a card sale says what the seller keeps; the host's higgles commission is not the seller's money.
  const keeps = sellerKeepsCents(purchase);
  commission.textContent = keeps == null
    // #5248: the host's share of one sale can be finer than a cent, and is shown as it is ("$0.005"); an order from before
    // the exact share carries whole cents only.
    ? `You earned ${formatCentsExact(purchase.builderShareUnits ?? (purchase.builderShareCents || 0) * SHARE_UNITS_PER_CENT, SHARE_UNITS_PER_CENT)}`
    : `You keep ${formatPriceCents(keeps)}`;
  body.appendChild(commission);
  const time = document.createElement('div');
  time.className = 'product-sale-row-time';
  time.textContent = dateTimeText(purchase.createdAt);
  body.appendChild(time);
  // #5187: the order's code, as the buyer's bank statement shows it, plain selectable text.
  if (purchase.orderCode) {
    const orderCode = document.createElement('div');
    orderCode.className = 'product-sale-row-order-code';
    orderCode.textContent = `Order ${purchase.orderCode}`;
    body.appendChild(orderCode);
  }
  // #4600: where to send it, from the order's own copy of the address the buyer gave, as plain selectable text (a
  // seller copies it onto a label). Nothing for a digital good, an older order, or one already refunded.
  const addressText = purchase.refundedAt ? null : shippingAddressLine(purchase.shippingAddress);
  if (addressText) {
    const shipTo = document.createElement('div');
    shipTo.className = 'product-sale-row-ship-to';
    shipTo.textContent = `Ship to ${addressText}`;
    body.appendChild(shipTo);
  } else if (!purchase.refundedAt && purchase.shippedAt && !purchase.isDigitalGood) {
    // #4636: a shipped order's address is cleared once it has settled, so say so instead of showing nothing.
    const gone = document.createElement('div');
    gone.className = 'product-sale-row-ship-to';
    gone.textContent = addressRemovedText(purchase.addressClearedAt);
    body.appendChild(gone);
  }
  // #4651: an order the buyer's bank has disputed says so, with the due date, as plain selectable text.
  if (purchase.dispute) {
    const disputed = document.createElement('div');
    disputed.className = 'product-sale-row-dispute';
    disputed.textContent = disputeSentence(purchase.dispute, {
      canAddTracking: !purchase.isDigitalGood && !purchase.trackingNumber && !!purchase.paymentIntentId,
      paidByBank: purchase.paymentMethod === 'bank', // #5142: a returned bank payment is not a dispute to answer
    });
    body.appendChild(disputed);
  }
  saleRow.appendChild(body);

  // #454: a physical (non-digital-good) real-money purchase holds
  // its payout until delivery is confirmed or 7 days after shipping
  // — this is the seller's own side of starting that fallback clock.
  // Neither a digital good (nothing to ship) nor a simulated
  // (higgles) sale (no real Stripe balance to ever hold) shows this.
  if (purchase.paymentIntentId && !purchase.isDigitalGood && !purchase.refundedAt) {
    const shipping = document.createElement('div');
    shipping.className = 'product-sale-row-shipping';
    if (purchase.deliveryConfirmedAt) {
      shipping.textContent = 'Delivery confirmed — this money is released to you.';
    } else if (purchase.shippedAt) {
      shipping.textContent = `Shipped ${dateText(purchase.shippedAt)} — released to you 7 days after shipping if not confirmed sooner.`;
      // #4600: the carrier and tracking number the buyer reads, with a way to add or correct them.
      const line = document.createElement('div');
      line.className = 'product-sale-row-tracking-line';
      const parts = [purchase.shippingCarrier, purchase.trackingNumber ? `Tracking ${purchase.trackingNumber}` : ''].filter(Boolean);
      line.textContent = parts.length ? parts.join(' · ') : 'No carrier or tracking number given.';
      shipping.appendChild(line);
      const editBtn = document.createElement('button');
      editBtn.className = 'product-sale-row-tracking-btn';
      editBtn.type = 'button';
      editBtn.textContent = parts.length ? 'Edit tracking' : 'Add tracking';
      editBtn.addEventListener('click', () => {
        const { box, values } = buildTrackingBoxes(purchase.shippingCarrier, purchase.trackingNumber);
        const saveBtn = document.createElement('button');
        saveBtn.className = 'product-sale-row-tracking-btn';
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save tracking';
        saveBtn.addEventListener('click', async () => {
          saveBtn.disabled = true;
          showInlineActionStatus(shipping, '');
          try {
            await setPurchaseTracking(purchase.purchaseId, values());
            await onChanged();
          } catch (err) {
            showInlineActionStatus(shipping, err.message || 'Couldn\'t save the tracking details.');
            saveBtn.disabled = false;
          }
        });
        editBtn.replaceWith(box, saveBtn);
        // #4750: the button that was pressed is gone; keyboard focus goes to the first box instead of the page.
        box.querySelector('input')?.focus();
      });
      shipping.appendChild(editBtn);
    } else {
      const trackingBoxes = buildTrackingBoxes('', '');
      shipping.appendChild(trackingBoxes.box);
      const shipBtn = document.createElement('button');
      shipBtn.className = 'product-sale-row-ship-btn';
      shipBtn.type = 'button';
      shipBtn.textContent = 'Mark shipped';
      shipBtn.addEventListener('click', async () => {
        shipBtn.disabled = true;
        showInlineActionStatus(shipping, '');
        try {
          await markPurchaseShipped(purchase.purchaseId, trackingBoxes.values());
          await onChanged();
        } catch (err) {
          // #3249: in the row, not alert() (a suppressed dialog is silent).
          showInlineActionStatus(shipping, err.message || 'Couldn\'t mark this purchase shipped.');
          shipBtn.disabled = false;
          // #4816: a 409 means the order changed since this row was drawn (marked shipped from another device). The row
          // reads the order again, so it shows what is true now (shipped, with the tracking the other device entered)
          // instead of offering a button that can only refuse again.
          if (err.status === 409) await onChanged();
        }
      });
      shipping.appendChild(shipBtn);
    }
    body.appendChild(shipping);
  }

  if (purchase.refundedAt) {
    const refundedLabel = document.createElement('div');
    refundedLabel.className = 'product-sale-row-refunded';
    // #5142: a bank payment the buyer's bank returned was not refunded by anyone, and says so.
    refundedLabel.textContent = purchase.paymentMethod === 'bank' && purchase.dispute ? BANK_RETURNED_SALE_STATUS : 'Refunded';
    saleRow.appendChild(refundedLabel);
  } else if (purchase.paidOutAt) {
    // #599: the backend now rejects a refund once paid_out_at is
    // set (that seller-share has already left the platform via a
    // real payout) — mirror that here instead of showing an active
    // button that would just 409.
    const paidOutLabel = document.createElement('div');
    paidOutLabel.className = 'product-sale-row-refunded';
    paidOutLabel.textContent = 'Paid out — contact support for a refund';
    saleRow.appendChild(paidOutLabel);
  } else if (purchase.noReturns) {
    // #4341: the seller turned returns off for this product and the server refuses a refund on it, so say that
    // here (and where to change it) instead of offering a button that can only refuse.
    const noReturnsLabel = document.createElement('div');
    noReturnsLabel.className = 'product-sale-row-refunded';
    noReturnsLabel.textContent = 'Returns are turned off for this product';
    saleRow.appendChild(noReturnsLabel);
  } else {
    const refundBtn = document.createElement('button');
    refundBtn.className = 'product-sale-row-refund-btn';
    refundBtn.type = 'button';
    refundBtn.textContent = 'Refund';
    refundBtn.addEventListener('click', async () => {
      let changedElsewhere = false;
      showInlineActionStatus(body, '');
      // Giving a buyer their money back cannot be taken back, so it is confirmed in the app's own modal (owner
      // decision "A destructive action is confirmed in its own in-app modal"); a refusal shows in that modal.
      const confirmed = await confirmDestructive({
        title: 'Refund this order?',
        // #4340: a card order sends back 99% of its total (the server says how much); say that figure.
        // #5814: an order on the buyer's tab, not yet collected, has its own question: nothing is sent back to a buyer who has paid nothing.
        message: purchase.onTab
          ? tabRefundConfirmText(purchase)
          : `Refund ${purchase.buyerLabel || 'the buyer'} ${formatPriceCents(purchase.refundCents ?? purchase.totalCents)}${refundNote(purchase)} for ${purchase.productName || 'this order'}? This can't be undone.`,
        confirmLabel: 'Refund',
        returnFocusEl: refundBtn,
        onConfirm: async () => {
          try {
            await refundPurchase(purchase.purchaseId);
          } catch (err) {
            // #4816: a 409 is the order having changed since this row was drawn (refunded or paid out from another device).
            if (err.status === 409) changedElsewhere = true;
            throw new Error(err.message || 'Couldn\'t refund this purchase.');
          }
        },
      });
      // After the person has read the refusal and closed the dialog, the row reads the order again.
      if (confirmed || changedElsewhere) await onChanged();
    });
    saleRow.appendChild(refundBtn);
  }
  // #5602: the Orders leaf passes onMessage, which opens this order's thread with the buyer. It is not drawn for an order that
  // moved no money (a free product), which the server would only refuse.
  if (onMessage && orderOffersMessages(purchase)) {
    const message = document.createElement('button');
    message.type = 'button';
    message.className = 'product-sale-row-message-btn';
    message.textContent = messageButtonText('seller');
    message.addEventListener('click', () => onMessage(purchase));
    saleRow.appendChild(message);
  }
  return saleRow;
}
