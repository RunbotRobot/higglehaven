// #5026 leaf a (owner, 2026-12-02): a community sign's notes are written on a surface of the product itself, not floated
// above it. This file is the pure part: which face of the item the words go on, how big the writing area is, and how the
// notes flow down it. Pure so it is unit-tested without a page; src/shop/signSurface.js draws it.

// The face of an item's local bounding box that the words go on (leaf b makes it the builder's choice; this is the default:
// the largest upright face, since a sign is read standing up). `box` is { min: {x,y,z}, max: {x,y,z} } in the item's own
// frame, Z up. Returns the outward normal (a horizontal axis, as +-1), the face's centre, its width along the reading
// direction and its height, or null when no face is big enough to write on.
// #6032 (owner, 2026-12-29: "I posted a sign, and I couldn't see it"): the note was on a Brick, 11 cm tall, and 0.15 m was the
// smallest face that took writing, so the note saved and nothing was drawn. A small product's face now takes small writing
// (src/shop/signSurface.js sizes the lettering to the face); only a face under 4 cm is left bare.
export const MIN_FACE_M = 0.04;

// #5026 leaf b: `surface` is the builder's choice (shared/sign-style.js): 'auto' is the largest upright face; 'pos-x', 'neg-x',
// 'pos-y' and 'neg-y' name one face by the direction it looks. A named face too small to write on gives null, so the builder's
// choice is never silently replaced by another face.
export function chooseSignFace(box, surface = 'auto') {
  const size = { x: box.max.x - box.min.x, y: box.max.y - box.min.y, z: box.max.z - box.min.z };
  const centre = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
  // The faces on the +/-Y sides are size.x wide, the faces on the +/-X sides are size.y wide; both are size.z tall.
  const alongY = { axis: 'y', width: size.x, height: size.z };
  const alongX = { axis: 'x', width: size.y, height: size.z };
  let axis;
  let sign = 1;
  if (surface === 'pos-x' || surface === 'neg-x') { axis = 'x'; sign = surface === 'neg-x' ? -1 : 1; }
  else if (surface === 'pos-y' || surface === 'neg-y') { axis = 'y'; sign = surface === 'neg-y' ? -1 : 1; }
  else axis = alongY.width * alongY.height >= alongX.width * alongX.height ? 'y' : 'x';
  const best = axis === 'y' ? alongY : alongX;
  if (!(best.width >= MIN_FACE_M && best.height >= MIN_FACE_M)) return null;
  const edge = (lo, hi) => (sign > 0 ? hi : lo);
  const normal = axis === 'y' ? { x: 0, y: sign, z: 0 } : { x: sign, y: 0, z: 0 };
  const faceCentre = axis === 'y'
    ? { x: centre.x, y: edge(box.min.y, box.max.y), z: centre.z }
    : { x: edge(box.min.x, box.max.x), y: centre.y, z: centre.z };
  return { normal, centre: faceCentre, width: best.width, height: best.height };
}

// #5026 leaf b: how big the lettering is for each size choice, as a multiple of the default letter height.
export const SIGN_SIZE_FACTOR = Object.freeze({ small: 0.7, medium: 1, large: 1.5 });
export function signSizeFactor(size) {
  return SIGN_SIZE_FACTOR[size] ?? 1;
}

// The writing area inside a face: a margin all round, so lettering never touches the edge of the item.
export const FACE_MARGIN_FRACTION = 0.06;
export function writingArea(face) {
  return { width: face.width * (1 - 2 * FACE_MARGIN_FRACTION), height: face.height * (1 - 2 * FACE_MARGIN_FRACTION) };
}

// Words wrapped to a width. `measure(text)` is the width of a string in whatever unit `maxWidth` is in. A word longer than
// a line is broken by characters so nothing runs off the surface.
export function wrapText(text, maxWidth, measure) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) { line = candidate; continue; }
    if (line) { lines.push(line); line = ''; }
    let rest = word;
    while (measure(rest) > maxWidth) {
      let cut = rest.length - 1;
      while (cut > 1 && measure(rest.slice(0, cut)) > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

// How the notes flow down the surface: newest first, each wrapped to the width, a gap between notes, stopping when the
// next line would not fit (a note is cut at its last whole line that fits, with an ellipsis, never drawn half off the
// edge). Returns the lines to draw as { text, noteStart } in order. `lineCount` is how many lines of text fit, and
// `gapLines` the blank lines between notes (a fraction of a line is allowed).
export function flowNotes(notes, maxWidth, lineCount, measure, gapLines = 0.5) {
  const out = [];
  let used = 0;
  for (const note of [...notes].reverse()) {
    const lines = wrapText(note, maxWidth, measure);
    if (lines.length === 0) continue;
    const gap = out.length > 0 ? gapLines : 0;
    if (used + gap + 1 > lineCount) break; // not even one line of this note fits
    used += gap;
    const room = Math.floor(lineCount - used);
    const shown = lines.slice(0, room);
    const cut = shown.length < lines.length;
    shown.forEach((text, index) => {
      const isLast = index === shown.length - 1;
      out.push({ text: cut && isLast ? ellipsize(text, maxWidth, measure) : text, noteStart: index === 0, gapBefore: index === 0 ? gap : 0 });
    });
    used += shown.length;
    if (cut) break;
  }
  return out;
}

// #6032: the letter size for a face too small for the size the builder chose. There the chosen size cannot be honoured anyway
// (one line of it is taller than the face allows), and the largest letters that stand on the face leave room for a dozen
// characters: the owner's twenty-character note on a brick read "This is a t…". So the size steps down until the newest note
// is written whole, and stops at `minPx`, where a note that still does not fit is cut as before. Sizes are in texture pixels;
// `measureAt(px)` answers the measure for letters that tall, `paddingOf(px)` the margin they keep, `lineOf(px)` a line's height.
export function fitLetterPx({ newestNote, maxPx, minPx, widthPx, heightPx, measureAt, paddingOf, lineOf }) {
  const floor = Math.min(maxPx, Math.max(1, Math.round(minPx)));
  if (!newestNote) return maxPx;
  for (let px = maxPx; px >= floor; px = Math.min(px - 1, Math.floor(px * 0.92))) {
    const padding = paddingOf(px);
    const lineCount = Math.floor((heightPx - padding * 2) / lineOf(px));
    if (lineCount < 1) continue;
    if (wrapText(newestNote, widthPx - padding * 2, measureAt(px)).length <= lineCount) return px;
  }
  return floor;
}

// #6032: where the writing starts down a small face. On a face that takes the builder's size the notes run from the top, like a
// noticeboard. On a small one (a brick) there is usually one short note in letters smaller than the face, and a line hugging the
// top edge with bare panel under it reads as a label that slipped: there the block of lines stands in the middle of the face.
// `lines` is what flowNotes answered; sizes in texture pixels. Never above the margin.
export function writingTopPx({ lines, fontPx, linePx, heightPx, padding, centred }) {
  if (!centred || lines.length === 0) return padding;
  const gaps = lines.reduce((sum, line) => sum + (line.gapBefore || 0), 0);
  const block = (lines.length - 1 + gaps) * linePx + fontPx;
  return Math.max(padding, (heightPx - block) / 2);
}

function ellipsize(text, maxWidth, measure) {
  let out = text;
  while (out.length > 1 && measure(`${out}…`) > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

// #5026 leaf d: the card a shopper opens by tapping a sign lists every note, in the order the surface draws them (newest
// first), not only the last five: the surface shows as many as fit and the card is where the rest, and a screen reader,
// get them. The viewer's own note is not listed here; it is the text they edit above the list. `posts` is oldest first.
export function otherNotesForCard(posts, viewerUserId) {
  return posts
    .filter((post) => post.userId && post.userId !== viewerUserId)
    .reverse()
    .map((post) => ({ postId: post.postId, label: post.authorLabel, text: post.text }));
}
