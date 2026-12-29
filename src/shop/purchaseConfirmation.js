// #5804 (owner, 2026-12-26: "When I buy a product, the product details popup should disappear. We should probably show some kind of
// followup confirmation of the purchase."): what the one confirmation after a purchase says. Pure, so the words are unit-tested; the
// panel that shows them is src/shop/purchaseConfirmationPanel.js, and the cart's pay control (src/shop/basketLeaf.js) calls both.
//
// It says what became the person's, what was charged and how, and the one next thing for that kind of product. It never says more than
// happened (#5798, a purchase whose card said "equippable avatar" and granted nothing): every word comes from the ORDER the server
// recorded (its own name and kind), never from the card that was open, and "wear it" is offered only for a kind the order grants.

const NAMES_SHOWN = 3;
const FALLBACK_NAME = 'Your product';
export const CONFIRMATION_TITLE = 'Purchase complete';
// Where a bought avatar or animation is, in the words the page itself uses for the way there (Settings, its Shop tab, the section's name).
export const MY_AVATARS_PLACE = 'Settings, on the Shop tab, under My avatars';
export const MY_ANIMATIONS_PLACE = 'Settings, on the Shop tab, under My animations';

function nameList(names) {
  if (names.length <= 1) return names[0] ?? '';
  const shown = names.slice(0, NAMES_SHOWN);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

// One entry per product, in the order bought, its quantities added up. Takes the server's purchases (`productName`, `productKind`,
// `isDigitalGood`) and, for a cart that went on the tab, the quote's lines (`productName`, `productKind`, `requiresShippingAddress`).
export function boughtThings(purchases) {
  const byKey = new Map();
  for (const p of Array.isArray(purchases) ? purchases : []) {
    if (!p || typeof p !== 'object') continue;
    const key = p.templateId ?? p.instanceId ?? p.purchaseId ?? byKey.size;
    const quantity = Number.isInteger(p.quantity) && p.quantity > 0 ? p.quantity : 1;
    const had = byKey.get(key);
    if (had) { had.quantity += quantity; continue; }
    byKey.set(key, {
      name: typeof p.productName === 'string' && p.productName ? p.productName : FALLBACK_NAME,
      kind: p.productKind === 'avatar' || p.productKind === 'animation' ? p.productKind : 'other',
      templateId: p.templateId ?? null,
      shipped: p.requiresShippingAddress === true || p.isDigitalGood === false,
      quantity,
    });
  }
  return [...byKey.values()];
}

export function whatWasBought(things) {
  if (!things.length) return 'Your purchase is complete.';
  if (things.length === 1) {
    const [thing] = things;
    return thing.quantity > 1 ? `${thing.quantity} of ${thing.name} are yours.` : `${thing.name} is yours.`;
  }
  const count = things.reduce((n, thing) => n + thing.quantity, 0);
  return `These ${count} products are yours: ${nameList(things.map((thing) => thing.name))}.`;
}

// What was charged and how. `paid` is `{ cents, fromEarnings: true }` for a cart paid from the buyer's own seller earnings (#5924), and
// `{ cents, tabCents }` only when the payment sheet charged a card (`tabCents` is the part that
// collected a tab, if the payment carried one); `tabMessage` is the tab's own sentence
// (what went on the tab, or what the saved card was charged for the tab and the cart); with neither, nothing was charged.
export function whatWasPaid({ paid = null, tabMessage = '', money }) {
  if (tabMessage) return tabMessage;
  // #5924: a cart paid from the buyer's own seller earnings says where the money came from; no card was charged.
  if (paid?.fromEarnings && Number.isInteger(paid.cents) && paid.cents > 0) return `You paid ${money(paid.cents)} from your earnings. No card or bank was charged.`;
  if (paid && Number.isInteger(paid.cents) && paid.cents > 0) {
    const tab = Number.isInteger(paid.tabCents) && paid.tabCents > 0 && paid.tabCents < paid.cents ? `, ${money(paid.tabCents)} of it for what was on your tab` : '';
    return `Your card was charged ${money(paid.cents)}${tab}.`;
  }
  return 'Nothing was charged.';
}

// The one next thing, by what was bought. `links` are the delivery links of the shipped products recorded by this payment.
export function whatComesNext(things, links = []) {
  const lines = [];
  const avatars = things.filter((thing) => thing.kind === 'avatar');
  const animations = things.filter((thing) => thing.kind === 'animation');
  if (avatars.length === 1) lines.push(`Wear it now, or later from ${MY_AVATARS_PLACE}.`);
  else if (avatars.length > 1) lines.push(`Your new avatars are in ${MY_AVATARS_PLACE}.`);
  if (animations.length === 1) lines.push(`Apply ${things.length === 1 ? 'it' : animations[0].name} from ${MY_ANIMATIONS_PLACE}.`);
  else if (animations.length > 1) lines.push(`Your new animations are in ${MY_ANIMATIONS_PLACE}.`);
  if (things.some((thing) => thing.shipped)) {
    if (links.length === 1) lines.push('The seller has your address. Once you receive it, confirm delivery with this link so the seller gets paid. It is shown only once, so copy it now.');
    else if (links.length > 1) lines.push('The sellers have your address. Once you receive each product, confirm delivery with its link so the seller gets paid. They are shown only once, so copy them now.');
    else lines.push('The seller has your address.');
  }
  lines.push(things.length === 1 && things[0].quantity === 1 ? 'It is listed in My purchases.' : 'They are listed in My purchases.');
  return lines;
}

function linksText(links) {
  return links.map((link) => (links.length > 1 ? `${link.productName || 'Your order'}: ${link.url}` : link.url)).join('\n');
}

// The whole confirmation: `{ title, lines, message, copyText, wear }`. `lines` is one sentence group per paragraph; `message` is the
// same words in one string. `wear` names the one avatar that can be worn at once from the confirmation, or is null.
export function purchaseConfirmation({ purchases = [], paid = null, tabMessage = '', links = [], money }) {
  const things = boughtThings(purchases);
  const usable = (Array.isArray(links) ? links : []).filter((link) => link && typeof link.url === 'string' && link.url);
  const lines = [whatWasBought(things), whatWasPaid({ paid, tabMessage, money }), ...whatComesNext(things, usable)];
  const avatars = things.filter((thing) => thing.kind === 'avatar' && thing.templateId);
  return {
    title: CONFIRMATION_TITLE,
    lines,
    message: lines.join(' '),
    copyText: usable.length ? linksText(usable) : null,
    wear: avatars.length === 1 && things.filter((thing) => thing.kind === 'avatar').length === 1 ? { templateId: avatars[0].templateId, name: avatars[0].name } : null,
  };
}

// A bank payment that has started: nothing is owned yet, so the confirmation is the bank's own words and nothing about what is "yours".
export function bankConfirmation(notice) {
  return { title: notice.title, lines: [notice.message], message: notice.message, copyText: null, wear: null };
}
