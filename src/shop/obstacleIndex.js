// #6063 (leaf 4): which of a lándlet's placements stand near a spot, without visiting all of them.
//
// The movement core asks, several times a frame, what the avatar's footprint overlaps (is this step blocked, what does
// it stand on). On a lándlet of 7,500 placements each question visited every one of them: about 3.6 ms of every frame at
// phone speed. A placement can only matter when its footprint could touch the avatar's, so the placements are kept in a
// grid by where their centre is, and a question looks only in the cells around it.
//
// What this relies on, and why it holds in Shop: once a placement is in a lándlet's list, its position and its size
// (template, crop, scale) never change. A change to a lándlet is a reload, and a reload replaces the list (the two
// places that take placements out of a list assign a new array; nothing removes one in place). So the index follows the
// list by its identity and its length: a new array is indexed afresh, a longer one has its new tail added (a lándlet
// arrives in stages, a few hundred placements at a time). src/shop/obstacleIndex.test.js holds this to a plain visit of
// every placement.
//
// Pure (no three.js): a placement is anything with position.x / position.y, and `radiusOf` says how far its footprint
// reaches from its centre.

const DEFAULT_CELL_M = 2;
const OFFSET = 32768; // cells from -32768 to 32767 each way: far beyond any lándlet at any cell size used here

function cellKey(cx, cy) {
  return (cx + OFFSET) * 65536 + (cy + OFFSET);
}

export function createObstacleIndex({ radiusOf, cellM = DEFAULT_CELL_M }) {
  let indexed = null; // the list the cells were built from
  let count = 0; // how many of its entries are in the cells
  const cells = new Map();
  // A placement whose footprint reaches further than a cell (a floor-sized thing), or whose reach or place cannot be
  // read, is not put in a cell: it is offered to every question. There are few of them.
  const large = [];

  function add(placement) {
    const radius = radiusOf(placement);
    const { x, y } = placement.position;
    const cx = Math.floor(x / cellM);
    const cy = Math.floor(y / cellM);
    if (!(radius <= cellM) || !(Math.abs(cx) < OFFSET) || !(Math.abs(cy) < OFFSET)) {
      large.push(placement);
      return;
    }
    const key = cellKey(cx, cy);
    let cell = cells.get(key);
    if (!cell) {
      cell = { placements: [], xs: [], ys: [], radii: [] };
      cells.set(key, cell);
    }
    // #6087: where it stands and how far it reaches are kept beside it (neither changes, see the top of this file), so a
    // question can pass over it without touching the placement itself.
    cell.placements.push(placement);
    cell.xs.push(x);
    cell.ys.push(y);
    cell.radii.push(radius);
  }

  // #6087: the placements of one cell that could touch the question. Two footprints can only overlap when their centres
  // are no further apart than the two reaches together, so one that is further is not offered. The cells round a spot
  // are a square about 6 m on a side; beside a wall of bricks that was several hundred bricks a question, nearly all of
  // them metres from the avatar's feet, and each one offered paid for its size, its corners and the overlap test (70 ms
  // of a 5 s walk at phone speed on the fleet's lándlet). A question that cannot be placed (x or y not a number) fails
  // no comparison here and is offered everything, as before.
  function visitCell(cell, x, y, reachM, visit) {
    const { placements, xs, ys, radii } = cell;
    for (let i = 0; i < placements.length; i++) {
      const dx = xs[i] - x;
      const dy = ys[i] - y;
      const reach = reachM + radii[i];
      if (dx * dx + dy * dy > reach * reach) continue;
      if (visit(placements[i]) === true) return true;
    }
    return false;
  }

  function follow(list) {
    if (list !== indexed || list.length < count) {
      cells.clear();
      large.length = 0;
      indexed = list;
      count = 0;
    }
    for (; count < list.length; count++) add(list[count]);
  }

  return {
    // Calls visit(placement) for every placement of `list` whose footprint could come within `reachM` of (x, y), both in
    // the list's own frame: every one whose centre is within its own reach plus `reachM` of the spot, and (#6087) of the
    // placements filed in a cell, only those. The few too large for a cell are offered to every question. The caller's
    // own test still decides; none that could matter is left out. Stops, and returns true, when a visit returns true.
    forEachNear(list, x, y, reachM, visit) {
      follow(list);
      for (let i = 0; i < large.length; i++) if (visit(large[i]) === true) return true;
      const pad = reachM + cellM; // a placement in a cell reaches at most one cell's width from its centre
      const x0 = Math.floor((x - pad) / cellM);
      const x1 = Math.floor((x + pad) / cellM);
      const y0 = Math.floor((y - pad) / cellM);
      const y1 = Math.floor((y + pad) / cellM);
      // A question that cannot be placed, or one so wide that it covers more cells than there are, is answered by
      // going through the cells there are.
      if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= cells.size)) {
        for (const cell of cells.values()) if (visitCell(cell, x, y, reachM, visit)) return true;
        return false;
      }
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const cell = cells.get(cellKey(cx, cy));
          if (cell && visitCell(cell, x, y, reachM, visit)) return true;
        }
      }
      return false;
    },
    // For tests: how many placements are indexed, and how many of them are offered to every question.
    stats: () => ({ count, large: large.length, cells: cells.size }),
  };
}
