// #6063 (leaf 4): the grid of a lándlet's placements never leaves out one a plain visit of all of them would find.
import { describe, expect, it } from 'vitest';
import { createObstacleIndex } from './obstacleIndex.js';

// A small generator with a fixed seed, so a failure names the same scene every run.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function placement(x, y, radius) {
  return { position: { x, y }, radius };
}
const radiusOf = (p) => p.radius;

// Every placement whose footprint circle comes within reachM of (x, y): what a visit of all of them keeps.
function plainNear(list, x, y, reachM) {
  return list.filter((p) => Math.hypot(p.position.x - x, p.position.y - y) <= reachM + p.radius);
}
function indexNear(index, list, x, y, reachM) {
  const seen = [];
  index.forEachNear(list, x, y, reachM, (p) => { seen.push(p); });
  return seen;
}

function scene(random, count, { span = 60, bigEvery = 97 } = {}) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const big = i % bigEvery === 0;
    list.push(placement((random() - 0.5) * span, (random() - 0.5) * span, big ? 2 + random() * 9 : 0.05 + random() * 1.9));
  }
  return list;
}

// Placements well away from every spot the small tests ask about, in enough cells that the grid is what answers (a
// scene with fewer cells than a question covers is answered with everything, which is right and tells a test nothing).
function elsewhere() {
  const list = [];
  for (let i = 0; i < 60; i++) list.push(placement(200 + (i % 10) * 3, 200 + Math.floor(i / 10) * 3, 0.2));
  return list;
}

describe('createObstacleIndex', () => {
  it('offers every placement a plain visit keeps, and each one once, over many scenes and spots', () => {
    const random = seeded(6063);
    let kept = 0;
    let offered = 0;
    for (let round = 0; round < 6; round++) {
      const list = scene(random, 1500);
      const index = createObstacleIndex({ radiusOf });
      for (let q = 0; q < 150; q++) {
        const x = (random() - 0.5) * 70;
        const y = (random() - 0.5) * 70;
        const reach = 0.1 + random() * 1.5;
        const seen = indexNear(index, list, x, y, reach);
        expect(new Set(seen).size).toBe(seen.length);
        const seenSet = new Set(seen);
        for (const p of plainNear(list, x, y, reach)) {
          expect(seenSet.has(p)).toBe(true);
          kept += 1;
        }
        offered += seen.length;
      }
    }
    expect(kept).toBeGreaterThan(1000);
    // and it is worth having: far fewer are offered than a visit of all of them (1,500 a question)
    expect(offered / (6 * 150)).toBeLessThan(150);
  });

  it('finds a placement that touches the spot only by the edge of its footprint, across a cell line', () => {
    const index = createObstacleIndex({ radiusOf, cellM: 2 });
    const wide = placement(-1.99, 0, 1.99); // centre in the cell to the left; its edge reaches x = 0
    const list = [wide, ...elsewhere()];
    expect(indexNear(index, list, 0.4, 0, 0.4)).toEqual([wide]);
    expect(indexNear(index, list, 7, 0, 0.4)).toEqual([]);
  });

  it('offers a placement wider than a cell, and one whose reach cannot be read, to every question', () => {
    const index = createObstacleIndex({ radiusOf });
    const floor = placement(0, 0, 30);
    const unread = placement(5, 5, NaN);
    const list = [floor, unread, placement(1, 1, 0.2), ...elsewhere()];
    expect(indexNear(index, list, 25, 25, 0.3)).toEqual([floor, unread]);
    expect(index.stats()).toMatchObject({ count: 63, large: 2 });
  });

  it('adds what arrives at the end of the same list without starting again', () => {
    const index = createObstacleIndex({ radiusOf });
    const list = [placement(1, 1, 0.2), ...elsewhere()];
    expect(indexNear(index, list, 1, 1, 0.3)).toEqual([list[0]]);
    const later = placement(1.2, 1, 0.2);
    list.push(later, placement(40, 40, 0.2));
    expect(indexNear(index, list, 1, 1, 0.3)).toEqual([list[0], later]);
    expect(index.stats().count).toBe(63);
  });

  it('starts again for a new list (a reload) and for a list that has got shorter', () => {
    const index = createObstacleIndex({ radiusOf });
    const first = [placement(1, 1, 0.2), placement(1.1, 1, 0.2), ...elsewhere()];
    expect(indexNear(index, first, 1, 1, 0.3)).toEqual([first[0], first[1]]);
    const reloaded = first.filter((p) => p !== first[0]); // how a reload drops placements: a new array
    expect(indexNear(index, reloaded, 1, 1, 0.3)).toEqual([first[1]]);
    expect(indexNear(index, first, 1, 1, 0.3)).toEqual([first[0], first[1]]); // and back to the first list
    first.length = 1; // nothing in Shop shortens a list in place, and it is still answered rightly
    expect(indexNear(index, first, 1, 1, 0.3)).toEqual([first[0]]);
  });

  it('offers, of the placements filed in a cell, exactly those whose reach could touch the question (#6087)', () => {
    // A wall of 3,000 small bricks along one line, like the fleet's: the cells round a spot hold hundreds of them.
    const random = seeded(6087);
    const list = [];
    for (let i = 0; i < 3000; i++) list.push(placement((random() - 0.5) * 30, (random() - 0.5) * 0.4, 0.13));
    const index = createObstacleIndex({ radiusOf });
    let offered = 0;
    let questions = 0;
    for (let q = 0; q < 200; q++) {
      const x = (random() - 0.5) * 30;
      const y = (random() - 0.5) * 3;
      const reach = 0.42; // the avatar's footprint
      const seen = indexNear(index, list, x, y, reach);
      expect(new Set(seen)).toEqual(new Set(plainNear(list, x, y, reach)));
      expect(new Set(seen).size).toBe(seen.length);
      offered += seen.length;
      questions += 1;
    }
    expect(index.stats().large).toBe(0);
    // about 100 bricks stand on each metre of this wall; a question used to be offered the 600 or so in its cells
    expect(offered / questions).toBeLessThan(120);
    expect(offered).toBeGreaterThan(1000); // and the comparison was not of empty answers
  });

  it('touching exactly at the two reaches together is offered', () => {
    const index = createObstacleIndex({ radiusOf });
    const list = [...elsewhere(), placement(1, 0, 0.25)];
    expect(indexNear(index, list, 0, 0, 0.75)).toEqual([list[list.length - 1]]);
    expect(indexNear(index, list, 0, 0, 0.74)).toEqual([]);
  });

  it('stops when a visit says so', () => {
    const index = createObstacleIndex({ radiusOf });
    const list = [placement(0, 0, 0.2), placement(0.1, 0, 0.2), placement(0.2, 0, 0.2)];
    let visits = 0;
    expect(index.forEachNear(list, 0, 0, 0.5, () => { visits += 1; return true; })).toBe(true);
    expect(visits).toBe(1);
    expect(index.forEachNear(list, 0, 0, 0.5, () => false)).toBe(false);
  });

  it('answers a question it cannot place, or a very wide one, with everything', () => {
    const index = createObstacleIndex({ radiusOf });
    const list = scene(seeded(7), 200);
    expect(indexNear(index, list, NaN, 0, 0.5)).toHaveLength(200);
    expect(indexNear(index, list, 0, 0, 1e9)).toHaveLength(200);
  });
});
