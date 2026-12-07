// #4803: the disclosure of what a digital good delivers, shown to shoppers on a product's card and to the seller on the row.
// A seller picks one of the platform's disclaimer keys (metadata.digitalGoodDisclaimer); an avatar or an animation is a
// digital good whatever the seller ticked (#4739), so without a key it gets the notice for its category. These two
// category texts are display-only: they are not keys a seller can choose, so the server's list is unchanged.
export const CATEGORY_NOTICE_TEXT = {
  avatar: 'This is an avatar model, delivered as an equippable product — not a physical product.',
  animation: 'This is an animation, delivered as an equippable product — not a physical product.',
};

// `disclaimerTexts`: the seller-choosable key -> sentence table (DIGITAL_GOOD_DISCLAIMER_TEXT). Null for a physical product.
export function digitalNoticeText(template, disclaimerTexts) {
  const key = template?.metadata?.digitalGoodDisclaimer;
  if (key) return disclaimerTexts[key] ?? null;
  return CATEGORY_NOTICE_TEXT[template?.category] ?? null;
}
