import { describe, expect, it } from 'vitest';
import { createFarPeopleState, applyFarList, farPeopleToDraw, farAskDue, handFarPersonOver, seedFarPerson, FAR_HANDOVER_WALK_M, FAR_BLEND_MS, FAR_DROP_HOLD_MS, FAR_ASK_INTERVAL_MS, FAR_PEOPLE_CAP, FAR_SEED_HOLD_MS } from './farPeopleState.js';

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

  it('keeps someone the list stops naming whole for a while, then shrinks them away and forgets them, and takes them back if they return', () => {
    const s = createFarPeopleState();
    applyFarList(s, [p('a', 1)], 0);
    farPeopleToDraw(s, 2000);
    applyFarList(s, [], 2000);
    expect(farPeopleToDraw(s, 2000 + FAR_DROP_HOLD_MS)[0].size).toBe(1); // whole for the near ring to take over from (#6024)
    const going = 2000 + FAR_DROP_HOLD_MS + FAR_BLEND_MS / 2;
    expect(farPeopleToDraw(s, going)[0].size).toBeCloseTo(0.5);
    applyFarList(s, [p('a', 1)], going);
    expect(farPeopleToDraw(s, going)[0].size).toBeCloseTo(0.5);
    expect(farPeopleToDraw(s, going + FAR_BLEND_MS)[0].size).toBe(1);
    applyFarList(s, [], 20000);
    applyFarList(s, [], 22000); // a second list without them does not start the wait again
    expect(farPeopleToDraw(s, 20000 + FAR_DROP_HOLD_MS + FAR_BLEND_MS)).toEqual([]);
    expect(s.people.size).toBe(0);
  });

  describe('someone the far list drops because they came into reach (#6024)', () => {
    it('is still there, whole, for the near ring to trade places with, whichever answer comes first', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      farPeopleToDraw(s, 6000);
      applyFarList(s, [], 6000); // the far list leaves them out before the near ring has named them
      expect(farPeopleToDraw(s, 9000)[0]).toMatchObject({ x: 100, size: 1 });
      expect(handFarPersonOver(s, 'a', { x: 104, y: 0, z: 0 }, 9000)).toMatchObject({ x: 100, together: true });
      expect(farPeopleToDraw(s, 9000 + FAR_BLEND_MS / 2)[0]).toMatchObject({ x: 102, size: 1 });
      expect(farPeopleToDraw(s, 9000 + FAR_BLEND_MS)).toEqual([]);
    });

    it('goes at once when a list finds the near ring already drawing them, and is not handed over once it is going', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      applyFarList(s, [], 6000);
      applyFarList(s, [], 7000, new Set(['a']));
      expect(farPeopleToDraw(s, 7000 + FAR_BLEND_MS / 2)[0].size).toBeCloseTo(0.5);
      expect(handFarPersonOver(s, 'a', { x: 100, y: 0, z: 0 }, 7000 + FAR_BLEND_MS / 2)).toBe(null);
      expect(farPeopleToDraw(s, 7000 + FAR_BLEND_MS)).toEqual([]);
    });

    it('stays, and is kept on, when the near ring hands the same person back while it waits', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      applyFarList(s, [], 6000);
      expect(seedFarPerson(s, { id: 'a', x: 30, y: 40, z: 0, heading: 0 }, 8000)).toBe(false);
      expect(farPeopleToDraw(s, 6000 + FAR_DROP_HOLD_MS + FAR_BLEND_MS)[0]).toMatchObject({ x: 100, size: 1 });
    });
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
    it('a figure close to the avatar trades places with it: it stays whole, walks to where the avatar stands, and is gone when it gets there', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      farPeopleToDraw(s, 5000);
      // Where the figure stands is answered, so the avatar can start there.
      expect(handFarPersonOver(s, 'a', { x: 108, y: 6, z: 0 }, 5000)).toEqual({ x: 100, y: 0, z: 0, together: true });
      const half = farPeopleToDraw(s, 5000 + FAR_BLEND_MS / 2)[0];
      expect([half.x, half.y]).toEqual([104, 3]);
      expect(half.size).toBe(1); // never a moment with less than a whole figure there (#6024)
      expect(farPeopleToDraw(s, 5000 + FAR_BLEND_MS - 1)[0].size).toBe(1);
      expect(farPeopleToDraw(s, 5000 + FAR_BLEND_MS)).toEqual([]);
      expect(s.people.size).toBe(0);
    });

    it('a list that still names them, or a second asking, changes nothing while they trade places', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      handFarPersonOver(s, 'a', { x: 104, y: 0, z: 0 }, 5000);
      applyFarList(s, [p('a', 300)], 5100);
      applyFarList(s, [], 5200);
      expect(handFarPersonOver(s, 'a', { x: 104, y: 0, z: 0 }, 5300)).toBeNull();
      const during = farPeopleToDraw(s, 5000 + FAR_BLEND_MS / 2)[0];
      expect([during.x, during.size]).toEqual([102, 1]);
      expect(farPeopleToDraw(s, 5000 + FAR_BLEND_MS)).toEqual([]);
    });

    it('a figure that stands a long way from the avatar shrinks away where it is, and is not sent across', () => {
      const s = createFarPeopleState();
      applyFarList(s, [p('a', 100)], 0);
      expect(handFarPersonOver(s, 'a', { x: 100 + FAR_HANDOVER_WALK_M + 1, y: 0, z: 0 }, 5000)).toEqual({ x: 100, y: 0, z: 0, together: false });
      const half = farPeopleToDraw(s, 5000 + FAR_BLEND_MS / 2)[0];
      expect([half.x, half.y]).toEqual([100, 0]);
      expect(half.size).toBeCloseTo(0.5);
      expect(farPeopleToDraw(s, 5000 + FAR_BLEND_MS)).toEqual([]);
    });

    it('asks nothing of someone not drawn from far off, or already leaving', () => {
      const s = createFarPeopleState();
      expect(handFarPersonOver(s, 'nobody', { x: 1, y: 1, z: 0 }, 0)).toBeNull();
      applyFarList(s, [p('a', 100)], 0);
      applyFarList(s, [], 1000);
      const going = 1000 + FAR_DROP_HOLD_MS + 100; // past the wait: the figure is shrinking
      expect(handFarPersonOver(s, 'a', { x: 101, y: 0, z: 0 }, going)).toBeNull();
      expect(farPeopleToDraw(s, going)[0].x).toBe(100); // it shrinks away where it stood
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

    it('stands a far figure where they were last seen, whole from the first frame, wearing what they wore', () => {
      const s = createFarPeopleState();
      expect(seedFarPerson(s, walker, 1000)).toBe(true);
      // Whole at once (#6024): the avatar is still drawn there and resolves away around it, so at no moment is nobody there.
      expect(farPeopleToDraw(s, 1000)[0]).toMatchObject({ id: 'a', x: 30, y: 40, z: 0.1, heading: 2, look: 'own', size: 1 });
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
      expect(farPeopleToDraw(s, 15000 + FAR_DROP_HOLD_MS)[0].size).toBe(1); // as for anyone the list stops naming
      expect(farPeopleToDraw(s, 15000 + FAR_DROP_HOLD_MS + FAR_BLEND_MS)).toEqual([]);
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
      expect(handFarPersonOver(s, 'a', { x: 30, y: 40, z: 0 }, 2000)).toMatchObject({ together: true });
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
      expect(seedFarPerson(s, walker, 2000 + FAR_BLEND_MS / 2)).toBe(true); // out again while still trading places: the figure stands, and stays
      expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS / 2)[0]).toMatchObject({ x: 30, y: 40, size: 1 });
      expect(farPeopleToDraw(s, 2000 + FAR_BLEND_MS * 2)[0].size).toBe(1);
      const full = createFarPeopleState();
      applyFarList(full, Array.from({ length: FAR_PEOPLE_CAP }, (_, i) => p(`u${i}`, i)), 0);
      expect(seedFarPerson(full, walker, 0)).toBe(false);
      expect(seedFarPerson(full, { id: 'x' }, 0)).toBe(false);
    });
  });
});

describe('the far figure of a worn avatar (#5782, leaf d)', () => {
  const NOW = 1000;
  it('keeps the figure the server names, and takes a changed one', () => {
    const state = createFarPeopleState();
    applyFarList(state, [{ id: 'a', x: 1, y: 2, look: 'own', figure: { url: '/uploads/models/a.glb', orientation: { rotationX: 0, rotationY: 1, rotationZ: 0 } } }], NOW);
    expect(farPeopleToDraw(state, NOW)[0].figure).toEqual({ url: '/uploads/models/a.glb', orientation: { rotationX: 0, rotationY: 1, rotationZ: 0 } });
    applyFarList(state, [{ id: 'a', x: 1, y: 2, look: 'own', figure: { url: '/uploads/models/b.glb' } }], NOW + 5000);
    expect(farPeopleToDraw(state, NOW + 5000)[0].figure.url).toBe('/uploads/models/b.glb');
    applyFarList(state, [{ id: 'a', x: 1, y: 2, look: 'own' }], NOW + 10000);
    expect(farPeopleToDraw(state, NOW + 10000)[0].figure).toBeNull();
  });

  it('stands a figure where someone walked out of reach, with their avatar\'s figure', () => {
    const state = createFarPeopleState();
    expect(seedFarPerson(state, { id: 'n', x: 5, y: 6, look: 'own', figure: { url: '/uploads/models/n.glb', orientation: null } }, NOW)).toBe(true);
    expect(farPeopleToDraw(state, NOW)[0]).toMatchObject({ look: 'own', figure: { url: '/uploads/models/n.glb', orientation: null } });
  });
});
