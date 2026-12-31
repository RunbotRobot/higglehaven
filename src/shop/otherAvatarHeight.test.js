// #5754: another person's avatar is drawn standing on what is under it, between two reports of where they are.
import { describe, expect, it } from 'vitest';
import { otherAvatarHeightStep, WALKED_RISE_LIMIT_M } from './otherAvatarHeight.js';
import { STEP_HEIGHT_M, STEP_RATE_M_S } from './movementWorld.js';

const DT = 1 / 60;

// One second between two reports, drawn at 60 frames a second, then `afterFrames` more frames waiting for the next
// report. `under(t, feetZ)` is the height of what is under the drawn spot when it is `t` of the way along.
function play({ fromZ, toZ, under, startZ = null, startSpeed = 0, afterFrames = 0, underReported = null }) {
  const frames = [];
  let z = startZ;
  let speed = startSpeed;
  let asked = 0;
  for (let i = 1; i <= 60 + afterFrames; i++) {
    const t = Math.min(1, i / 60);
    const step = otherAvatarHeightStep({
      drawnZ: z, fallSpeedM_S: speed, fromZ, toZ, t, dt: DT,
      standingZ: (feetZ) => { asked += 1; return under(t, feetZ); },
      reportedStandingZ: underReported,
    });
    z = step.z;
    speed = step.fallSpeedM_S;
    frames.push({ t, z, speed });
  }
  return { frames, asked, z, speed, at: (t) => frames[Math.round(t * 60) - 1] };
}

describe('otherAvatarHeightStep', () => {
  it('on level ground is the reported height, and asks nothing of the world', () => {
    const run = play({ fromZ: 2, toZ: 2, under: () => 0 });
    expect(run.frames.every((f) => f.z === 2 && f.speed === 0)).toBe(true);
    expect(run.asked).toBe(0);
  });

  it('starts from the first report when nothing has been drawn yet', () => {
    const step = otherAvatarHeightStep({ drawnZ: null, fromZ: 1, toZ: 1.2, t: 0.01, dt: DT, standingZ: () => 1 });
    expect(step.z).toBe(1);
  });

  it('a step up: level until the drawn spot reaches the step, then climbed at walking pace (not a ramp over the second)', () => {
    const run = play({ fromZ: 0, toZ: 0.3, under: (t) => (t >= 0.6 ? 0.3 : 0) });
    expect(run.at(0.3).z).toBe(0); // a straight line would be 0.09 here, the avatar floating over the ground
    expect(run.at(0.55).z).toBe(0);
    expect(run.at(0.75).z).toBeCloseTo(0.3, 6); // 0.3 m at 3 m/s is a tenth of a second
    expect(run.z).toBeCloseTo(0.3, 6);
    for (let i = 1; i < run.frames.length; i++) {
      expect(run.frames[i].z - run.frames[i - 1].z).toBeLessThanOrEqual(STEP_RATE_M_S * DT + 1e-9); // never a jump
    }
  });

  it('two steps of a stair in one second are climbed one at a time', () => {
    const run = play({
      fromZ: 0, toZ: 0.6,
      under: (t, feetZ) => (t >= 0.7 && feetZ >= 0.3 - STEP_HEIGHT_M ? 0.6 : t >= 0.3 ? 0.3 : 0),
    });
    expect(run.at(0.25).z).toBe(0);
    expect(run.at(0.5).z).toBeCloseTo(0.3, 6);
    expect(run.at(0.65).z).toBeCloseTo(0.3, 6);
    expect(run.z).toBeCloseTo(0.6, 6);
  });

  it('walking off a product: stays on its top until the drawn spot leaves it, then falls faster and faster to the ground', () => {
    const run = play({ fromZ: 4, toZ: 0, under: (t) => (t >= 0.5 ? 0 : 4), afterFrames: 60 });
    expect(run.at(0.25).z).toBe(4); // a straight line would have sunk a metre into the product by now
    expect(run.at(0.5).z).toBeLessThan(4);
    const falling = run.frames.filter((f) => f.t >= 0.5 && f.z > 0);
    for (let i = 2; i < falling.length; i++) {
      const before = falling[i - 2].z - falling[i - 1].z;
      const now = falling[i - 1].z - falling[i].z;
      expect(now).toBeGreaterThan(before); // gravity: each frame further than the last
    }
    // 4 m takes about 0.9 s to fall, more than the half second left: it is still in the air when it arrives over the
    // spot, and carries on down to the reported height
    expect(run.at(1).z).toBeGreaterThan(1);
    expect(run.z).toBe(0);
    expect(run.speed).toBe(0);
    expect(Math.min(...run.frames.map((f) => f.z))).toBe(0); // never through the ground
  });

  it('a report made in mid-fall does not stop the fall: it goes on to the ground, and the next report finds it there', () => {
    // from the top (4 m) the person was 1.5 m into their fall when they reported; nothing is under that spot at 2.5 m
    const first = play({ fromZ: 4, toZ: 2.5, under: (t) => (t >= 0.3 ? 0 : 4), underReported: () => 0, afterFrames: 30 });
    const falling = first.frames.filter((f) => f.t >= 0.3 && f.z > 0);
    for (let i = 2; i < falling.length; i++) {
      expect(falling[i - 1].z - falling[i].z).toBeGreaterThan(falling[i - 2].z - falling[i - 1].z); // no pause on the way
    }
    expect(falling.some((f) => f.z < 2.5)).toBe(true); // through the reported height, not held at it
    expect(first.z).toBe(0);
    expect(first.speed).toBe(0);
    expect(Math.min(...first.frames.map((f) => f.z))).toBe(0); // not through the ground, and not back up to 2.5 after arriving
    const second = play({ fromZ: 2.5, toZ: 0, under: () => 0, underReported: () => 0, startZ: first.z, startSpeed: first.speed });
    expect(second.frames.every((f) => f.z === 0)).toBe(true);
  });

  it('a report made a hand\'s breadth into the fall does not hold the avatar in the air', () => {
    // 0.11 m below the top when they reported, and the next report is a second and a half away
    const run = play({ fromZ: 4, toZ: 3.89, under: (t) => (t >= 0.2 ? 0 : 4), underReported: () => 0, afterFrames: 60 });
    expect(run.at(0.6).z).toBeLessThan(3.5);
    expect(run.z).toBe(0);
    const falling = run.frames.filter((f) => f.t >= 0.2 && f.z > 0);
    for (let i = 2; i < falling.length; i++) {
      expect(falling[i - 1].z - falling[i].z).toBeGreaterThan(falling[i - 2].z - falling[i - 1].z);
    }
  });

  it('the same mid-fall report read twice does not pull the avatar back up', () => {
    // already below it (2.8 m, falling at 5 m/s) when the report of 3.34 m comes round again unchanged
    const run = play({ fromZ: 3.34, toZ: 3.34, under: () => 0, underReported: () => 0, startZ: 2.8, startSpeed: 5 });
    expect(Math.max(...run.frames.map((f) => f.z))).toBeLessThan(2.8);
    expect(run.z).toBe(0);
    expect(run.speed).toBe(0);
  });

  it('with something under the reported spot at that height, the avatar lands on it; in a gap on the way it waits with its speed', () => {
    const landed = play({ fromZ: 4, toZ: 2.5, under: (t) => (t >= 0.3 ? 2.5 : 4), underReported: () => 2.5, afterFrames: 20 });
    expect(landed.z).toBe(2.5);
    expect(landed.speed).toBe(0);
    // the drawn spot crosses a gap (nothing under it) before it reaches the lower product the person landed on
    const gap = play({ fromZ: 4, toZ: 2.5, under: (t) => (t >= 0.3 ? 0 : 4), underReported: () => 2.5 });
    expect(Math.min(...gap.frames.map((f) => f.z))).toBe(2.5); // not below where the person is
    expect(gap.z).toBe(2.5);
  });

  it('a short drop is stepped down at walking pace, not fallen', () => {
    const run = play({ fromZ: 0.3, toZ: 0, under: (t) => (t >= 0.5 ? 0 : 0.3) });
    expect(run.at(0.45).z).toBe(0.3);
    expect(run.frames.every((f) => f.speed === 0)).toBe(true);
    expect(run.z).toBe(0);
  });

  it('never goes lower than the person did, or higher: a product this viewer has not loaded yet', () => {
    // they stepped from 4 m up to 4.3 m on something that is not there for this viewer: the world says ground
    const up = play({ fromZ: 4, toZ: 4.3, under: () => 0, afterFrames: 30 });
    expect(Math.min(...up.frames.map((f) => f.z))).toBe(4);
    expect(up.at(0.9).z).toBe(4);
    expect(up.z).toBeCloseTo(4.3, 6); // once arrived, the reported height is the answer
    // and a top the world offers above both reports is not climbed
    const level = play({ fromZ: 1, toZ: 0.9, under: () => 5 });
    expect(Math.max(...level.frames.map((f) => f.z))).toBe(1);
  });

  it('sloping ground is followed as it rises', () => {
    const run = play({ fromZ: 10, toZ: 10.4, under: (t) => 10 + 0.4 * t });
    for (const f of run.frames) expect(Math.abs(f.z - (10 + 0.4 * f.t))).toBeLessThan(0.02);
  });

  it('a rise too big to have been walked is drawn as a straight line, as it always was', () => {
    const run = play({ fromZ: 0, toZ: WALKED_RISE_LIMIT_M + 2, under: () => 0 });
    expect(run.asked).toBe(0);
    expect(run.at(0.5).z).toBeCloseTo((WALKED_RISE_LIMIT_M + 2) / 2, 6);
    expect(run.z).toBeCloseTo(WALKED_RISE_LIMIT_M + 2, 6);
  });

  it('a height it was still falling from is not forgotten when the next report is level', () => {
    const run = play({ fromZ: 0, toZ: 0, under: () => 0, startZ: 2, startSpeed: 3 });
    expect(run.frames[0].z).toBeLessThan(2);
    expect(run.frames[0].z).toBeGreaterThan(1.9);
    expect(run.z).toBe(0);
  });
});
