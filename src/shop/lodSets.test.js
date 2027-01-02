// #4115: which placed items are one set, shared by Shop and Build.
import { describe, expect, it } from 'vitest';
import { buildLodSets } from './lodSets.js';
import { findImplicitSets } from './implicitLodSets.js';

const reading = {
  hasTiers: () => true,
  groupIdOf: (object) => object.userData.groupId,
  templateKeyOf: (object) => object.userData.template?.templateId,
  positionOf: (object) => object.position,
  radiusOf: (object) => object.radius ?? 0.5,
};

function item(templateId, x, y, z, { groupId, radius } = {}) {
  return { userData: { template: { templateId }, groupId }, position: { x, y, z }, radius };
}

describe('buildLodSets', () => {
  it('makes a set of a bundle and writes its id on every member', () => {
    const members = [item('a', 0, 0, 0, { groupId: 'g1' }), item('b', 50, 0, 0, { groupId: 'g1' }), item('a', 0, 5, 0, { groupId: 'g2' })];
    const sets = buildLodSets(members, reading);
    expect([...sets.keys()]).toEqual(['g1']); // a bundle of one is decided as a single item
    expect(sets.get('g1').members).toHaveLength(2);
    expect(members[0].userData.lodSetId).toBe('g1');
    expect(members[1].userData.lodSetId).toBe('g1');
    expect(members[2].userData.lodSetId).toBeUndefined();
  });

  it('groups loose items of one product that touch, and nothing else', () => {
    const wall = Array.from({ length: 5 }, (_, i) => item('brick', i * 1, 0, 0));
    const other = item('stone', 2, 0, 0); // in the middle of the wall, another product
    const far = item('brick', 40, 0, 0);
    const sets = buildLodSets([...wall, other, far], reading);
    expect(sets.size).toBe(1);
    const [set] = [...sets.values()];
    expect(set.members).toHaveLength(5);
    expect(other.userData.lodSetId).toBeUndefined();
    expect(far.userData.lodSetId).toBeUndefined();
  });

  it('can leave loose items alone (implicit off) and still makes sets of bundles', () => {
    const wall = Array.from({ length: 5 }, (_, i) => item('brick', i * 1, 0, 0));
    const bundled = [item('a', 0, 10, 0, { groupId: 'g' }), item('a', 1, 10, 0, { groupId: 'g' })];
    const sets = buildLodSets([...wall, ...bundled], { ...reading, implicit: false });
    expect([...sets.keys()]).toEqual(['g']);
  });

  it('skips items without versions and keeps whatever set id they had', () => {
    const kept = item('brick', 0, 0, 0);
    kept.userData.lodSetId = 'old';
    const sets = buildLodSets([kept, item('brick', 1, 0, 0)], { ...reading, hasTiers: (object) => object !== kept });
    expect(kept.userData.lodSetId).toBe('old');
    expect(sets.size).toBe(0);
  });

  // #6117: a loose set's name is kept by anything that holds things by set, so it must not move when something
  // elsewhere does. (Numbered in the order found, moving one product renamed every wall found after it.)
  describe('the name of a loose set (#6117)', () => {
    const withId = { ...reading, idOf: (object) => object.userData.instanceId };
    const wallOf = (prefix, x0, y, n = 4) => Array.from({ length: n }, (_, i) => {
      const brick = item('brick', x0 + i, y, 0);
      brick.userData.instanceId = `${prefix}-${i}`;
      return brick;
    });
    const names = (walls) => walls.map((wall) => wall[0].userData.lodSetId);

    it('is taken from the member with the lowest id, whatever order the items come in', () => {
      const a = wallOf('a', 0, 0);
      const b = wallOf('b', 0, 10);
      buildLodSets([...a, ...b], withId);
      expect(names([a, b])).toEqual(['auto:i:a-0', 'auto:i:b-0']);
      buildLodSets([...b.slice().reverse(), ...a.slice().reverse()], withId);
      expect(names([a, b])).toEqual(['auto:i:a-0', 'auto:i:b-0']);
      for (const brick of [...a, ...b]) expect(brick.userData.lodSetId).toBe(brick.userData.instanceId[0] === 'a' ? 'auto:i:a-0' : 'auto:i:b-0');
    });

    it('stays the same for every other wall when one wall goes, or a product is moved out of one', () => {
      const walls = ['a', 'b', 'c', 'd'].map((prefix, n) => wallOf(prefix, 0, n * 10));
      buildLodSets(walls.flat(), withId);
      const before = names(walls);
      // numbered, the same layout renames the walls after the one that went: that is what this replaces
      const numbered = ['a', 'b', 'c', 'd'].map((prefix, n) => wallOf(prefix, 0, n * 10));
      buildLodSets(numbered.flat(), reading);
      const numberedBefore = names(numbered);
      buildLodSets([...numbered[0], ...numbered[2], ...numbered[3]], reading);
      expect(names([numbered[2], numbered[3]])).not.toEqual([numberedBefore[2], numberedBefore[3]]);
      // named after a member: the wall that went changes nothing for the others
      buildLodSets([...walls[0], ...walls[2], ...walls[3]], withId);
      expect(names([walls[0], walls[2], walls[3]])).toEqual([before[0], before[2], before[3]]);
      // a product dragged off the end of the first wall (not its lowest): every name stands
      walls[0][3].position.x = 200;
      buildLodSets([...walls[0], ...walls[2], ...walls[3]], withId);
      expect(names([walls[0], walls[2], walls[3]])).toEqual([before[0], before[2], before[3]]);
      expect(walls[0][3].userData.lodSetId).toBeUndefined();
    });

    it('changes only for the set whose lowest member left it', () => {
      const a = wallOf('a', 0, 0);
      const b = wallOf('b', 0, 10);
      buildLodSets([...a, ...b], withId);
      a[0].position.x = 300;
      buildLodSets([...a, ...b], withId);
      expect(a[1].userData.lodSetId).toBe('auto:i:a-1');
      expect(a[0].userData.lodSetId).toBeUndefined();
      expect(b[0].userData.lodSetId).toBe('auto:i:b-0');
    });

    it('never gives two sets one name: a long run cut into parts, members without an id, numbers as ids', () => {
      // one run of 90 m is cut into cells; each part is named after its own lowest member
      const long = Array.from({ length: 90 }, (_, i) => {
        const brick = item('brick', i, 0, 0);
        brick.userData.instanceId = `long-${String(i).padStart(3, '0')}`;
        return brick;
      });
      const nameless = [item('brick', 0, 50, 0), item('brick', 1, 50, 0)]; // no id at all: numbered as before
      const numeric = [item('brick', 0, 70, 0), item('brick', 1, 70, 0)];
      numeric[0].userData.instanceId = 7; numeric[1].userData.instanceId = 12;
      const half = [item('brick', 0, 90, 0), item('brick', 1, 90, 0)]; // one member has an id, one does not
      half[1].userData.instanceId = 'half-1';
      const all = [...long, ...nameless, ...numeric, ...half];
      const sets = buildLodSets(all, withId);
      const parts = new Set(long.map((brick) => brick.userData.lodSetId));
      expect(parts.size).toBeGreaterThan(1);
      for (const name of parts) expect(name).toMatch(/^auto:i:long-\d{3}$/);
      expect(nameless[0].userData.lodSetId).toMatch(/^auto:\d+$/);
      expect(numeric[0].userData.lodSetId).toBe('auto:i:12'); // compared as text, like every other id
      expect(half[0].userData.lodSetId).toBe('auto:i:half-1');
      let members = 0;
      for (const set of sets.values()) members += set.members.length;
      expect(members).toBe(all.length); // every item is in exactly one set, so no name was used twice
      expect(sets.size).toBe(parts.size + 3);
    });

    it('leaves the sets themselves as they were: only the names differ', () => {
      const make = () => {
        const out = [];
        for (let i = 0; i < 400; i++) {
          const thing = item(i % 5 === 0 ? 'stone' : 'brick', (i % 40) * 0.9 + (i % 7 === 0 ? 30 : 0), Math.floor(i / 40) * 3, 0, { groupId: i % 50 === 0 ? 'g' : undefined });
          thing.userData.instanceId = `id-${(i * 7919) % 400}`;
          out.push(thing);
        }
        return out;
      };
      const plain = make();
      const named = make();
      const shape = (sets, items) => [...sets.values()].map((set) => set.members.map((m) => items.indexOf(m)).sort((x, y) => x - y).join(',')).sort();
      expect(shape(buildLodSets(named, withId), named)).toEqual(shape(buildLodSets(plain, reading), plain));
    });
  });

  it('gives a set its bounding sphere and biggest member', () => {
    const sets = buildLodSets([item('brick', 0, 0, 0, { radius: 0.5 }), item('brick', 1, 0, 0, { radius: 1 })], reading);
    const [set] = [...sets.values()];
    expect(set.maxMemberRadiusM).toBe(1);
    expect(set.sphere.radiusM).toBeGreaterThan(1);
  });
});

describe('findImplicitSets sizes its grid per product', () => {
  it('finds the same sets as before when a big item of one product sits among small items of another', () => {
    const items = [];
    for (let i = 0; i < 12; i++) items.push({ key: 'small', x: i * 0.3, y: 0, z: 0, radiusM: 0.15 });
    items.push({ key: 'huge', x: 0, y: 0, z: 0, radiusM: 8 });
    items.push({ key: 'huge', x: 10, y: 0, z: 0, radiusM: 8 });
    const sets = findImplicitSets(items);
    const sizes = sets.map((set) => set.length).sort((a, b) => a - b);
    expect(sizes).toEqual([2, 12]); // the small wall, and the two huge items, never mixed
  });
});
