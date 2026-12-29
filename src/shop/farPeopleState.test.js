import { describe, expect, it } from 'vitest';
import { createFarPeopleState, applyFarList, farPeopleToDraw, farAskDue, handFarPersonOver, seedFarPerson, FAR_HANDOVER_WALK_M, FAR_BLEND_MS, FAR_ASK_INTERVAL_MS, FAR_PEOPLE_CAP, FAR_SEED_HOLD_MS } from './farPeopleState.js';

const p = (id, x, y = 0) => ({ id, x, y, z: 0, heading: 1 });

describe('the far ring as the page keeps it (#5782)', () => {
  it('asks on its own interval', () => {
    expect(farAskDue(null, 0)).toBe(true);
    expect(farAskDue(1000, 1000 + FAR_ASK_INTERVAL_MS - 1)).toBe(false);
    expect(farAskDue(1000, 1000 + FAR_ASK_INTERVAL_MS)).toBe(true);
  });

  it('grows a new person in rather than showing them whole, and eases a known one along', () => {
    const s = createFarPeopleState();
    applyFarList(s, [p('a', 100)], 0);
    expect(farPeopleToDraw(s, 0)[0].size).toBe(0);
    expect(farPeopleToDraw(s, FAR_BLEND_MS / 2)[0].size).toBeCloseTo(0.5);
    expect(farPeopleToDraw(s, FAR_BLEND_MS)[0].size).toBe(1);
    applyFarList(s, [p('a', 150)], 1000);
    expect(farPeopleToDraw(s, 1000)[0].x).toBe(100);
    expect(farPeopleToDraw(s, 1000 + FAR_ASK_INTERVAL_MS / 2)[0].x).toBe(125);
    expect(farPeopleToDraw(s, 1000 + FAR_ASK_INTERVAL_MS)[0].x).toBe(150);
  });

  it('shrinks someone who leaves the ring away, then forgets them, and takes them back if they return', () => {
    const s = createFarPeopleState();
    applyFarList(s, [p('a', 1)], 0);
    farPeopleToDraw(s, 2000);
    applyFarList(s, [], 2000);
    expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS / 2)[0].size).toBeCloseTo(0.5);
    applyFarList(s, [p('a', 1)], 2000 + FAR_BLEND_MS / 2);
    expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS / 2)[0].size).toBeCloseTo(0.5);
    applyFarList(s, [], 4000);
    expect(farPeopleToDraw(s, 4000 + FAR_BLEND_MS)).toEqual([]);
    expect(s.people.size).toBe(0);
  });

  it('never draws more than the cap and skips anything malformed', () => {
    const s = createFarPeopleState();
    applyFarList(s, [...Array.from({ length: 60 }, (_, i) => p(`u${i}`, i)), { id: 5 }, null], 0);
    expect(s.people.size).toBe(FAR_PEOPLE_CAP);
  });

  it('carries how each person is drawn, follows a change of it, and knows only the looks it can draw (#5782)', () => {
    const s = createFarPeopleState();
    applyFarList(s, [{ ...p('a', 1), look: 'assistant' }, { ...p('b', 2), look: 'own' }, p('c', 3), { ...p('d', 4), look: 'anything else' }], 0);
    expect(farPeopleToDraw(s, 0).map((person) => person.look)).toEqual(['assistant', 'own', null, null]);
    applyFarList(s, [{ ...p('a', 1) }, { ...p('b', 2), look: 'own' }, { ...p('c', 3), look: 'own' }, p('d', 4)], 1000);
    expect(farPeopleToDraw(s, 1000).map((person) => person.look)).toEqual([null, 'own', 'own', null]);
  });

  describe('the handover into reach: the near ring now draws them', () => {
    it('walks the far figure to where the avatar stands while it shrinks away, and forgets it', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      farPeopleToDraw(s, 5000);
      expect(handFarPersonOver(s, 'a', { x: 108, y: 6, z: 0 }, 5000)).toBe(true);
      const half = farPeopleToDraw(s, 5000 + FAR_BLEND_MS / 2)[0];
      expect([half.x, half.y]).toEqual([104, 3]);
      expect(half.size).toBeCloseTo(0.5);
      expect(farPeopleToDraw(s, 5000 + FAR_BLEND_MS)).toEqual([]);
      expect(s.people.size).toBe(0);
    });

    it('shrinks a figure that stands a long way from the avatar where it is, and does not send it across', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      expect(handFarPersonOver(s, 'a', { x: 100 + FAR_HANDOVER_WALK_M + 1, y: 0, z: 0 }, 5000)).toBe(true);
      const half = farPeopleToDraw(s, 5000 + FAR_BLEND_MS / 2)[0];
      expect([half.x, half.y]).toEqual([100, 0]);
      expect(half.size).toBeCloseTo(0.5);
    });

    it('does nothing for someone not drawn from far off, or already leaving', () => {
      const s = createFarPeopleState();
      expect(handFarPersonOver(s, 'nobody', { x: 1, y: 1, z: 0 }, 0)).toBe(false);
      applyFarList(s, [p('a', 100)], 0);
      applyFarList(s, [], 1000);
      expect(handFarPersonOver(s, 'a', { x: 500, y: 500, z: 0 }, 1100)).toBe(false);
      expect(farPeopleToDraw(s, 1100)[0].x).toBe(100); // it shrinks away where it stood
    });

    it('a far list that still names someone the near ring draws does not draw them again', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100), p('b', 200)], 0, new Set(['a']));
      expect(farPeopleToDraw(s, 0).map((person) => person.id)).toEqual(['b']);
      // And one already drawn starts to leave when the near ring has them.
      applyFarList(s, [p('a', 100), p('b', 200)], 1000);
      applyFarList(s, [p('a', 100), p('b', 200)], 6000, new Set(['b']));
      expect(farPeopleToDraw(s, 6000 + FAR_BLEND_MS).map((person) => person.id)).toEqual(['a']);
    });
  });

  describe('the handover out of reach: someone walked out of the near ring', () => {
    const walker = { id: 'a', x: 30, y: 40, z: 0.1, heading: 2, look: 'own' };

    it('grows a far figure in where they were last seen, wearing what they wore', () => {
      const s = createFarPeopleState();
      expect(seedFarPerson(s, walker, 1000)).toBe(true);
      expect(farPeopleToDraw(s, 1000)[0]).toMatchObject({ id: 'a', x: 30, y: 40, z: 0.1, heading: 2, look: 'own', size: 0 });
      expect(farPeopleToDraw(s, 1000 + FAR_BLEND_MS)[0].size).toBe(1);
    });

    it('keeps it while the far lists have not caught up, then lets the lists decide', () => {
      const s = createFarPeopleState();
      seedFarPerson(s, walker, 1000);
      applyFarList(s, [], 3000); // a list cut from a snapshot that still has them in reach
      applyFarList(s, [], 8000);
      expect(farPeopleToDraw(s, 9000)[0].size).toBe(1);
      // The server names them: they are eased on from where the page stood them, and from now on a list without them ends it.
      applyFarList(s, [{ id: 'a', x: 60, y: 40, z: 0, heading: 2, look: 'own' }], 10000);
      expect(farPeopleToDraw(s, 10000 + FAR_ASK_INTERVAL_MS / 2)[0].x).toBe(45);
      applyFarList(s, [], 15000);
      expect(farPeopleToDraw(s, 15000 + FAR_BLEND_MS)).toEqual([]);
    });

    it('lets go of someone the server never names (they signed out at the edge) once the hold has passed', () => {
      const s = createFarPeopleState();
      seedFarPerson(s, walker, 1000);
      applyFarList(s, [], 1000 + FAR_SEED_HOLD_MS - 1);
      expect(farPeopleToDraw(s, 1000 + FAR_SEED_HOLD_MS - 1)[0].size).toBe(1);
      applyFarList(s, [], 1000 + FAR_SEED_HOLD_MS + 1);
      expect(farPeopleToDraw(s, 1000 + FAR_SEED_HOLD_MS + 1 + FAR_BLEND_MS)).toEqual([]);
    });

    it('is not held against the near ring: someone who comes straight back is handed over at once', () => {
      const s = createFarPeopleState();
      seedFarPerson(s, walker, 1000);
      farPeopleToDraw(s, 2000);
      expect(handFarPersonOver(s, 'a', { x: 30, y: 40, z: 0 }, 2000)).toBe(true);
      expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS)).toEqual([]);
      // And a list that arrives while the near ring has them leaves them out, held or not.
      seedFarPerson(s, walker, 3000);
      applyFarList(s, [], 3500, new Set(['a']));
      expect(farPeopleToDraw(s, 3500 + FAR_BLEND_MS)).toEqual([]);
    });

    it('leaves alone someone already drawn from far off, grows back one still shrinking, and respects the cap', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      expect(seedFarPerson(s, walker, 1000)).toBe(false);
      expect(farPeopleToDraw(s, 1000)[0].x).toBe(100);
      handFarPersonOver(s, 'a', { x: 100, y: 0, z: 0 }, 2000);
      expect(seedFarPerson(s, walker, 2000 + FAR_BLEND_MS / 2)).toBe(true); // out again before the figure had gone
      expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS / 2)[0].size).toBeCloseTo(0.5);
      const full = createFarPeopleState();
      applyFarList(full, Array.from({ length: FAR_PEOPLE_CAP }, (_, i) => p(`u${i}`, i)), 0);
      expect(seedFarPerson(full, walker, 0)).toBe(false);
      expect(seedFarPerson(full, { id: 'x' }, 0)).toBe(false);
    });
  });
});
