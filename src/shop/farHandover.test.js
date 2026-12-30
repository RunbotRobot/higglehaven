import { describe, expect, it } from 'vitest';
import { walkedOutOfNearRing, farLookOfNearPerson, handoverArrivalLevels, handoverDepartureLevels, FAR_HANDOVER_EDGE_M } from './farHandover.js';
import { FAR_LOOKS } from './farPeopleLook.js';
import { presenceAreaId, presenceReadAreaIds, PRESENCE_CELL_M } from '../../shared/presence-area.js';

// A square lándlet of 40 m centred on the origin, as the viewer's near ring.
const onLandlet = (x, y) => Math.abs(x) <= 20 && Math.abs(y) <= 20;

describe('which way a person left the near ring (#5782)', () => {
  it('someone last seen at the edge walked out; someone last seen well inside went', () => {
    expect(walkedOutOfNearRing({ x: 19, y: 0 }, onLandlet)).toBe(true);
    expect(walkedOutOfNearRing({ x: 0, y: -15 }, onLandlet)).toBe(true);
    expect(walkedOutOfNearRing({ x: 15, y: 15 }, onLandlet)).toBe(true); // a corner, by the diagonal
    expect(walkedOutOfNearRing({ x: 0, y: 0 }, onLandlet)).toBe(false);
    expect(walkedOutOfNearRing({ x: 20 - FAR_HANDOVER_EDGE_M - 1, y: 0 }, onLandlet)).toBe(false);
  });

  it('everyone is handed over when the viewer has themselves moved to another area', () => {
    const elsewhere = (x) => x > 100;
    expect(walkedOutOfNearRing({ x: 0, y: 0 }, elsewhere)).toBe(true);
  });

  it('on open ground the ring is the viewer\'s square of ground and the eight around it', () => {
    const areas = new Set(presenceReadAreaIds(presenceAreaId(null, 10, 10)));
    const inRing = (x, y) => areas.has(presenceAreaId(null, x, y));
    expect(walkedOutOfNearRing({ x: 10, y: 10 }, inRing)).toBe(false);
    expect(walkedOutOfNearRing({ x: 2 * PRESENCE_CELL_M - 3, y: 10 }, inRing)).toBe(true); // the far edge of the next square
    expect(walkedOutOfNearRing({ x: PRESENCE_CELL_M + 5, y: 10 }, inRing)).toBe(false); // across an inner edge: still in reach
  });

  it('a person standing on a lándlet inside those squares is not in the ring of someone on open ground', () => {
    const areas = new Set(presenceReadAreaIds(presenceAreaId(null, 10, 10)));
    const lot = { landletId: 'a-landlet' };
    const inRing = (x, y) => areas.has(presenceAreaId(x >= 30 && x <= 50 ? lot : null, x, y));
    expect(walkedOutOfNearRing({ x: 26, y: 10 }, inRing)).toBe(true); // about to step onto it
  });

  it('answers false for a place it cannot read', () => {
    expect(walkedOutOfNearRing(null, onLandlet)).toBe(false);
    expect(walkedOutOfNearRing({ x: NaN, y: 0 }, onLandlet)).toBe(false);
  });
});

describe('what a person handed to the far ring wears', () => {
  it('is the far ring\'s own word for them', () => {
    expect(farLookOfNearPerson({ assistant: true, ownAvatar: true })).toBe('assistant');
    expect(farLookOfNearPerson({ ownAvatar: true })).toBe('own');
    expect(farLookOfNearPerson({})).toBeNull();
    expect(FAR_LOOKS).toEqual(expect.arrayContaining(['assistant', 'own']));
  });
});

describe('an avatar trading places with its far figure (#6024)', () => {
  it('resolves in over the blend with no fog, and away the same way', () => {
    expect(handoverArrivalLevels(0, 0.7)).toEqual({ fog: 0, item: 0, done: false });
    expect(handoverArrivalLevels(0.35, 0.7)).toEqual({ fog: 0, item: 0.5, done: false });
    expect(handoverArrivalLevels(0.7, 0.7)).toEqual({ fog: 0, item: 1, done: true });
    expect(handoverDepartureLevels(0, 0.7)).toEqual({ fog: 0, item: 1, done: false });
    expect(handoverDepartureLevels(0.35, 0.7)).toEqual({ fog: 0, item: 0.5, done: false });
    expect(handoverDepartureLevels(5, 0.7)).toEqual({ fog: 0, item: 0, done: true });
    expect(handoverArrivalLevels(NaN, 0.7).item).toBe(0);
  });
});
