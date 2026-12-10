// #5233 leaf 3 (owner, 2026-12-10): the payout set-up takes about twenty seconds and showed nothing. "A wait a person can see is first made short,
// and whatever is left shows that things are working": from the first second the form is locked, the opening screen's breathing flower is shown with
// one plain line saying what is happening, and what was typed is kept. The flower is the same drawing and animation as the opening screen
// (.loading-petal, src/app.css), so it is the one thing on the form that moves on its own. The line is a status for a screen reader.
//
// The submit is one request, so there is one honest line, not a bar or per-stage lines (those would be a timer's guess); a line per real stage
// waits for the server to report stages (#5233 leaf 2/3).

// What the payout set-up says while its one request is out (the same on the seller's form and the builder's redeem set-up).
export const PAYOUT_WORKING_LINE = 'Setting up your payout account. This can take up to half a minute.';

const PETAL_ANGLES = [0, 72, 144, 216, 288];

function flower() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('width', '56');
  svg.setAttribute('height', '56');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('working-flower');
  for (const angle of PETAL_ANGLES) {
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('transform', `rotate(${angle} 60 60)`);
    const petal = document.createElementNS(ns, 'ellipse');
    petal.setAttribute('class', 'loading-petal');
    petal.setAttribute('cx', '60');
    petal.setAttribute('cy', '34');
    petal.setAttribute('rx', '13');
    petal.setAttribute('ry', '24');
    group.appendChild(petal);
    svg.appendChild(group);
  }
  const core = document.createElementNS(ns, 'circle');
  core.setAttribute('class', 'working-flower-core');
  core.setAttribute('cx', '60');
  core.setAttribute('cy', '60');
  core.setAttribute('r', '10');
  svg.appendChild(core);
  return svg;
}

// Locks every control in `form` (remembering which were already disabled), and shows the working line and flower at the end of `anchorParent`
// (appended, or placed after `after` when given). Returns a function that unlocks and removes it; calling it twice is harmless.
export function startWorking(form, text, { after = null } = {}) {
  const locked = [];
  for (const control of form.querySelectorAll('input, select, textarea, button')) {
    if (control.disabled) continue;
    control.disabled = true;
    locked.push(control);
  }
  const box = document.createElement('div');
  box.className = 'working-state';
  box.setAttribute('role', 'status');
  const line = document.createElement('span');
  line.className = 'working-state-line';
  line.textContent = text;
  box.append(flower(), line);
  if (after && after.parentNode) after.after(box);
  else form.appendChild(box);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const control of locked) control.disabled = false;
    box.remove();
  };
}
