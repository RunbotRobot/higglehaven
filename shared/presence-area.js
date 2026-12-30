// #5500: where a person's presence is kept. People see each other (and chat, and crowd) when they report the same area, so the area is
// a real lándlet wherever the person stands on one (of any status: claimed, greenbelt, still being made), and a coarse square of the
// world's ground everywhere else (the edge, any gap), named `cell:<column>:<row>`. One rule on the client that reports it and on the
// server that checks it, so the two cannot disagree. A cell is not a lándlet: nothing looks it up and nothing is listed from it.
export const PRESENCE_CELL_M = 64;
// #5782: how near a person in ANOTHER area is still drawn by the near ring, as the person they are. An area is one lándlet, so without
// this someone on the next lándlet a few metres off was a far figure. At 48 m a person is about 26 pixels tall on a phone; beyond it
// the far figure cannot be told from them. One figure for the server that answers and the page that hands people between the rings.
export const PRESENCE_NEAR_REACH_M = 48;

const CELL_ID = /^cell:(-?\d{1,6}):(-?\d{1,6})$/;

export function presenceCellId(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return `cell:${Math.floor(x / PRESENCE_CELL_M)}:${Math.floor(y / PRESENCE_CELL_M)}`;
}

export function isPresenceCellId(value) {
  return typeof value === 'string' && CELL_ID.test(value);
}

// `containing` is the lándlet record (anything with a landletId) the person stands on, or null/undefined when none does.
export function presenceAreaId(containing, x, y) {
  return containing?.landletId ?? presenceCellId(x, y);
}

// The area itself plus the eight around it, for a person standing on a cell: two people either side of a cell edge see each other
// (a cell is only a bucket for the read, not a wall). A lándlet has no neighbours here, so it is just itself.
export function presenceReadAreaIds(areaId) {
  const m = typeof areaId === 'string' ? CELL_ID.exec(areaId) : null;
  if (!m) return [areaId];
  const column = Number(m[1]);
  const row = Number(m[2]);
  const ids = [];
  for (let dc = -1; dc <= 1; dc += 1) {
    for (let dr = -1; dr <= 1; dr += 1) ids.push(`cell:${column + dc}:${row + dr}`);
  }
  return ids;
}
