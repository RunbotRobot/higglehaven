// #5867 item 2: the way a rigged avatar faces, read from its skeleton. Pure functions: no database.
import { describe, expect, it } from 'vitest';
import { avatarFrontOrientationFromGlbJson, avatarFrontTurnFromGlbJson, jointSide } from './lib/avatar-facing.js';

// A figure a metre and three-quarters tall with joints on each side, its left at (lx, lz) from the middle (x and z in the file's own Y-up space).
function rig({ lx, lz, names = ['mixamorigLeftUpLeg', 'mixamorigRightUpLeg'], hipsRotation = [0, 0, 0, 1], scale = 1 }) {
  return {
    nodes: [
      { name: 'Scene', scale: [scale, scale, scale], children: [1] },
      { name: 'mixamorigHips', translation: [0, 0.9, 0], rotation: hipsRotation, children: [2, 3, 4] },
      { name: names[0], translation: [lx, -0.02, lz], rotation: [-0.99, 0, 0, 0.07] }, // a flipped local frame, as the provider's rigs have: positions come from the parent
      { name: names[1], translation: [-lx, -0.02, -lz], rotation: [0.99, 0, 0, 0.07] },
      { name: 'mixamorigHeadTop_End', translation: [0, 0.85, 0] },
    ],
  };
}
const deg = (rad) => (rad * 180) / Math.PI;

describe('which way a rigged avatar faces (#5867)', () => {
  it('a standard model (left on +x, so facing +z) needs no turn', () => {
    expect(avatarFrontTurnFromGlbJson(rig({ lx: 0.055, lz: 0 }))).toBeNull();
    expect(avatarFrontOrientationFromGlbJson(rig({ lx: 0.055, lz: 0 }))).toBeNull();
  });

  it('the owner\'s avatar (left on -z, so facing +x) is turned a quarter about the vertical, as their first avatar needed (-95 degrees)', () => {
    const turn = avatarFrontTurnFromGlbJson(rig({ lx: 0, lz: -0.0547 }));
    expect(deg(turn)).toBeCloseTo(-90, 6);
    expect(avatarFrontOrientationFromGlbJson(rig({ lx: 0, lz: -0.0547 }))).toEqual({ rotationX: 0, rotationY: 0, rotationZ: turn });
  });

  it('the other two ways round: facing -x is +90, facing -z is a half turn', () => {
    expect(deg(avatarFrontTurnFromGlbJson(rig({ lx: 0, lz: 0.055 })))).toBeCloseTo(90, 6);
    expect(Math.abs(deg(avatarFrontTurnFromGlbJson(rig({ lx: -0.055, lz: 0 }))))).toBeCloseTo(180, 6);
  });

  it('a front a few degrees off a quarter is the quarter; one well off keeps its own angle', () => {
    const near = 4 * (Math.PI / 180);
    expect(deg(avatarFrontTurnFromGlbJson(rig({ lx: 0.055 * Math.sin(near), lz: -0.055 * Math.cos(near) })))).toBeCloseTo(-90, 6);
    const off = 30 * (Math.PI / 180);
    const turn = avatarFrontTurnFromGlbJson(rig({ lx: 0.055 * Math.cos(off), lz: -0.055 * Math.sin(off) }));
    expect(Math.abs(deg(turn) + 30)).toBeLessThan(1e-6); // facing 30 degrees from +z toward +x: turned back 30
  });

  it('reads the pose through the rig\'s parents: a hips node turned a quarter about the vertical moves the answer with it', () => {
    // left on +x in the hips' own frame, the hips turned -90 degrees about y: left ends up on +z in the file, so the figure faces -x
    const q = [0, Math.sin(-Math.PI / 4), 0, Math.cos(-Math.PI / 4)];
    expect(deg(avatarFrontTurnFromGlbJson(rig({ lx: 0.055, lz: 0, hipsRotation: q })))).toBeCloseTo(90, 5);
  });

  it('is the same at any scale, and ignores a pair too close together to say anything', () => {
    expect(deg(avatarFrontTurnFromGlbJson(rig({ lx: 0, lz: -0.0547, scale: 1.8333 })))).toBeCloseTo(-90, 6);
    expect(avatarFrontTurnFromGlbJson(rig({ lx: 0, lz: -0.001 }))).toBeNull();
  });

  it('knows each way a side is written, and joints on neither side', () => {
    expect(jointSide('mixamorigLeftUpLeg')).toEqual({ side: 'L', key: 'mixamorigupleg' });
    expect(jointSide('mixamorig:RightArm')).toEqual({ side: 'R', key: 'mixamorig:arm' });
    expect(jointSide('upperarm_l')).toMatchObject({ side: 'L' });
    expect(jointSide('Arm.R')).toMatchObject({ side: 'R' });
    expect(jointSide('mixamorigHips')).toBeNull();
    expect(jointSide('Spine')).toBeNull();
    const dotted = rig({ lx: 0, lz: -0.0547, names: ['thigh.L', 'thigh.R'] });
    expect(deg(avatarFrontTurnFromGlbJson(dotted))).toBeCloseTo(-90, 6);
  });

  it('says nothing for a file with no skeleton to read, or a damaged one', () => {
    expect(avatarFrontTurnFromGlbJson(null)).toBeNull();
    expect(avatarFrontTurnFromGlbJson({})).toBeNull();
    expect(avatarFrontTurnFromGlbJson({ nodes: [{ name: 'Mesh' }, { name: 'Other', children: [0, 1] }] })).toBeNull();
    const loop = { nodes: [{ name: 'LeftArm', children: [1] }, { name: 'RightArm', children: [0] }] };
    expect(avatarFrontTurnFromGlbJson(loop)).toBeNull(); // a node that is its own ancestor is not walked for ever
  });
});
