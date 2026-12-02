import { describe, expect, it } from 'vitest';
import { signNoteAuthorText } from './signNoteAuthor.js';

describe('signNoteAuthorText', () => {
  it('shows the name of a note with an account behind it', () => {
    expect(signNoteAuthorText({ authorLabel: 'walker', userId: 'u1' })).toBe('walker');
  });
  it('says when no account is on record', () => {
    expect(signNoteAuthorText({ authorLabel: 'walker', userId: null })).toBe('walker (no account on record)');
    expect(signNoteAuthorText({ authorLabel: 'walker' })).toBe('walker (no account on record)');
  });
});
