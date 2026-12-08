// #5150 leaf 3: the card-or-ID step had no place to be done from: it opened only when Build, Sell or Buy was tapped, so a new account that
// walked the world first could not find it. The Account window now carries "Verify with a credit card" for an account that has done
// neither step, wired to the same step the actions open.
import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import authSource from '../src/account/auth.js?raw';

describe('the account window offers the card step (#5150)', () => {
  it('has the button, hidden until the script decides', () => {
    expect(indexHtml).toMatch(/<button id="auth-verify-card-btn" type="button" hidden>Verify with a credit card<\/button>/);
  });
  it('shows it only for an account with no verification, and says "Not verified yet" there', () => {
    expect(authSource).toContain("authVerifyCardBtn.hidden = currentAuthUser.trustTier !== 'none'");
    expect(authSource).toContain("none: 'Not verified yet'");
  });
  it('opens the same step the actions open, with the account window out of its way', () => {
    const handler = authSource.slice(authSource.indexOf('authVerifyCardBtn.addEventListener'));
    expect(handler.slice(0, 700)).toMatch(/closeAuthModal\(\)[\s\S]*requireVerification\(currentAuthUser\)/);
  });
});
