// #5401: what a person reads when the verification email was not sent. Two different causes, said differently: the day's allowance of
// verification mail is used up (the server says so with verificationMailHeldBack; it lifts about a day after the oldest of those sends, so
// trying again now will not help), or the send itself failed (trying again in a moment may). Nothing in higglehaven waits on a verified
// email, so the held-back sentence says they can carry on.
export function verificationMailNotice(result, context = 'signup') {
  if (result?.verificationEmailSent) return null;
  if (result?.verificationMailHeldBack) {
    const lead = context === 'email-change' ? 'Email changed.' : context === 'resend' ? 'The verification email could not be sent today.' : 'Account created.';
    const body = context === 'resend'
      ? ' Today\'s verification emails have all been sent. Try again tomorrow; you can carry on using higglehaven meanwhile.'
      : ' Today\'s verification emails have all been sent, so yours has not gone out: use "Resend verification email" in Settings tomorrow. You can carry on using higglehaven meanwhile.';
    // Neutral for a refusal on resend (nothing was sent, nothing is wrong); the account was made on sign-up and the email changed on a change.
    return { text: lead + body, kind: context === 'resend' ? 'neutral' : 'success' };
  }
  if (context === 'resend') return { text: 'Couldn\'t send the verification email. Try again in a moment.', kind: 'error' };
  if (context === 'email-change') return { text: 'Email changed, but the verification email failed to send — use "Resend verification email" from Settings.', kind: 'error' };
  return { text: 'Account created, but the verification email failed to send — use "Resend verification email" from Settings.', kind: 'error' };
}
