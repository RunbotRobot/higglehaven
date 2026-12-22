// #5500: where a person's presence is kept. People see each other (and chat, and crowd) when they report the same area, so the area is
// a real lándlet wherever the person stands on one (of any status: claimed, greenbelt, still being made), and a coarse square of the
// world's ground everywhere else (the edge, any gap), named `cell:<column>:<row>`. One rule on the client that reports it and on the
// server that checks it, so the two cannot disagree. A cell is not a lándlet: nothing looks it up and nothing is listed from it.
export const PRESENCE_CELL_M = 64;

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
