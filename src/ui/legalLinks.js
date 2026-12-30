// #4983 (slice 2): where a person finds the Terms and Privacy pages: the sign-up form, Settings and Help. The pages are the
// owner's to approve and are served only to an admin until the server's LEGAL_PAGES_PUBLIC is 'true' (their own yes), so a link is
// drawn only once GET /api/legal-config says public: a link to a page that answers 404 is a control that can only refuse. Until the
// answer is in, and when it cannot be read, nothing is drawn (fails closed: a missing link costs nobody anything). An answer,
// yes or no, is kept for the page; a failed read is not, so the next ask tries again.
import { fetchLegalConfig } from '../api.js';

let isPublic = false;
let answered = false;
let loading = null;
const mounts = new Set();
const drawers = new Map(); // container -> its own draw, for a line that is not the Terms and Privacy pair (#6030)

function draw(container) {
  const own = drawers.get(container);
  if (own) { own(container); container.hidden = false; return; }
  container.replaceChildren();
  [['Terms', '/terms'], ['Privacy', '/privacy']].forEach(([label, href], i) => {
    if (i > 0) container.append(' · ');
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    link.target = '_blank'; // the sign-up form and a leaf keep what the person has typed or opened
    link.rel = 'noopener';
    container.appendChild(link);
  });
  container.hidden = false;
}

function load() {
  if (!loading) {
    loading = fetchLegalConfig()
      .then((config) => {
        answered = true;
        isPublic = config?.public === true;
        if (isPublic) for (const container of mounts) draw(container);
        return isPublic;
      })
      .catch(() => { loading = null; return false; });
  }
  return loading;
}

// Draws the two links into `container` (hidden until then) once the server says they may be shown.
export function mountLegalLinks(container) {
  if (!container) return;
  container.classList.add('legal-links');
  mounts.add(container);
  container.hidden = true;
  if (answered) {
    if (isPublic) draw(container);
    return;
  }
  load();
}

// #6030: one line in Add a product that points at the Terms' list of what may not be sold. Drawn only when the Terms may be shown,
// opens in a new tab so what the seller has typed stays where it is.
export function mountProhibitedLine(container) {
  drawers.set(container, (box) => {
    box.replaceChildren('Some products may not be sold. ');
    const link = document.createElement('a');
    link.href = '/terms#products-not-allowed';
    link.textContent = 'See what is not allowed';
    link.target = '_blank';
    link.rel = 'noopener';
    box.appendChild(link);
  });
  mountLegalLinks(container);
  container.classList.remove('legal-links');
}

export function legalLinksPublicForTests() { return isPublic; }
