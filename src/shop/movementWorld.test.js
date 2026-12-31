// #3293 (leaf 2/6 of #3291): the world adapter seam. A fake world blocks,
// lands and clamps through the same functions Shop's default world uses, and
// Shop's default adapter answers exactly what the old direct reads did
// (loaded landlets only, group offset added, live radius/terrain).
import { describe, expect, it } from 'vitest';
import flightSource from './flightMovement.js?raw';
import {
  setMovementWorld, movementWorld, createShopMovementWorld, createSellMovementWorld,
  positionBlockedIn, landingObstructionTopZIn, clampRadiusIn, overlappedObstacleCentersIn, stepLeavesOverlap,
  supportTopZIn, walkingAltitudeStep, STEP_HEIGHT_M, STEP_RATE_M_S,
} from './movementWorld.js';

// Axis-aligned boxes: enough geometry to exercise the seam without three.js.
const geometry = {
  meshDimensions: (mesh) => mesh.size,
  footprintCorners: (mesh, x, y) => {
    const hw = mesh.size.width / 2;
    const hd = mesh.size.depth / 2;
    return [[x + hw, y + hd], [x + hw, y - hd], [x - hw, y - hd], [x - hw, y + hd]];
  },
  footprintsOverlap: (a, b) => {
    const box = (c) => ({ minX: c[2][0], maxX: c[0][0], minY: c[2][1], maxY: c[0][1] });
    const A = box(a);
    const B = box(b);
    return !(A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY);
  },
  isFlooring: (template) => template === 'flooring',
};

function mesh({ x = 0, y = 0, z = 0, width = 2, depth = 2, height = 2, template = 'crate' } = {}) {
  return { position: { x, y, z }, size: { width, depth, height }, userData: { template } };
}
function avatarCorners(x, y, half = 0.25) {
  return [[x + half, y + half], [x + half, y - half], [x - half, y - half], [x - half, y + half]];
}
// A world that is not Shop's: one obstacle list, flat ground, fixed radius.
function fakeWorld(meshes, { radius = 10, origin = [0, 0, 0] } = {}) {
  return {
    forEachObstacle(visit) {
      for (const m of meshes) if (visit(m, ...origin) === true) return true;
      return false;
    },
    groundHeightAt: () => 0,
    worldRadiusM: () => radius,
  };
}

describe('positionBlockedIn / landingObstructionTopZIn through a fake world', () => {
  it('blocks on a horizontal overlap with vertical overlap, not beside or above it', () => {
    const world = fakeWorld([mesh({ x: 5, y: 5, z: 1, height: 2 })]); // occupies z 0..2
    expect(positionBlockedIn(world, geometry, avatarCorners(5, 5), 0.5, 1.8)).toBe(true);
    expect(positionBlockedIn(world, geometry, avatarCorners(9, 5), 0.5, 1.8)).toBe(false);
    expect(positionBlockedIn(world, geometry, avatarCorners(5, 5), 2, 1.8)).toBe(false); // standing on top
    expect(positionBlockedIn(world, geometry, avatarCorners(5, 5), 5, 1.8)).toBe(false); // flying above
  });

  it('never treats flooring as an obstacle or a landing surface', () => {
    const world = fakeWorld([mesh({ x: 0, y: 0, z: 0.05, height: 0.1, template: 'flooring' })]);
    expect(positionBlockedIn(world, geometry, avatarCorners(0, 0), 0, 1.8)).toBe(false);
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(0, 0))).toBe(null);
  });

  it('lands on the highest top under the footprint, ignoring avatar z', () => {
    const world = fakeWorld([
      mesh({ x: 0, y: 0, z: 0.5, height: 1 }), // top at 1
      mesh({ x: 0, y: 0, z: 1.5, height: 3 }), // top at 3
      mesh({ x: 20, y: 20, z: 5, height: 10 }), // elsewhere
    ]);
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(0, 0))).toBe(3);
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(-9, -9))).toBe(null);
  });

  it("adds the world's own origin offset to every obstacle (x, y and z)", () => {
    const world = fakeWorld([mesh({ x: 1, y: 1, z: 1, height: 2 })], { origin: [10, 20, 3] });
    // obstacle sits at world (11, 21), z 3..5
    expect(positionBlockedIn(world, geometry, avatarCorners(11, 21), 4, 1.8)).toBe(true);
    expect(positionBlockedIn(world, geometry, avatarCorners(1, 1), 4, 1.8)).toBe(false);
    expect(positionBlockedIn(world, geometry, avatarCorners(11, 21), 0, 1.8)).toBe(false); // below it
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(11, 21))).toBe(5);
  });

  it('stops walking at the first blocking obstacle', () => {
    let visited = 0;
    const world = {
      forEachObstacle(visit) {
        for (const m of [mesh({ x: 0, y: 0 }), mesh({ x: 0, y: 0 })]) {
          visited++;
          if (visit(m, 0, 0, 0) === true) return true;
        }
        return false;
      },
    };
    expect(positionBlockedIn(world, geometry, avatarCorners(0, 0), 0.5, 1.8)).toBe(true);
    expect(visited).toBe(1);
  });
});

describe('clampRadiusIn', () => {
  it('pulls a point radially back inside the radius, in place', () => {
    const p = { x: 30, y: 40 }; // distance 50
    clampRadiusIn(fakeWorld([]), p, 5);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(5);
    expect(p.x / p.y).toBeCloseTo(30 / 40);
  });

  it('leaves a point already inside alone', () => {
    const p = { x: 1, y: 1 };
    clampRadiusIn(fakeWorld([]), p, 5);
    expect(p).toEqual({ x: 1, y: 1 });
  });

  it('is a no-op while the world has no boundary yet', () => {
    const p = { x: 300, y: 400 };
    clampRadiusIn(fakeWorld([], { radius: null }), p, 5);
    expect(p).toEqual({ x: 300, y: 400 });
  });
});

describe("Shop's default world", () => {
  function shopWorld() {
    const state = {
      radius: null,
      landlets: new Map(),
      terrainCalls: [],
    };
    const world = createShopMovementWorld({
      landlets: () => state.landlets,
      terrainHeightAt: (x, y) => { state.terrainCalls.push([x, y]); return x + y; },
      worldRadiusM: () => state.radius,
    });
    return { state, world };
  }
  const entry = (loaded, objects, [x, y, z]) => ({ loaded, objects, group: { position: { x, y, z } } });

  it('walks only loaded landlets, handing out each landlet group position as the origin', () => {
    const { state, world } = shopWorld();
    const a = mesh();
    const b = mesh();
    const hidden = mesh();
    state.landlets.set('a', entry(true, [a], [1, 2, 3]));
    state.landlets.set('b', entry(true, [b], [10, 20, 30]));
    state.landlets.set('far', entry(false, [hidden], [99, 99, 99]));
    const seen = [];
    world.forEachObstacle((m, x, y, z) => { seen.push([m, x, y, z]); });
    expect(seen).toEqual([[a, 1, 2, 3], [b, 10, 20, 30]]);
  });

  it('reads the landlet map, radius and terrain live, not as a snapshot', () => {
    const { state, world } = shopWorld();
    expect(world.worldRadiusM()).toBe(null);
    state.radius = 120;
    expect(world.worldRadiusM()).toBe(120);
    expect(world.groundHeightAt(3, 4)).toBe(7);
    expect(state.terrainCalls).toEqual([[3, 4]]);
    state.landlets = new Map([['late', entry(true, [mesh()], [0, 0, 0])]]);
    let count = 0;
    world.forEachObstacle(() => { count++; });
    expect(count).toBe(1);
  });

  it('collides and lands exactly as the old direct landlet walk did', () => {
    const { state, world } = shopWorld();
    // landlet elevated 4 m, a crate at local (2, 2, 1), 2 tall -> world z 4..6 at (12, 12)
    state.landlets.set('a', entry(true, [mesh({ x: 2, y: 2, z: 1, height: 2 })], [10, 10, 4]));
    expect(positionBlockedIn(world, geometry, avatarCorners(12, 12), 5, 1.8)).toBe(true);
    expect(positionBlockedIn(world, geometry, avatarCorners(12, 12), 6, 1.8)).toBe(false);
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(12, 12))).toBe(6);
  });
});

// #6063: with footprintRadiusOf the Shop world answers a footprint question from a grid of each lándlet's placements.
// Every question must come out exactly as it does from a visit of every placement.
describe("Shop's world answering by place (#6063)", () => {
  function seeded(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  const footprintRadiusOf = (m) => Math.hypot(m.size.width, m.size.depth) / 2;
  const entry = (loaded, objects, [x, y, z]) => ({ loaded, objects, group: { position: { x, y, z } } });
  function pair(landlets) {
    const base = { landlets: () => landlets, terrainHeightAt: () => 0, worldRadiusM: () => null };
    return { plain: createShopMovementWorld(base), placed: createShopMovementWorld({ ...base, footprintRadiusOf }) };
  }
  // A lándlet of boxes: mostly brick-sized and crate-sized, stacked up to four high, with the odd floor, wide slab,
  // and placement still arriving.
  function boxes(random, count, span) {
    const list = [];
    for (let i = 0; i < count; i++) {
      const wide = i % 53 === 0;
      const width = wide ? 3 + random() * 8 : 0.1 + random() * 1.4;
      const depth = wide ? 3 + random() * 8 : 0.1 + random() * 1.4;
      const height = 0.07 + random() * (i % 3 === 0 ? 2 : 0.3);
      const m = mesh({
        x: (random() - 0.5) * span, y: (random() - 0.5) * span, z: height / 2 + Math.floor(random() * 4) * 0.3,
        width, depth, height, template: i % 41 === 0 ? 'flooring' : 'crate',
      });
      if (i % 29 === 0) m.userData.pendingSolid = true;
      list.push(m);
    }
    return list;
  }
  function sameAnswers(plain, placed, random, spots, span) {
    let blocked = 0;
    let supported = 0;
    for (let i = 0; i < spots; i++) {
      const corners = avatarCorners((random() - 0.5) * span, (random() - 0.5) * span, 0.15 + random() * 0.3);
      const feetZ = Math.floor(random() * 5) * 0.3;
      const a = positionBlockedIn(plain, geometry, corners, feetZ, 1.8);
      expect(positionBlockedIn(placed, geometry, corners, feetZ, 1.8)).toBe(a);
      if (a) blocked += 1;
      expect(landingObstructionTopZIn(placed, geometry, corners)).toBe(landingObstructionTopZIn(plain, geometry, corners));
      const top = supportTopZIn(plain, geometry, corners, feetZ, STEP_HEIGHT_M, 1.8);
      expect(supportTopZIn(placed, geometry, corners, feetZ, STEP_HEIGHT_M, 1.8)).toBe(top);
      expect(supportTopZIn(placed, geometry, corners, feetZ)).toBe(supportTopZIn(plain, geometry, corners, feetZ));
      if (top !== null) supported += 1;
      const order = (c) => c.map((p) => `${p.x},${p.y}`).sort();
      expect(order(overlappedObstacleCentersIn(placed, geometry, corners, feetZ, 1.8)))
        .toEqual(order(overlappedObstacleCentersIn(plain, geometry, corners, feetZ, 1.8)));
    }
    return { blocked, supported };
  }

  it('a world made without footprintRadiusOf has no answer by place, and is asked for everything as before', () => {
    const { plain, placed } = pair(new Map());
    expect(plain.forEachObstacleNear).toBeUndefined();
    expect(typeof placed.forEachObstacleNear).toBe('function');
  });

  it('blocks, lands, supports and finds overlaps exactly as a visit of every placement does', () => {
    const random = seeded(5754);
    const landlets = new Map([
      ['a', entry(true, boxes(random, 1400, 40), [100, -50, 2.5])],
      ['b', entry(true, boxes(random, 600, 40), [141, -50, 0])],
      ['not loaded', entry(false, boxes(random, 50, 40), [100, -50, 0])],
    ]);
    const { plain, placed } = pair(landlets);
    // spots spread over both lándlets (world x from 75 to 165, y from -75 to -25)
    let blocked = 0;
    let supported = 0;
    for (let i = 0; i < 500; i++) {
      const x = 75 + random() * 90;
      const y = -75 + random() * 50;
      const corners = avatarCorners(x, y, 0.15 + random() * 0.3);
      const feetZ = (i % 2 ? 2.5 : 0) + Math.floor(random() * 5) * 0.3;
      const a = positionBlockedIn(plain, geometry, corners, feetZ, 1.8);
      expect(positionBlockedIn(placed, geometry, corners, feetZ, 1.8)).toBe(a);
      if (a) blocked += 1;
      expect(landingObstructionTopZIn(placed, geometry, corners)).toBe(landingObstructionTopZIn(plain, geometry, corners));
      const top = supportTopZIn(plain, geometry, corners, feetZ, STEP_HEIGHT_M, 1.8);
      expect(supportTopZIn(placed, geometry, corners, feetZ, STEP_HEIGHT_M, 1.8)).toBe(top);
      if (top !== null) supported += 1;
      const order = (c) => c.map((p) => `${p.x},${p.y}`).sort();
      expect(order(overlappedObstacleCentersIn(placed, geometry, corners, feetZ, 1.8)))
        .toEqual(order(overlappedObstacleCentersIn(plain, geometry, corners, feetZ, 1.8)));
    }
    // the scene really exercises each answer
    expect(blocked).toBeGreaterThan(50);
    expect(supported).toBeGreaterThan(20);
  });

  it('is still exact when placements are turned: the reach is half the diagonal, whatever the turn', () => {
    // The real footprint is a rectangle turned about its centre (build/scene.js footprintCorners), tested for overlap
    // by separating axes. Stand-ins for both, so a reach that was too short for a turned placement would show here.
    const turned = {
      ...geometry,
      footprintCorners: (m, x, y) => {
        const hw = m.size.width / 2;
        const hd = m.size.depth / 2;
        const cos = Math.cos(m.turn ?? 0);
        const sin = Math.sin(m.turn ?? 0);
        return [[hw, hd], [hw, -hd], [-hw, -hd], [-hw, hd]].map(([lx, ly]) => [x + lx * cos - ly * sin, y + lx * sin + ly * cos]);
      },
      footprintsOverlap: (a, b) => {
        for (const shape of [a, b]) {
          for (let i = 0; i < 2; i++) {
            const ax = shape[i][0] - shape[i + 1][0];
            const ay = shape[i][1] - shape[i + 1][1];
            const span = (c) => c.map((p) => p[0] * ax + p[1] * ay);
            const A = span(a);
            const B = span(b);
            if (Math.max(...A) < Math.min(...B) || Math.max(...B) < Math.min(...A)) return false;
          }
        }
        return true;
      },
    };
    const random = seeded(2026);
    const objects = [];
    for (let i = 0; i < 1500; i++) {
      // long thin planks at every turn: the corner of one reaches far further than its width
      const m = mesh({ x: (random() - 0.5) * 40, y: (random() - 0.5) * 40, z: 0.5, width: 0.1 + random() * 7, depth: 0.08 + random() * 0.3, height: 1 });
      m.turn = random() * Math.PI * 2;
      objects.push(m);
    }
    const { plain, placed } = pair(new Map([['a', entry(true, objects, [5, -5, 0])]]));
    let blocked = 0;
    for (let i = 0; i < 600; i++) {
      const corners = avatarCorners(5 + (random() - 0.5) * 40, -5 + (random() - 0.5) * 40, 0.1 + random() * 0.3);
      const a = positionBlockedIn(plain, turned, corners, 0.2, 1.8);
      expect(positionBlockedIn(placed, turned, corners, 0.2, 1.8)).toBe(a);
      expect(landingObstructionTopZIn(placed, turned, corners)).toBe(landingObstructionTopZIn(plain, turned, corners));
      if (a) blocked += 1;
    }
    expect(blocked).toBeGreaterThan(100);
    expect(blocked).toBeLessThan(600); // of 600: some spots are clear, so both answers are exercised
  });

  it('visits a small share of the placements for one question', () => {
    const random = seeded(11);
    const landlets = new Map([['a', entry(true, boxes(random, 3000, 60), [0, 0, 0])]]);
    const { plain, placed } = pair(landlets);
    const count = (world) => {
      let visits = 0;
      const counting = {
        ...world,
        forEachObstacle: (visit) => world.forEachObstacle((...args) => { visits += 1; return visit(...args); }),
      };
      if (world.forEachObstacleNear) {
        counting.forEachObstacleNear = (x, y, r, visit) => world.forEachObstacleNear(x, y, r, (...args) => { visits += 1; return visit(...args); });
      }
      landingObstructionTopZIn(counting, geometry, avatarCorners(3, 4));
      return visits;
    };
    const all = count(plain);
    const near = count(placed);
    expect(all).toBeGreaterThan(2800);
    expect(near).toBeLessThan(all / 10);
  });

  it('keeps up with a lándlet that arrives in stages, reloads, and whose placements turn solid', () => {
    const random = seeded(3);
    const objects = boxes(random, 300, 30);
    const landlets = new Map([['a', entry(true, objects, [10, 10, 1])]]);
    const { plain, placed } = pair(landlets);
    // sameAnswers asks around the origin; the lándlet stands at (10, 10), so much of it is in reach
    const spots = () => sameAnswers(plain, placed, seeded(99), 150, 30);
    spots();
    objects.push(...boxes(random, 300, 30)); // the next stage arrives in the same list
    spots();
    for (const m of objects) m.userData.pendingSolid = false; // everything has arrived: all of it is solid now
    const settled = spots();
    expect(settled.blocked).toBeGreaterThan(10);
    landlets.get('a').objects = objects.filter((m, i) => i % 2 === 0); // a reload that drops half: a new list
    spots();
    landlets.get('a').objects = []; // unloaded content
    const empty = spots();
    expect(empty.blocked).toBe(0);
    expect(empty.supported).toBe(0);
  });
});

describe('the registry', () => {
  it('hands back the registered world', () => {
    const world = fakeWorld([]);
    setMovementWorld(world);
    expect(movementWorld()).toBe(world);
  });
});

// flightMovement.js has no unit-test pool (three.js, live Shop state), so the
// structural promise of the seam is pinned in its source: the core reads
// obstacles, ground height and the boundary radius only through the adapter.
describe('flightMovement.js reads its world through the adapter', () => {
  function body(name) {
    const start = flightSource.search(new RegExp(`function ${name}\\(`));
    expect(start, `${name} exists`).toBeGreaterThanOrEqual(0);
    const open = flightSource.indexOf('{', flightSource.indexOf(')', start));
    let depth = 0;
    for (let i = open; i < flightSource.length; i++) {
      if (flightSource[i] === '{') depth++;
      else if (flightSource[i] === '}' && --depth === 0) return flightSource.slice(open, i + 1);
    }
    throw new Error(`unbalanced ${name}`);
  }

  it('collision and landing no longer walk Shop landlets directly', () => {
    expect(body('shopPositionBlocked')).not.toContain('shopLandlets');
    expect(body('shopLandingObstructionTopZ')).not.toContain('shopLandlets');
  });

  it('only the default registration touches shopTerrainHeightAtM and shopWorldRadiusM as values', () => {
    const code = flightSource
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code.match(/shopTerrainHeightAtM\(/g) ?? []).toHaveLength(1);
    expect(code.match(/\bshopWorldRadiusM\b/g) ?? []).toHaveLength(2); // the import and the getter
  });
});

// #3295: Sell's world. A rectangular ground, products at the scene origin, flat.
describe('createSellMovementWorld', () => {
  const bounds = { minX: -5, maxX: 5, minY: -3, maxY: 3 };
  const make = (meshes = [], b = bounds) => createSellMovementWorld({ showcaseMeshes: () => meshes, groundBounds: () => b });

  it('visits every showcase mesh with a zero origin and stops early on true', () => {
    const meshes = [mesh({ x: 1 }), mesh({ x: 2 })];
    const world = make(meshes);
    const seen = [];
    expect(world.forEachObstacle((m, ox, oy, oz) => { seen.push([m.position.x, ox, oy, oz]); return false; })).toBe(false);
    expect(seen).toEqual([[1, 0, 0, 0], [2, 0, 0, 0]]);
    expect(world.forEachObstacle(() => true)).toBe(true);
  });

  it('reads the current page each call, not a snapshot', () => {
    let meshes = [mesh()];
    const world = createSellMovementWorld({ showcaseMeshes: () => meshes, groundBounds: () => bounds });
    meshes = [];
    let count = 0;
    world.forEachObstacle(() => { count++; return false; });
    expect(count).toBe(0);
  });

  it('has flat ground and a radius through the ground corners', () => {
    const world = make();
    expect(world.groundHeightAt(3, -2)).toBe(0);
    expect(world.worldRadiusM()).toBeCloseTo(Math.hypot(10, 6) / 2);
  });

  it('has no boundary until a ground exists', () => {
    const world = make([], null);
    expect(world.worldRadiusM()).toBeNull();
    const position = { x: 99, y: 99 };
    clampRadiusIn(world, position, 5);
    expect(position).toEqual({ x: 99, y: 99 });
  });

  it('clamps to the rectangle, clearance in from each edge', () => {
    const world = make();
    // Same call shape the movement core uses: radius minus clearance.
    const radius = world.worldRadiusM();
    const position = { x: 40, y: -40 };
    clampRadiusIn(world, position, radius - 0.5);
    expect(position.x).toBeCloseTo(4.5);
    expect(position.y).toBeCloseTo(-2.5);
  });

  it('does not bound the follow camera, only the avatar', () => {
    const world = make();
    const camera = { x: 40, y: -40 };
    clampRadiusIn(world, camera, -10, true);
    expect(camera).toEqual({ x: 40, y: -40 });
    const avatar = { x: 40, y: -40 };
    clampRadiusIn(world, avatar, world.worldRadiusM() - 0.5);
    expect(avatar.x).toBeCloseTo(4.5);
  });

  it('still bounds the camera in a world that does not opt out (Shop)', () => {
    const shopLike = { forEachObstacle: () => false, groundHeightAt: () => 0, worldRadiusM: () => 10 };
    const camera = { x: 40, y: 0 };
    clampRadiusIn(shopLike, camera, 8, true);
    expect(camera.x).toBeCloseTo(8);
  });

  it('leaves a position already inside untouched', () => {
    const world = make();
    const position = { x: 1, y: 1 };
    clampRadiusIn(world, position, world.worldRadiusM() - 0.5);
    expect(position).toEqual({ x: 1, y: 1 });
  });

  it('collapses to the centre line when the ground is narrower than the clearance', () => {
    const world = make([], { minX: -0.2, maxX: 0.2, minY: -3, maxY: 3 });
    const position = { x: 5, y: 0 };
    clampRadiusIn(world, position, world.worldRadiusM() - 1);
    expect(position.x).toBeCloseTo(0);
  });

  it('is blocked by and lands on a showcase product through the shared functions', () => {
    const world = make([mesh({ x: 2, y: 0, height: 2 })]);
    expect(positionBlockedIn(world, geometry, avatarCorners(2, 0), 0, 1.7)).toBe(true);
    expect(positionBlockedIn(world, geometry, avatarCorners(-3, 0), 0, 1.7)).toBe(false);
    expect(landingObstructionTopZIn(world, geometry, avatarCorners(2, 0))).toBe(1);
  });
});

// #5020: a person standing inside a product (a recording showed one held against a door in every direction) can walk out
// in any direction that takes them away from what they overlap, and not deeper in.
describe('walking out of an overlap (#5020)', () => {
  const crate = mesh({ x: 0, y: 0, width: 2, depth: 2 });
  const world = fakeWorld([crate]);
  const inside = (x, y) => overlappedObstacleCentersIn(world, geometry, avatarCorners(x, y), 0, 1.7);

  it('finds the centre of each obstacle the footprint overlaps, and none when clear', () => {
    expect(inside(0.9, 0)).toEqual([{ x: 0, y: 0 }]);
    expect(inside(3, 0)).toEqual([]);
  });

  it('allows a step away from the overlapped centre in every direction that leaves, and refuses one that goes deeper', () => {
    const centers = inside(0.9, 0.2);
    expect(stepLeavesOverlap(0.9, 0.2, 0.1, 0, centers)).toBe(true); // out through the near side
    expect(stepLeavesOverlap(0.9, 0.2, 0, 0.1, centers)).toBe(true); // along the side, away from the centre
    expect(stepLeavesOverlap(0.9, 0.2, -0.1, 0, centers)).toBe(false); // into the product
    expect(stepLeavesOverlap(3, 0, 0.1, 0, [])).toBe(false); // nothing overlapped: nothing to allow
  });

  it('with two overlapped products, a step must leave both', () => {
    const both = overlappedObstacleCentersIn(fakeWorld([crate, mesh({ x: 1.6, y: 0, width: 2, depth: 2 })]), geometry, avatarCorners(0.8, 0), 0, 1.7);
    expect(both).toHaveLength(2);
    expect(stepLeavesOverlap(0.8, 0, 0, 0.1, both)).toBe(false); // exactly between them: moving sideways leaves neither further
    expect(stepLeavesOverlap(0.8, 0, 0.1, 0.1, both)).toBe(false); // away from one is toward the other
  });
});

// #5754: walking up short rises and falling off edges.
describe('what a walking avatar stands on (#5754)', () => {
  const low = mesh({ z: 0.1, height: 0.2 }); // top at 0.2: a footpath-sized rise
  const stair = mesh({ z: 0.25, height: 0.5, x: 5 }); // top at 0.5: more than one step from the ground
  const wall = mesh({ z: 1, height: 2, x: 10 }); // top at 2
  const world = fakeWorld([low, stair, wall]);

  it('finds a rise under the limit as the support', () => {
    expect(supportTopZIn(world, geometry, avatarCorners(0, 0), 0)).toBeCloseTo(0.2);
  });
  it('does not treat a rise over the limit as a step, from the ground', () => {
    expect(supportTopZIn(world, geometry, avatarCorners(5, 0), 0)).toBeNull();
    expect(STEP_HEIGHT_M).toBeLessThan(0.5);
  });
  it('finds the second stair from the first (a two-step stair is climbed one step at a time)', () => {
    expect(supportTopZIn(world, geometry, avatarCorners(5, 0), 0.2)).toBeCloseTo(0.5);
  });
  it('never takes a tall product as a step', () => {
    expect(supportTopZIn(world, geometry, avatarCorners(10, 0), 0)).toBeNull();
  });
  it('finds nothing under a spot with no product, so the ground is the support', () => {
    expect(supportTopZIn(world, geometry, avatarCorners(-5, 0), 0)).toBeNull();
  });
  it('picks the highest of several tops under the feet that are within a step', () => {
    const w = fakeWorld([mesh({ z: 0.05, height: 0.1 }), mesh({ z: 0.15, height: 0.3 })]);
    expect(supportTopZIn(w, geometry, avatarCorners(0, 0), 0)).toBeCloseTo(0.3);
  });
  it('ignores flooring', () => {
    const w = fakeWorld([mesh({ z: 0.1, height: 0.2, template: 'flooring' })]);
    expect(supportTopZIn(w, geometry, avatarCorners(0, 0), 0)).toBeNull();
  });

  // #5766: the owner's rule: the same bricks set out as stairs are climbed; stacked straight up they are a wall.
  describe('only a top with somewhere to stand is a support (#5766)', () => {
    const body = 1.8;
    const lower = mesh({ z: 0.1, height: 0.2 }); // top 0.2, spans x -1..1
    const upper = mesh({ z: 0.3, height: 0.2 }); // stands on it: top 0.4, same footprint
    it('a stack of short bricks is not stairs: with the course above in the way, the lower top is no support', () => {
      const wall = fakeWorld([lower, upper]);
      // the old rule climbed the whole stack one course at a time; the avatar's centre is over the wall
      expect(supportTopZIn(wall, geometry, avatarCorners(0, 0), 0)).toBeCloseTo(0.2);
      expect(supportTopZIn(wall, geometry, avatarCorners(0, 0), 0, undefined, body)).toBeNull();
      expect(supportTopZIn(wall, geometry, avatarCorners(0, 0), 0.2, undefined, body)).toBeCloseTo(0.4); // already on top of the first: nothing above it
    });
    it('a toothed wall end, where a course sticks out under the footprint, is not footing', () => {
      const tooth = mesh({ z: 0.1, height: 0.2 }); // spans x -1..1
      const world = fakeWorld([tooth]);
      // the footprint reaches 5 cm onto the brick, the middle of the feet is off it
      expect(supportTopZIn(world, geometry, avatarCorners(1.2, 0), 0, undefined, body)).toBeNull();
      // the old rule took it
      expect(supportTopZIn(world, geometry, avatarCorners(1.2, 0), 0)).toBeCloseTo(0.2);
      // with the middle over the brick it is a step as before
      expect(supportTopZIn(world, geometry, avatarCorners(0.9, 0), 0, undefined, body)).toBeCloseTo(0.2);
    });
    it('the same bricks as stairs, each further along than the last, are still climbed', () => {
      const stairs = fakeWorld([mesh({ x: 0, z: 0.1, height: 0.2 }), mesh({ x: 2, z: 0.3, height: 0.2 })]);
      expect(supportTopZIn(stairs, geometry, avatarCorners(0, 0), 0, undefined, body)).toBeCloseTo(0.2);
      expect(supportTopZIn(stairs, geometry, avatarCorners(1, 0), 0.2, undefined, body)).toBeCloseTo(0.4);
      expect(supportTopZIn(stairs, geometry, avatarCorners(2, 0), 0.2, undefined, body)).toBeCloseTo(0.4);
    });
    it('a lone short brick is a step, as before', () => {
      expect(supportTopZIn(fakeWorld([lower]), geometry, avatarCorners(0, 0), 0, undefined, body)).toBeCloseTo(0.2);
    });
  });
});

describe('the height of a walking avatar, frame by frame (#5754)', () => {
  it('climbs a rise over several frames, never in one', () => {
    let altitudeM = 0;
    let fall = 0;
    const frames = [];
    for (let i = 0; i < 40 && altitudeM < 0.3; i++) {
      ({ altitudeM, fallSpeedM_S: fall } = walkingAltitudeStep(altitudeM, 0.3, fall, 1 / 60));
      frames.push(altitudeM);
    }
    expect(frames.length).toBeGreaterThan(3);
    expect(frames[frames.length - 1]).toBeCloseTo(0.3);
    expect(frames[0]).toBeLessThanOrEqual(STEP_RATE_M_S / 60 + 1e-9);
  });
  it('steps down a short drop at the same pace, with no fall speed', () => {
    const r = walkingAltitudeStep(0.3, 0, 0, 1 / 60);
    expect(r.fallSpeedM_S).toBe(0);
    expect(r.altitudeM).toBeCloseTo(0.3 - STEP_RATE_M_S / 60);
  });
  it('falls under gravity off a high edge: speeding up, then landing exactly on the ground', () => {
    let altitudeM = 2;
    let fall = 0;
    const speeds = [];
    for (let i = 0; i < 200 && altitudeM > 0; i++) {
      ({ altitudeM, fallSpeedM_S: fall } = walkingAltitudeStep(altitudeM, 0, fall, 1 / 60));
      speeds.push(fall);
    }
    expect(altitudeM).toBe(0);
    expect(fall).toBe(0);
    expect(Math.max(...speeds)).toBeGreaterThan(4); // sqrt(2 * 9.81 * 2) is about 6.3
    expect(speeds[5]).toBeGreaterThan(speeds[1]);
  });
  it('lands on a lower product, not through it, and keeps a fall going once started', () => {
    let r = walkingAltitudeStep(1.2, 0.5, 0, 1 / 60);
    expect(r.fallSpeedM_S).toBeGreaterThan(0);
    r = walkingAltitudeStep(r.altitudeM, 0.5, r.fallSpeedM_S, 1 / 60);
    expect(r.altitudeM).toBeGreaterThanOrEqual(0.5);
  });
});
