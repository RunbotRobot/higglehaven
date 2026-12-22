import { describe, expect, it } from 'vitest';
import { normalizeUsername, usernameSkeleton, isReservedSkeleton, USERNAME_CHARACTER_MESSAGE, USERNAME_SPACES_MESSAGE, USERNAME_ALNUM_MESSAGE } from './username-rules.js';

const refused = (value) => { try { normalizeUsername(value); return null; } catch (e) { return e.message; } };

describe('normalizeUsername', () => {
  it('trims and collapses runs of spaces to one', () => {
    expect(normalizeUsername('  Ada   Builder ', { allowSpaces: true })).toBe('Ada Builder');
  });
  it('turns odd spaces into a plain one', () => {
    expect(normalizeUsername('Ada Builder', { allowSpaces: true })).toBe('Ada Builder');
    expect(normalizeUsername('Ada　 Builder', { allowSpaces: true })).toBe('Ada Builder');
  });
  it('normalises to NFC', () => {
    expect(normalizeUsername('Jose\u0301', { allowSpaces: true })).toBe('Jos\u00e9'); // the loose form a local server accepts
  });
  it('refuses zero-width, direction-override and control characters, with the reason', () => {
    for (const bad of ['Ad​a', 'Ada‮X', 'Ad⁠a', 'Ada\u0000', 'Ada\nBuilder', 'Ada\tBuilder', 'A b', 'Ab']) {
      expect(refused(bad)).toBe(USERNAME_CHARACTER_MESSAGE);
    }
  });
  it('refuses a lone surrogate', () => {
    expect(refused('Ada\ud800')).toBe(USERNAME_CHARACTER_MESSAGE);
    expect(refused('\udc00Ada')).toBe(USERNAME_CHARACTER_MESSAGE);
  });
  it('allows an emoji (a surrogate pair)', () => {
    expect(normalizeUsername('Ada 🌿', { allowSpaces: true })).toBe('Ada 🌿');
  });
  it('requires a name and caps it at 40 characters, counting characters not code units', () => {
    expect(refused('   ')).toBe('Enter a name.');
    expect(refused(undefined)).toBe('Enter a name.');
    expect(normalizeUsername('a'.repeat(40))).toBe('a'.repeat(40));
    expect(refused('a'.repeat(41))).toBe('A name can be at most 40 characters.');
    expect(normalizeUsername('🌿'.repeat(40), { allowSpaces: true })).toBe('🌿'.repeat(40));
  });
});

describe('a username is letters and numbers only (#4407, #5501)', () => {
  it('refuses a space, however it was typed, and says what to do', () => {
    for (const bad of ['Ada Builder', '  Ada   Builder ', 'Ada Builder', 'Ada 🌿']) {
      expect(refused(bad), bad).toBe(USERNAME_ALNUM_MESSAGE);
    }
    expect(USERNAME_ALNUM_MESSAGE).toBe('Letters and numbers only: no spaces, dots, dashes or @. Try BenjaminChae.');
    expect(USERNAME_SPACES_MESSAGE).toBe(USERNAME_ALNUM_MESSAGE);
  });
  it('refuses an email address, and every dot, dash, underscore, @ and accented or other-script letter', () => {
    for (const bad of ['someone@example.com', 'Ada.B', 'ada-builder', 'Ada_Builder', 'José', '🌿Ada', 'Аda']) {
      expect(refused(bad), bad).toBe(USERNAME_ALNUM_MESSAGE);
    }
  });
  it('allows plain letters and digits', () => {
    for (const ok of ['AdaBuilder', 'ada', 'Ada123', '42']) expect(normalizeUsername(ok)).toBe(ok);
  });
  it('lets a server on this machine keep its looser labels', () => {
    expect(normalizeUsername('Ada Builder-2', { allowSpaces: true })).toBe('Ada Builder-2');
  });
});

describe('usernameSkeleton', () => {
  it('folds case, accents and spacing', () => {
    expect(usernameSkeleton('  José   Builder ')).toBe('jose builder');
  });
  it('maps Cyrillic and Greek look-alikes to Latin', () => {
    expect(usernameSkeleton('Junіper')).toBe('juniper');
    expect(usernameSkeleton('Hіgglehаven')).toBe('higgleh' + 'aven');
    expect(usernameSkeleton('Ρаul')).toBe('paul');
  });
  it('keeps names that really differ apart', () => {
    expect(usernameSkeleton('Ada')).not.toBe(usernameSkeleton('Adam'));
    expect(usernameSkeleton('Ada B')).not.toBe(usernameSkeleton('AdaB'));
  });
});

describe('isReservedSkeleton', () => {
  it('reserves the misleading names and every assistant, in folded form and ignoring spaces', () => {
    for (const name of ['Admin', 'ADMINISTRATOR', 'Support', 'Staff', 'Moderator', 'Higglehaven', 'Hig gle haven', 'Junіper', 'FIG']) {
      expect(isReservedSkeleton(usernameSkeleton(name))).toBe(true);
    }
  });
  it('does not reserve ordinary names or ones that merely contain one', () => {
    // #4383: 'higglehaven3' used to be here; a name that starts with higglehaven is now reserved (see
    // worker/username-rules.test.js), except on a local server.
    for (const name of ['Ada', 'Admiral', 'Figure', 'thehigglehaven3', 'Support Cat']) {
      expect(isReservedSkeleton(usernameSkeleton(name))).toBe(false);
    }
  });
});
