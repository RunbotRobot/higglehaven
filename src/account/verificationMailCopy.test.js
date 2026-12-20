import { describe, expect, it } from 'vitest';
import { verificationMailNotice } from './verificationMailCopy.js';

describe('verification mail notice (#5401)', () => {
  it('says nothing when the mail went', () => {
    expect(verificationMailNotice({ verificationEmailSent: true })).toBeNull();
  });
  it('says the day\'s allowance is used, and that waiting is fine, when the server held it back', () => {
    for (const context of ['signup', 'resend', 'email-change']) {
      const note = verificationMailNotice({ verificationEmailSent: false, verificationMailHeldBack: true }, context);
      expect(note.kind).toBe(context === 'resend' ? 'neutral' : 'success');
      expect(note.text).toMatch(/tomorrow/);
      expect(note.text).toMatch(/carry on/);
      expect(note.text).not.toMatch(/failed|moment/);
    }
  });
  it('keeps the failed-send wording for a real failure', () => {
    expect(verificationMailNotice({ verificationEmailSent: false }, 'signup').text).toMatch(/failed to send/);
    expect(verificationMailNotice({ verificationEmailSent: false }, 'resend').text).toMatch(/Try again in a moment/);
    expect(verificationMailNotice({ verificationEmailSent: false }, 'email-change').kind).toBe('error');
  });
});
