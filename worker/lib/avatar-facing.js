// #5867 item 2 (owner: their avatar made from a picture walked facing 90 degrees to the left of where it went): the way a rigged avatar
// faces is read from its own skeleton, so a seller never has to find Turn. An avatar made from a picture is rigged by the provider on the
// Mixamo convention (a joint for each side: LeftUpLeg and RightUpLeg, LeftArm and RightArm, ...), but the model the rig is drawn in can face
// any way, because the picture's front is the provider's to choose.
//
// What is read: in the bind pose each left joint is on the person's left, so left minus right, across the ground, is the person's left-right
// line, and the front is left x up. The angle that turns that front onto the front a standard glTF model has (+z, which the Shop then
// turns to lead the way the avatar travels) is the orientation to store. In the app's own scene (Z-up, where a model is stood up by a
// quarter turn about x, src/world/models.js) that is a turn about the vertical, which is `rotationZ`: the owner's first avatar needed -95
// degrees of it for the same reason, and this one (left on -z, so facing +x) needs -90.
//
// Pure and without three.js (it runs in the Worker): the GLB's own JSON in, { rotationX, rotationY, rotationZ } or null out. null means
// nothing to store: no skeleton to read, or the model already faces the standard way (within a few degrees).
const QUARTER = Math.PI / 2;
const SNAP_RAD = (8 * Math.PI) / 180; // a front within this of a quarter turn is the quarter turn: nobody can tell, and the number stays round
const MIN_LATERAL_RATIO = 0.05; // a left-right pair closer than this fraction of the figure's height says nothing about which way it faces

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a, b) { // column-major 4x4, a * b
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      for (let k = 0; k < 4; k += 1) out[col * 4 + row] += a[k * 4 + row] * b[col * 4 + k];
    }
  }
  return out;
}

// A glTF node's own matrix: `matrix`, or translation, rotation (quaternion x y z w) and scale composed as T * R * S.
function localMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16 && node.matrix.every(Number.isFinite)) return node.matrix;
  const [tx, ty, tz] = Array.isArray(node.translation) ? node.translation : [0, 0, 0];
  const [qx, qy, qz, qw] = Array.isArray(node.rotation) ? node.rotation : [0, 0, 0, 1];
  const [sx, sy, sz] = Array.isArray(node.scale) ? node.scale : [1, 1, 1];
  const xx = qx * qx; const yy = qy * qy; const zz = qz * qz;
  const xy = qx * qy; const xz = qx * qz; const yz = qy * qz;
  const wx = qw * qx; const wy = qw * qy; const wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * sx, (2 * (xy + wz)) * sx, (2 * (xz - wy)) * sx, 0,
    (2 * (xy - wz)) * sy, (1 - 2 * (xx + zz)) * sy, (2 * (yz + wx)) * sy, 0,
    (2 * (xz + wy)) * sz, (2 * (yz - wx)) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

// Which side a joint is on and what it is called without the side, or null for a joint on neither: "mixamorigLeftUpLeg", "mixamorig:LeftArm",
// "LeftHand", "upperarm_l", "Arm.R", "arm_right".
export function jointSide(rawName) {
  const name = String(rawName || '');
  const word = name.match(/left|right/i);
  if (word) {
    const side = word[0].toLowerCase() === 'left' ? 'L' : 'R';
    return { side, key: name.replace(/left|right/i, '').toLowerCase() };
  }
  const tail = name.match(/^(.*?)[._:\- ]?([lr])$/i) || name.match(/^(.*?)[._:\- ]([lr])[._:\- ](.*)$/i);
  if (tail) return { side: tail[2].toLowerCase() === 'l' ? 'L' : 'R', key: `${tail[1]}${tail[3] || ''}`.toLowerCase() };
  return null;
}

// -> the quarter-snapped or exact turn about the vertical, in radians, that puts the rig's front on the standard front; null when it cannot be read.
export function avatarFrontTurnFromGlbJson(json) {
  const nodes = Array.isArray(json?.nodes) ? json.nodes : [];
  if (nodes.length === 0) return null;
  const parent = new Map();
  nodes.forEach((node, index) => { for (const child of Array.isArray(node?.children) ? node.children : []) parent.set(child, index); });
  const worlds = new Map();
  const worldOf = (index) => {
    if (worlds.has(index)) return worlds.get(index);
    let depth = 0;
    let matrix = IDENTITY;
    // Walk to the root and compose down (iterative: a rig is a few dozen deep at most, a corrupt cycle is cut).
    const chain = [];
    for (let at = index; at !== undefined && depth < 256; at = parent.get(at), depth += 1) chain.push(at);
    if (depth >= 256) return null;
    for (let i = chain.length - 1; i >= 0; i -= 1) matrix = multiply(matrix, localMatrix(nodes[chain[i]] || {}));
    worlds.set(index, matrix);
    return matrix;
  };

  const sides = new Map(); // key -> { L: [x, y, z], R: [x, y, z] }
  let minY = Infinity; let maxY = -Infinity;
  nodes.forEach((node, index) => {
    const matrix = worldOf(index);
    if (!matrix) return;
    const position = [matrix[12], matrix[13], matrix[14]];
    if (!position.every(Number.isFinite)) return;
    minY = Math.min(minY, position[1]); maxY = Math.max(maxY, position[1]);
    const found = jointSide(node?.name);
    if (!found || !found.key) return;
    const pair = sides.get(found.key) || {};
    pair[found.side] = position;
    sides.set(found.key, pair);
  });
  const height = maxY - minY;
  if (!(height > 0)) return null;

  let leftX = 0; let leftZ = 0;
  for (const pair of sides.values()) {
    if (!pair.L || !pair.R) continue;
    const dx = pair.L[0] - pair.R[0];
    const dz = pair.L[2] - pair.R[2];
    if (Math.hypot(dx, dz) < height * MIN_LATERAL_RATIO) continue;
    leftX += dx; leftZ += dz;
  }
  if (Math.hypot(leftX, leftZ) < height * MIN_LATERAL_RATIO) return null;

  // front = left x up, in the file's own (Y-up) space; then in the app's Z-up scene the model is stood by a quarter turn about x, which
  // sends (x, y, z) to (x, -z, y): the front lies along (fx, -fz) on the ground, and the standard front is -y there.
  const frontX = -leftZ;
  const frontZ = leftX;
  let turn = -QUARTER - Math.atan2(-frontZ, frontX);
  turn = Math.atan2(Math.sin(turn), Math.cos(turn)); // into (-pi, pi]
  const nearest = Math.round(turn / QUARTER) * QUARTER;
  if (Math.abs(turn - nearest) <= SNAP_RAD) turn = Math.atan2(Math.sin(nearest), Math.cos(nearest));
  return Math.abs(turn) < 1e-6 ? null : turn;
}

// The orientation to store for a rigged avatar's GLB JSON, or null when it already faces the standard way or cannot be read.
export function avatarFrontOrientationFromGlbJson(json) {
  const turn = avatarFrontTurnFromGlbJson(json);
  return turn === null ? null : { rotationX: 0, rotationY: 0, rotationZ: turn };
}
