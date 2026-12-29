// #3877 (interface week, #3539): the emails a person receives look and sound like higglehaven.
// One small layout for all of them: the wordmark as lettering (no image has to load for the email
// to make sense), the pale green and yellow of src/tokens.css as inline values (mail clients do
// not load stylesheets), one sans family with safe fallbacks, generous space, and a plain-text part
// that reads well on its own. The first line says what happened and what, if anything, to do.
// Words: "lándlet" with the accent (never "land", "plot" or "lot"), no internals, no issue numbers.
// Only the look and the words live here: every link, token, amount and recipient stays with the
// code that sends the email.
import { formatCents } from '../../shared/money.js'; // #4681
import { PAID_BY_BANK, bankSavedLine } from '../../shared/payment-copy.js'; // #5142

const INK = '#16240a';
const INK_SOFT = '#566249'; // ink at about 70% over the panel, as a flat colour
const PALE_GREEN = '#d6e8be';
const PANEL = '#faf0c7';
const BRAND_GREEN = '#6ca42e';
const YELLOW = '#f6d65c';
const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function escapeEmailHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// `heading`: the first line, what happened. `paragraphs`: plain strings (escaped here).
// `action`: { label, url } for the one thing to do, shown as a button and again as a plain
// link under it (so it can be copied). `footnote`: the small print (expiry, "ignore this").
export function renderEmail({ heading, paragraphs = [], action = null, footnote = '' }) {
  const paras = paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:${INK};">${escapeEmailHtml(p)}</p>`).join('');
  const button = action
    ? `<p style="margin:22px 0 10px;"><a href="${escapeEmailHtml(action.url)}" style="display:inline-block;padding:12px 26px;border-radius:22px 4px 22px 4px;background:${YELLOW};color:${INK};font-size:16px;font-weight:600;text-decoration:none;">${escapeEmailHtml(action.label)}</a></p>`
      + `<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:${INK_SOFT};word-break:break-all;">Or open this link: <a href="${escapeEmailHtml(action.url)}" style="color:${BRAND_GREEN};">${escapeEmailHtml(action.url)}</a></p>`
    : '';
  const small = footnote
    ? `<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:${INK_SOFT};">${escapeEmailHtml(footnote)}</p>`
    : '';
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:0;background:${PALE_GREEN};">`
    + `<div style="padding:24px 12px;background:${PALE_GREEN};font-family:${FONT};">`
    + `<div style="max-width:520px;margin:0 auto;padding:28px 26px;border-radius:30px 6px 30px 6px;background:${PANEL};">`
    + `<p style="margin:0 0 20px;font-size:22px;font-weight:700;letter-spacing:0.3px;color:${BRAND_GREEN};">higglehaven</p>`
    + `<h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;font-weight:600;color:${INK};">${escapeEmailHtml(heading)}</h1>`
    + `${paras}${button}${small}`
    + `</div></div></body></html>`;
  const text = [
    heading,
    ...paragraphs,
    ...(action ? [`${action.label}: ${action.url}`] : []),
    ...(footnote ? [footnote] : []),
    '— higglehaven',
  ].join('\n\n');
  return { html, text };
}

// The three emails a person can receive. Each returns { subject, html, text }.
export function verifyEmailMessage(verifyUrl) {
  return {
    subject: 'Confirm your higglehaven email',
    ...renderEmail({
      heading: 'Confirm your email to finish setting up your account',
      paragraphs: ['Welcome to higglehaven! One tap confirms this is your email address.'],
      action: { label: 'Confirm my email', url: verifyUrl },
      footnote: "This link works for 24 hours. If you didn't sign up, you can ignore this email.",
    }),
  };
}

// #4830 follow-up (found by the #4816 walk): a person is told, at the address that already belonged to the account, when its email or
// its password is changed, so a change they did not make is seen by the one who owns the account. The new address is shown with
// the middle of its name hidden (a***@example.com), enough to recognise and not the whole address.
export function maskEmailForNotice(email) {
  const [name = '', domain = ''] = String(email).split('@');
  if (!domain) return 'a new address';
  return `${name.slice(0, 1)}***@${domain}`;
}

export function emailChangedNotice(newEmail, undoUrl = null) {
  return {
    subject: 'The email on your higglehaven account was changed',
    ...renderEmail({
      heading: 'The email on your higglehaven account was changed',
      paragraphs: [
        `Your account's email was changed to ${maskEmailForNotice(newEmail)}. From now on, messages about the account go there instead of here.`,
        'If you made this change, there is nothing to do.',
        undoUrl
          ? "If you didn't, the button below puts this address back on the account. It works once, for 72 hours. Using it signs out every device, and you then choose a new password with a link we send here."
          : "If you didn't, sign in and change your password: that signs out every other device. An assistant in the app's Help can lend a hand.",
      ],
      action: undoUrl ? { label: 'Put this address back', url: undoUrl } : null,
      footnote: 'This notice went to the address the account had until now.',
    }),
  };
}

// #4866: the address that was removed is told, in one plain sentence, that the change was undone. No link: an undo is not undone.
export function emailChangeUndoneNotice() {
  return {
    subject: 'An email change on a higglehaven account was undone',
    ...renderEmail({
      heading: 'An email change was undone',
      paragraphs: ['The email change on this higglehaven account was undone, so this address is no longer on it.'],
    }),
  };
}

export function passwordChangedNotice() {
  return {
    subject: 'Your higglehaven password was changed',
    ...renderEmail({
      heading: 'Your higglehaven password was changed',
      paragraphs: [
        'The password for your account was changed, and every other device was signed out.',
        'If you made this change, there is nothing to do.',
        "If you didn't, use \"Forgot password\" on the sign-in page to choose a new one, and ask an assistant in the app's Help for a hand.",
      ],
    }),
  };
}

// #4866: the same event by the other door. A password reset by the emailed link is told to the account's address too, since
// someone with the mailbox for a moment is no different from someone with the password (Parity across sibling surfaces).
export function passwordWasResetNotice() {
  return {
    subject: 'Your higglehaven password was reset',
    ...renderEmail({
      heading: 'Your higglehaven password was reset',
      paragraphs: [
        'The password for your account was reset with the emailed link, and every device was signed out.',
        'If you made this change, there is nothing to do.',
        "If you didn't, use \"Forgot password\" on the sign-in page to choose a new one, and ask an assistant in the app's Help for a hand.",
      ],
    }),
  };
}

export function passwordResetMessage(resetUrl) {
  return {
    subject: 'Choose a new higglehaven password',
    ...renderEmail({
      heading: 'Someone asked to reset the password for this higglehaven account',
      paragraphs: ['If that was you, choose a new password here.'],
      action: { label: 'Choose a new password', url: resetUrl },
      footnote: "This link works for 1 hour. If you didn't ask for this, ignore this email and your password stays as it is.",
    }),
  };
}

export function soldOutMessage(productName, count) {
  const plural = count === 1 ? 'instance has' : 'instances have';
  const line = `"${productName}" just sold out — ${count} placed ${plural} been removed from your lándlet.`;
  const rendered = renderEmail({
    heading: `"${productName}" just sold out`,
    paragraphs: [`${count} placed ${plural} been removed from your lándlet.`],
  });
  return { subject: `"${productName}" just sold out`, html: rendered.html, text: rendered.text, line };
}

const emailMoney = formatCents; // #4681: the one formatter

// #4617: one receipt for a basket that held products from several sellers: a line per seller naming what was bought
// from them, then the total. `sections`: [{ sellerName, lines: [{ name, quantity, totalCents }] }].
// #5116: `taxCents` (0 while sales tax is off) is the Washington sales tax inside the total; it is itemised as its own line, as Washington
// requires on a receipt, so the lines above and the tax add up to the total.
// #5142: `payment` is how it was paid, `{ method, bankDiscountCents, priceModel }` (left out, or a card: the receipt is as it was; `priceModel`,
// #5813, is true when the order was priced by the bank-price model, which changes how the saving is named). A bank
// payment says so and says what it did not cost, named as the card companies' charge; and its order code is given without the
// sentence about a card statement, which a bank payment does not appear on.
export function basketReceiptMessage(sections, totalCents, orderCode = null, taxCents = 0, payment = null) {
  const byBank = payment?.method === 'bank';
  const count = sections.reduce((n, section) => n + section.lines.length, 0);
  const paragraphs = sections.map((section) => {
    const items = section.lines.map((l) => `${l.name} × ${l.quantity} (${emailMoney(l.totalCents)})`).join(', ');
    return `From ${section.sellerName}: ${items}.`;
  });
  if (Number.isInteger(taxCents) && taxCents > 0) paragraphs.push(`Washington sales tax: ${emailMoney(taxCents)}.`);
  paragraphs.push(`Total paid: ${emailMoney(totalCents)}.`);
  // #5924: an order paid from the buyer's own seller earnings says so; no card or bank moved, so nothing is said of either.
  const fromEarnings = payment?.method === 'earnings';
  if (fromEarnings) paragraphs.push('You paid from your earnings on higglehaven.');
  if (byBank) {
    const saved = Number.isInteger(payment.bankDiscountCents) && payment.bankDiscountCents > 0 ? ` ${bankSavedLine(payment.bankDiscountCents, { priceModel: payment.priceModel === true })}` : ''; // #5813
    paragraphs.push(`${PAID_BY_BANK}${saved}`);
  }
  // #5187: the code that follows the name on a card statement, so a charge can be matched to this order.
  if (orderCode) paragraphs.push(byBank || fromEarnings ? `Order ${orderCode}.` : `Order ${orderCode}. The same code follows higglehaven on your card statement.`);
  const heading = `Your order: ${count} ${count === 1 ? 'product' : 'products'} from ${sections.length} ${sections.length === 1 ? 'seller' : 'sellers'}`;
  return {
    subject: 'Your higglehaven order',
    ...renderEmail({
      heading,
      paragraphs,
      footnote: 'Each seller sends their own part. Find every order under My purchases.',
    }),
  };
}
