import { describe, expect, it } from 'vitest';
import { describeAvatarClips, describeNoAnimationsForAvatar, matchAvatarClips, pickAvatarClips, normalizeClipRoles, AVATAR_CLIP_NAMES, defaultClipPicks, pickClipRole, clipRolesFromPicks } from './avatarClipNames.js';

describe('describeAvatarClips (#2744)', () => {
  it('says nothing for a model with no clips (an ordinary product)', () => {
    expect(describeAvatarClips([])).toBeNull();
    expect(describeAvatarClips(undefined)).toBeNull();
  });

  it('confirms the clips that matched, in the convention\'s own order', () => {
    expect(describeAvatarClips(['walk', 'idle', 'dance'])).toBe(
      'Avatar animations detected: idle, walk — these play automatically if this is equipped as an avatar.',
    );
    expect(AVATAR_CLIP_NAMES).toEqual(['idle', 'walk', 'fly', 'engaged']);
  });

  it('names the clips it found when none match, so the seller can see why', () => {
    const text = describeAvatarClips(['Dance', 'Armature|Wave']);
    expect(text).toContain('2 animation clips (Dance, Armature|Wave)');
    expect(text).toContain('none that look like idle, walk or fly');
    expect(text).toContain('Rename them in your 3D tool');
  });

  it('recognises the usual download-site names and says which clip each role came from (#3287)', () => {
    expect(describeAvatarClips(['Walk', 'IDLE'])).toBe(
      'Avatar animations detected: idle (from IDLE), walk (from Walk) — these play automatically if this is equipped as an avatar.',
    );
    expect(describeAvatarClips(['Armature|Walking'])).toContain('walk (from Armature|Walking)');
  });

  it('uses the singular for one clip', () => {
    expect(describeAvatarClips(['Dance'])).toContain('1 animation clip (Dance)');
  });

  it('caps how many names it lists and how long each is', () => {
    const names = Array.from({ length: 9 }, (_, i) => `clip${i}`);
    const text = describeAvatarClips(names);
    expect(text).toContain('9 animation clips (clip0, clip1, clip2, clip3, clip4 and 4 more)');
    expect(describeAvatarClips(['x'.repeat(80)])).toContain(`${'x'.repeat(31)}…`);
  });

  it('labels an unnamed clip rather than printing a blank', () => {
    expect(describeAvatarClips([''])).toContain('(unnamed)');
  });

  it('never leaks internals into the user-facing text', () => {
    const text = describeAvatarClips(['a']);
    expect(text).not.toMatch(/#\d|SPEC|API\.md|findByName/);
  });
});

describe('matchAvatarClips (#3287)', () => {
  it('matches the plain role names, case-insensitively', () => {
    expect(matchAvatarClips(['idle', 'walk', 'fly'])).toEqual({ idle: 0, walk: 1, fly: 2, engaged: null });
    expect(matchAvatarClips(['IDLE', 'Walk', 'FLY'])).toEqual({ idle: 0, walk: 1, fly: 2, engaged: null });
  });

  it('accepts the listed aliases', () => {
    expect(matchAvatarClips(['Standing', 'Walking', 'Flying'])).toEqual({ idle: 0, walk: 1, fly: 2, engaged: null });
    expect(matchAvatarClips(['Breathing Idle', 'Walk Cycle'])).toEqual({ idle: 0, walk: 1, fly: null, engaged: null });
  });

  it('falls back to any name containing the role word', () => {
    expect(matchAvatarClips(['Rig_Idle_Loop', 'Fast Walk 02', 'HoverFly'])).toEqual({ idle: 0, walk: 1, fly: 2, engaged: null });
  });

  it('prefers an exact name over an alias over a substring, wherever they sit in the file', () => {
    expect(matchAvatarClips(['Idle_Long', 'Standing', 'Idle'])).toEqual({ idle: 2, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['Idle_Long', 'Standing'])).toEqual({ idle: 1, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['Walk_Fast', 'Walk_Slow'])).toEqual({ idle: null, walk: 0, fly: null, engaged: null });
  });

  it('matches an armature-prefixed name on the part after the last bar', () => {
    expect(matchAvatarClips(['Armature|Walk', 'Rig|Armature|Idle'])).toEqual({ idle: 1, walk: 0, fly: null, engaged: null });
    // The prefix itself never counts: an armature called "Idle_Rig" is not an idle clip.
    expect(matchAvatarClips(['Idle_Rig|Dance'])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
  });

  it('treats a lone mixamo.com clip as idle, but only when it is the only clip', () => {
    expect(matchAvatarClips(['mixamo.com'])).toEqual({ idle: 0, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['Armature|mixamo.com'])).toEqual({ idle: 0, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['mixamo.com', 'mixamo.com'])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['mixamo.com', 'Walk'])).toEqual({ idle: null, walk: 1, fly: null, engaged: null });
  });

  it('gives a clip matching two roles to only one of them', () => {
    const only = matchAvatarClips(['walk_idle']);
    expect(Object.values(only).filter((i) => i !== null)).toEqual([0]);
    // With a better home for each role, neither steals the other's clip.
    expect(matchAvatarClips(['walk_idle', 'Walk', 'Idle'])).toEqual({ idle: 2, walk: 1, fly: null, engaged: null });
  });

  it('only fills the roles the caller can use', () => {
    expect(matchAvatarClips(['Idle', 'Walk', 'Fly'], ['idle', 'walk'])).toEqual({ idle: 0, walk: 1, fly: null, engaged: null });
    expect(matchAvatarClips(['mixamo.com'], ['walk'])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
  });

  it('copes with nothing to match', () => {
    expect(matchAvatarClips([])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(undefined)).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips([undefined, null, ''])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
  });
});

describe('pickAvatarClips (#3287)', () => {
  it('returns the clip objects themselves, null for a role with none', () => {
    const idle = { name: 'Standing' };
    const walk = { name: 'Armature|Walking' };
    const picked = pickAvatarClips([walk, idle]);
    expect(picked.idle).toBe(idle);
    expect(picked.walk).toBe(walk);
    expect(picked.fly).toBeNull();
  });

  it('copes with no clips', () => {
    expect(pickAvatarClips([])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(pickAvatarClips(undefined)).toEqual({ idle: null, walk: null, fly: null, engaged: null });
  });
});

describe('describeNoAnimationsForAvatar (#2744)', () => {
  it('says so plainly when a clip-less model is listed as an avatar', () => {
    const text = describeNoAnimationsForAvatar(0, true);
    expect(text).toContain('no animations');
    expect(text).toContain('small built-in bob and lean');
    expect(text).not.toContain('slide');
    expect(text).toContain('apply an animation');
  });

  it('stays quiet for an ordinary product that is not listed as an avatar', () => {
    expect(describeNoAnimationsForAvatar(0, false)).toBeNull();
  });

  it('stays quiet while the file\'s clips are not known yet', () => {
    expect(describeNoAnimationsForAvatar(null, true)).toBeNull();
    expect(describeNoAnimationsForAvatar(undefined, true)).toBeNull();
  });

  it('stays quiet when the model has clips (describeAvatarClips speaks for those)', () => {
    expect(describeNoAnimationsForAvatar(1, true)).toBeNull();
    expect(describeNoAnimationsForAvatar(5, true)).toBeNull();
  });

  it('never leaks internals into the text', () => {
    expect(describeNoAnimationsForAvatar(0, true)).not.toMatch(/#\d|SPEC|API\.md|findByName/);
  });
});

describe('a seller\'s stored clip roles (#3314)', () => {
  it('normalizes what the server sends, reading anything malformed as nobody having chosen', () => {
    expect(normalizeClipRoles({ idle: 'Stand', walk: '', fly: 3, extra: 'x' })).toEqual({ idle: 'Stand', walk: null, fly: null, engaged: null });
    for (const bad of [undefined, null, 'walk', 7, ['walk']]) expect(normalizeClipRoles(bad)).toBeNull();
  });

  it('plays exactly the stored clips, whatever the names say', () => {
    // The names would match idle/walk the other way round; the seller said otherwise.
    expect(matchAvatarClips(['Idle', 'Walk'], AVATAR_CLIP_NAMES, { idle: 'Walk', walk: 'Idle', fly: null, engaged: null }))
      .toEqual({ idle: 1, walk: 0, fly: null, engaged: null });
  });

  it('is authoritative: a role stored as null plays nothing even when a clip is named for it', () => {
    expect(matchAvatarClips(['Idle', 'Walk'], AVATAR_CLIP_NAMES, { idle: null, walk: 'Walk', fly: null, engaged: null }))
      .toEqual({ idle: null, walk: 1, fly: null, engaged: null });
    expect(matchAvatarClips(['Idle', 'Walk'], AVATAR_CLIP_NAMES, { idle: null, walk: null, fly: null, engaged: null }))
      .toEqual({ idle: null, walk: null, fly: null, engaged: null });
  });

  it('does not apply the lone mixamo.com rule once the seller has chosen', () => {
    expect(matchAvatarClips(['mixamo.com'], AVATAR_CLIP_NAMES, { idle: null, walk: 'mixamo.com', fly: null, engaged: null }))
      .toEqual({ idle: null, walk: 0, fly: null, engaged: null });
  });

  it('plays nothing for a role naming a clip the file does not have, and takes the first of a repeated name', () => {
    expect(matchAvatarClips(['Walk'], AVATAR_CLIP_NAMES, { idle: 'Gone', walk: null, fly: null, engaged: null }))
      .toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(matchAvatarClips(['mixamo.com', 'mixamo.com'], AVATAR_CLIP_NAMES, { idle: null, walk: 'mixamo.com', fly: null, engaged: null }))
      .toEqual({ idle: null, walk: 0, fly: null, engaged: null });
  });

  it('only fills the roles the caller can use', () => {
    expect(matchAvatarClips(['A', 'B', 'C'], ['idle', 'walk'], { idle: 'A', walk: 'B', fly: 'C' }))
      .toEqual({ idle: 0, walk: 1, fly: null, engaged: null });
  });

  it('behaves exactly as before when nobody chose', () => {
    expect(matchAvatarClips(['Idle', 'Walk'], AVATAR_CLIP_NAMES, null)).toEqual(matchAvatarClips(['Idle', 'Walk']));
    expect(matchAvatarClips(['Idle', 'Walk'], AVATAR_CLIP_NAMES, 'junk')).toEqual({ idle: 0, walk: 1, fly: null, engaged: null });
  });

  it('pickAvatarClips returns the chosen clip objects', () => {
    const a = { name: 'mixamo.com' };
    const picked = pickAvatarClips([a], ['idle', 'walk'], { idle: null, walk: 'mixamo.com', fly: null, engaged: null });
    expect(picked.walk).toBe(a);
    expect(picked.idle).toBeNull();
  });
});

describe('clip role picks (#3315)', () => {
  it('start as the name matcher decided, one pick per clip', () => {
    expect(defaultClipPicks(['Idle', 'Walking', 'Dance'])).toEqual(['idle', 'walk', 'none']);
    expect(defaultClipPicks(['mixamo.com'])).toEqual(['idle']);
    expect(defaultClipPicks([])).toEqual([]);
  });

  it('picking a role another clip holds moves it', () => {
    const picks = defaultClipPicks(['Idle', 'Walking', 'Dance']);
    expect(pickClipRole(picks, 2, 'walk')).toEqual(['idle', 'none', 'walk']);
    expect(pickClipRole(picks, 1, 'none')).toEqual(['idle', 'none', 'none']);
    expect(picks).toEqual(['idle', 'walk', 'none']); // the input is not changed
  });

  it('send nothing while the picks are still the matcher\'s own', () => {
    const names = ['Idle', 'Walking', 'Dance'];
    expect(clipRolesFromPicks(names, defaultClipPicks(names))).toBeNull();
    expect(clipRolesFromPicks(['mixamo.com'], ['idle'])).toBeNull();
  });

  it('send the chosen clip names once a pick changes, with Not used as null', () => {
    expect(clipRolesFromPicks(['mixamo.com'], ['walk'])).toEqual({ idle: null, walk: 'mixamo.com', fly: null, engaged: null });
    expect(clipRolesFromPicks(['mixamo.com'], ['none'])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(clipRolesFromPicks(['Idle', 'Walking', 'Dance'], ['idle', 'none', 'walk']))
      .toEqual({ idle: 'Idle', walk: 'Dance', fly: null, engaged: null });
  });

  it('leave out a name the server would refuse or that two roles would share', () => {
    expect(clipRolesFromPicks(['x'.repeat(201)], ['walk'])).toEqual({ idle: null, walk: null, fly: null, engaged: null });
    expect(clipRolesFromPicks(['a', 'a'], ['walk', 'fly'])).toEqual({ idle: null, walk: 'a', fly: null, engaged: null });
  });
});
