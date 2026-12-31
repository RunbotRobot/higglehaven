// #5258: what a seller wrote about a product (a description and their own detail rows), drawn into elements a card already has. One
// place so Shop's card and Build's card read it the same way. Plain text only: set as text, never as markup, so a web address stays text.
export function sellerTextOf(template) {
  const description = typeof template?.metadata?.description === 'string' ? template.metadata.description : '';
  const specs = Array.isArray(template?.metadata?.specs)
    ? template.metadata.specs.map((row) => ({ label: String(row?.label ?? ''), value: String(row?.value ?? '') }))
    : [];
  return { description, specs };
}

// `els`: { description?, full, specs, details }. `description` (the two-line one) is optional; `full` holds the whole description,
// `specs` is a <dl>, and `details` wraps the last two and is hidden when there is nothing to show. Returns whether anything is shown.
export function fillSellerText(els, template, doc = document) {
  const { description, specs } = sellerTextOf(template);
  if (els.description) els.description.textContent = description;
  els.full.textContent = description;
  els.full.hidden = !description;
  els.specs.replaceChildren(...specs.flatMap((row) => {
    const term = doc.createElement('dt');
    term.textContent = row.label;
    const value = doc.createElement('dd');
    value.textContent = row.value;
    return [term, value];
  }));
  els.specs.hidden = specs.length === 0;
  els.details.hidden = !description && specs.length === 0;
  return !els.details.hidden;
}

// #5258: More holds the whole description only when the card's face had to cut it short. A short one is already whole on the
// face, two lines above, and saying the same sentence again directly under it helps nobody (seen on the live Brick, whose one
// sentence showed twice). `cutShort` is whether the face's two lines dropped any of it; the block that wraps the description
// and the detail rows is hidden when neither has anything left to show. Returns whether anything is shown.
export function showFullDescription(els, cutShort) {
  els.full.hidden = !els.full.textContent || !cutShort;
  els.details.hidden = els.full.hidden && els.specs.hidden;
  return !els.details.hidden;
}

// Whether an element whose text is clamped to a number of lines (the face's two) is showing less than all of it.
export function isCutShort(el) {
  return !!el && el.scrollHeight - el.clientHeight > 1;
}
