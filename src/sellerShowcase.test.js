import { describe, expect, it } from 'vitest';
import {
  computeSellerShowcasePages, layoutSellerShowcasePage,
  SELLER_SHOWCASE_PAGE_BYTES_CAP, SELLER_SHOWCASE_UNKNOWN_MODEL_SIZE_BYTES, SELLER_SHOWCASE_CELL_MARGIN_M,
} from './sellerShowcase.js';

function template(templateId, { modelSizeBytes = null, width = 1, depth = 1, height = 1 } = {}) {
  return { templateId, modelSizeBytes, dimensions: { width, depth, height } };
}

// #5783: sizes below are written in the units of the old 12 MB page, so these cases keep their meaning when the cap moves.
const mb = (n) => Math.floor(n * SELLER_SHOWCASE_PAGE_BYTES_CAP / 12);

describe('computeSellerShowcasePages', () => {
  it('returns no pages for an empty template list', () => {
    expect(computeSellerShowcasePages([])).toEqual([]);
  });

  it('packs everything onto one page when well under the cap', () => {
    const templates = [template('a', { modelSizeBytes: 1000 }), template('b', { modelSizeBytes: 2000 })];
    expect(computeSellerShowcasePages(templates)).toEqual([templates]);
  });

  it('starts a new page once adding the next template would exceed the cap', () => {
    const a = template('a', { modelSizeBytes: SELLER_SHOWCASE_PAGE_BYTES_CAP - 100 });
    const b = template('b', { modelSizeBytes: 200 });
    const c = template('c', { modelSizeBytes: 100 });
    expect(computeSellerShowcasePages([a, b, c])).toEqual([[a], [b, c]]);
  });

  it('does not leave one product alone on the last page when the one before it can join it (#5121)', () => {
    const a = template('a', { modelSizeBytes: mb(5) });
    const b = template('b', { modelSizeBytes: mb(5) });
    const c = template('c', { modelSizeBytes: mb(5) });
    const pages = computeSellerShowcasePages([a, b, c]);
    expect(pages.map((p) => p.map((t) => t.templateId))).toEqual([['a'], ['b', 'c']]);
    const d = template('d', { modelSizeBytes: mb(6) });
    const e = template('e', { modelSizeBytes: mb(1) });
    const f = template('f', { modelSizeBytes: mb(5) });
    expect(computeSellerShowcasePages([d, e, f, template('g', { modelSizeBytes: mb(5.5) })])
      .map((p) => p.map((t) => t.templateId))).toEqual([['d', 'e'], ['f', 'g']]);
    const x = template('x', { modelSizeBytes: mb(11) });
    const y = template('y', { modelSizeBytes: mb(1) });
    const z = template('z', { modelSizeBytes: mb(3) });
    expect(computeSellerShowcasePages([x, y, z]).map((p) => p.map((t) => t.templateId))).toEqual([['x'], ['y', 'z']]);
  });

  it('never produces an empty page or drops a template, even one larger than a whole page on its own', () => {
    const huge = template('huge', { modelSizeBytes: SELLER_SHOWCASE_PAGE_BYTES_CAP * 2 });
    expect(computeSellerShowcasePages([huge])).toEqual([[huge]]);
    expect(computeSellerShowcasePages([huge, huge, huge]).flat()).toHaveLength(3);
  });

  it('weighs a product larger than a page at half a page, so four products with one 13 MB model are one page (#5121)', () => {
    // The live case: a 13.4 MB model beside small ones (most with no stored size, counted as 1 MB each).
    const big = template('big', { modelSizeBytes: mb(12.755) });
    const small = [template('s1'), template('s2'), template('s3', { modelSizeBytes: mb(2.059) })];
    expect(computeSellerShowcasePages([big, ...small]).map((p) => p.map((t) => t.templateId))).toEqual([['big', 's1', 's2', 's3']]);
    // Companions stop at the other half of the budget, and two products each larger than a page never share one.
    const bigger = template('bigger', { modelSizeBytes: mb(18) });
    const pages = computeSellerShowcasePages([big, bigger, template('s4'), template('s5')]);
    expect(pages.map((p) => p.map((t) => t.templateId))).toEqual([['big'], ['bigger', 's4', 's5']]);
    const crowded = computeSellerShowcasePages([big, ...Array.from({ length: 8 }, (_, i) => template(`c${i}`, { modelSizeBytes: mb(1) }))]);
    expect(crowded[0].map((t) => t.templateId)).toEqual(['big', 'c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
    expect(crowded.flat()).toHaveLength(9);
  });

  it('keeps two products larger than a page apart even when the last-page fix-up would join them', () => {
    const h1 = template('h1', { modelSizeBytes: mb(13) });
    const h2 = template('h2', { modelSizeBytes: mb(14) });
    const pages = computeSellerShowcasePages([h1, template('a'), h2]);
    expect(pages.every((page) => page.filter((t) => t.modelSizeBytes > SELLER_SHOWCASE_PAGE_BYTES_CAP).length <= 1)).toBe(true);
    expect(pages.flat()).toHaveLength(3);
  });

  it('does not change the weight of a product at or under a page (an ordinary page is no heavier)', () => {
    const edge = template('edge', { modelSizeBytes: SELLER_SHOWCASE_PAGE_BYTES_CAP });
    const next = template('next', { modelSizeBytes: 100 });
    expect(computeSellerShowcasePages([edge, next])).toEqual([[edge], [next]]);
  });

  it('treats a null modelSizeBytes (a pre-#540 template) as the flat estimate, not zero', () => {
    // Enough legacy (null) templates to cross the cap purely off the flat
    // estimate — if null were treated as 0 bytes, this would all land on
    // one page instead.
    const count = Math.ceil(SELLER_SHOWCASE_PAGE_BYTES_CAP / SELLER_SHOWCASE_UNKNOWN_MODEL_SIZE_BYTES) + 1;
    const templates = Array.from({ length: count }, (_, i) => template(`legacy-${i}`));
    const pages = computeSellerShowcasePages(templates);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat()).toHaveLength(count);
  });

  it('preserves input order (myProducts()/#542\'s own sort or filter), never re-sorting', () => {
    const templates = [template('z'), template('a'), template('m')];
    expect(computeSellerShowcasePages(templates)[0].map((t) => t.templateId)).toEqual(['z', 'a', 'm']);
  });
});

describe('how many products one showroom page holds (#5783)', () => {
  it('holds the owner\'s five (a 13 MB avatar beside four ordinary products) and twelve mixed ones on one page each', () => {
    const MB = 1024 * 1024;
    const five = [template('avatar', { modelSizeBytes: 13.4 * MB }), template('a', { modelSizeBytes: 5 * MB }), template('b', { modelSizeBytes: 4 * MB }),
      template('c', { modelSizeBytes: 3 * MB }), template('d', { modelSizeBytes: 2 * MB })];
    expect(computeSellerShowcasePages(five)).toEqual([five]);
    const twelve = [template('avatar', { modelSizeBytes: 13.4 * MB }), ...Array.from({ length: 11 }, (_, i) => template(`p${i}`, { modelSizeBytes: (0.5 + (i % 3) * 0.5) * MB }))];
    expect(computeSellerShowcasePages(twelve)).toEqual([twelve]);
  });

  it('breaks into a second page only past the cap, 32 MB of models', () => {
    expect(SELLER_SHOWCASE_PAGE_BYTES_CAP).toBe(32 * 1024 * 1024);
    const MB = 1024 * 1024;
    const heavy = Array.from({ length: 7 }, (_, i) => template(`h${i}`, { modelSizeBytes: 5 * MB }));
    expect(computeSellerShowcasePages(heavy).length).toBe(2);
    expect(computeSellerShowcasePages(heavy.slice(0, 6))).toHaveLength(1);
  });
});

describe('layoutSellerShowcasePage', () => {
  it('lays out a single item in a 1x1 grid with the ground sized to its own footprint plus margin', () => {
    const t = template('solo', { width: 2, depth: 3 });
    const { columns, rows, cellSize, groundWidth, groundDepth, placements } = layoutSellerShowcasePage([t]);
    expect(columns).toBe(1);
    expect(rows).toBe(1);
    expect(cellSize).toBe(3 + SELLER_SHOWCASE_CELL_MARGIN_M);
    expect(groundWidth).toBe(cellSize);
    expect(groundDepth).toBe(cellSize);
    expect(placements).toEqual([{ template: t, col: 0, row: 0, x: 0, y: 0 }]);
  });

  it('sizes every cell off the page\'s largest item, not each item\'s own', () => {
    const small = template('small', { width: 1, depth: 1 });
    const huge = template('huge', { width: 10, depth: 4 });
    const { cellSize } = layoutSellerShowcasePage([small, huge]);
    expect(cellSize).toBe(10 + SELLER_SHOWCASE_CELL_MARGIN_M);
  });

  it('arranges a square-ish grid (ceil(sqrt(N)) columns) as item count grows', () => {
    const templates = Array.from({ length: 5 }, (_, i) => template(`t${i}`));
    const { columns, rows, placements } = layoutSellerShowcasePage(templates);
    expect(columns).toBe(3); // ceil(sqrt(5))
    expect(rows).toBe(2); // ceil(5 / 3)
    expect(placements).toHaveLength(5);
    // Every placement lands in a distinct, in-bounds grid cell.
    const cells = new Set(placements.map((p) => `${p.col},${p.row}`));
    expect(cells.size).toBe(5);
    for (const p of placements) {
      expect(p.col).toBeGreaterThanOrEqual(0);
      expect(p.col).toBeLessThan(columns);
      expect(p.row).toBeGreaterThanOrEqual(0);
      expect(p.row).toBeLessThan(rows);
    }
  });

  it('centers the grid on the origin — placements are symmetric around (0, 0)', () => {
    const templates = Array.from({ length: 4 }, (_, i) => template(`t${i}`));
    const { placements } = layoutSellerShowcasePage(templates);
    const xs = placements.map((p) => p.x).sort((a, b) => a - b);
    const ys = placements.map((p) => p.y).sort((a, b) => a - b);
    expect(xs[0]).toBe(-xs[xs.length - 1]);
    expect(ys[0]).toBe(-ys[ys.length - 1]);
  });
});
