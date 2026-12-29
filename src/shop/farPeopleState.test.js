import { describe, expect, it } from 'vitest';
import { createFarPeopleState, applyFarList, farPeopleToDraw, farAskDue, FAR_BLEND_MS, FAR_ASK_INTERVAL_MS, FAR_PEOPLE_CAP } from './farPeopleState.js';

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
});
