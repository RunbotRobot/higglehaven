// #540: Sell mode's "faux lándlet" 3D array — pure layout/pagination math,
// split out from src/main.js (which wires this against the live THREE.js
// scene) so it can be unit-tested directly, per this project's own
// convention for genuinely dependency-free frontend modules (see
// vitest.config.js's own comment on src/**/*.test.js).

// #5783 (owner: five products were split over two pages): this is what decides when the showroom has a second page, the
// models' bytes, not the ground (the ground grows with the products, see layoutSellerShowcasePage). It was 12 MB; a page of five
// ordinary products with one large avatar passed that. It is 32 MB now: a page is loaded whole, the old one stays standing until the
// new one is built, and a seller's own few products are the case it exists for.
//
// A page's total never exceeds this budget — comfortably under
// MAX_MODEL_BYTES (worker/index.js's own single-upload cap, 20MB) so even a
// page of several large models stays well short of it, while still fitting
// more than one small product per page in the common case.
export const SELLER_SHOWCASE_PAGE_BYTES_CAP = 32 * 1024 * 1024;

// Every template uploaded before #540 added modelSizeBytes tracking has it
// as null — treated as this flat estimate for pagination purposes (rather
// than 0, which would let an unbounded number of legacy templates pile
// onto a single page) until it's actually re-uploaded and gets a real value.
export const SELLER_SHOWCASE_UNKNOWN_MODEL_SIZE_BYTES = 1 * 1024 * 1024;

// Clearance added around each page's own largest item's footprint when
// sizing that item's grid cell — keeps adjacent real (not scaled-down)
// product meshes from visually touching even at their widest declared
// dimension.
// #5020: 3 m (was 1.5 m). The owner wanted "a larger margin around their products to walk around" after being held against
// one; the clear gap between the two largest neighbours is now 3 m, room for a person and the camera behind them.
export const SELLER_SHOWCASE_CELL_MARGIN_M = 3;

// Greedy bin-packing by cumulative model size, in whatever order
// `templates` already arrives in (myProducts()'s own order, so this
// respects #542's shared sort/filter rather than re-sorting on its own) —
// never an empty page, so a template is never dropped (one larger than a page is weighed at half a page, see weightOf).
// #5121 (owner: "I only have four products" and the showroom was already two scenes): a single model larger than a whole page (the live
// data has a 13.4 MB one beside small ones) filled a page by itself and sent every product after it to the next page, so four products
// read as a showroom that could not hold four. Such a product is weighed at half a page: it still loads in full, as it did alone, and its page
// has room left for a few light companions (at most one such product per page, so a page carries one model larger than a page plus up to half a
// page of others). A product at or under a page's size weighs what it weighs, so no ordinary page gets heavier.
const isOverPage = (template) => (template.modelSizeBytes ?? SELLER_SHOWCASE_UNKNOWN_MODEL_SIZE_BYTES) > SELLER_SHOWCASE_PAGE_BYTES_CAP;
const weightOf = (template) => {
  const bytes = template.modelSizeBytes ?? SELLER_SHOWCASE_UNKNOWN_MODEL_SIZE_BYTES;
  return bytes > SELLER_SHOWCASE_PAGE_BYTES_CAP ? SELLER_SHOWCASE_PAGE_BYTES_CAP / 2 : bytes;
};

export function computeSellerShowcasePages(templates) {
  const pages = [];
  let current = [];
  let currentBytes = 0;
  let currentHasHuge = false;
  for (const template of templates) {
    const bytes = weightOf(template);
    const huge = isOverPage(template);
    // At most one such product per page, so a page never carries two models each larger than a whole page.
    if (current.length > 0 && (currentBytes + bytes > SELLER_SHOWCASE_PAGE_BYTES_CAP || (huge && currentHasHuge))) {
      pages.push(current);
      current = [];
      currentBytes = 0;
      currentHasHuge = false;
    }
    current.push(template);
    currentBytes += bytes;
    if (huge) currentHasHuge = true;
  }
  if (current.length > 0) pages.push(current);
  // #5121: a page break is never a surprise. When the greedy fill leaves one product alone on the last
  // page, move the one before it across if the two still fit the budget together, so a seller with
  // four products does not see a page holding a single one. Repeats only while it helps.
  const bytesOf = weightOf;
  const last = pages[pages.length - 1];
  const before = pages[pages.length - 2];
  if (last && last.length === 1 && before && before.length >= 2
    && !(isOverPage(before[before.length - 1]) && isOverPage(last[0])) // never two products larger than a page together
    && bytesOf(before[before.length - 1]) + bytesOf(last[0]) <= SELLER_SHOWCASE_PAGE_BYTES_CAP) {
    last.unshift(before.pop());
  }
  return pages;
}

// A square-ish grid (columns first, so it stays roughly square as a page's
// item count grows) sized off that page's own largest item, so nothing
// overlaps regardless of how big any one product's declared dimensions
// are — real placed-instance meshes, not scaled-down thumbnails, per #540's
// owner-confirmed design. Returns each template alongside its grid
// position (col/row) and center offset (x/y) from the page's own origin,
// plus the overall ground-plane size those positions fit inside.
export function layoutSellerShowcasePage(templates) {
  const cellSize = Math.max(...templates.map((t) => Math.max(t.dimensions.width, t.dimensions.depth)))
    + SELLER_SHOWCASE_CELL_MARGIN_M;
  const columns = Math.ceil(Math.sqrt(templates.length));
  const rows = Math.ceil(templates.length / columns);
  const placements = templates.map((template, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    return {
      template,
      col,
      row,
      x: (col - (columns - 1) / 2) * cellSize,
      y: ((rows - 1) / 2 - row) * cellSize,
    };
  });
  return { cellSize, columns, rows, groundWidth: columns * cellSize, groundDepth: rows * cellSize, placements };
}
