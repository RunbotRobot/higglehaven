// #5290: the patterns and the one-line matcher behind scripts/scan-history-for-secrets.mjs, kept apart so a unit test can import them
// without the git and stream modules. scanLine names the patterns a line matches and each match's length; never the text matched.
export const PATTERNS = {
  stripe_live_secret: /\b[sr]k_live_[0-9A-Za-z]{16,}/,
  stripe_live_publishable: /\bpk_live_[0-9A-Za-z]{16,}/,
  stripe_test_secret: /\b[sr]k_test_[0-9A-Za-z]{20,}/,
  stripe_webhook_secret: /\bwhsec_[A-Za-z0-9]{24,}/,
  aws_access_key: /\bAKIA[0-9A-Z]{16}\b/,
  private_key_block: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  github_token: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/,
  slack_token: /\bxox[baprs]-[0-9A-Za-z-]{10,}/,
  google_api_key: /\bAIza[0-9A-Za-z_-]{35}\b/,
  jwt: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  sendgrid_key: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/,
  resend_key: /\bre_[A-Za-z0-9]{24,}\b/,
  tripo_key: /\btsk_[A-Za-z0-9]{20,}/,
  anthropic_key: /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  openai_like_key: /\bsk-[A-Za-z0-9]{40,}/,
  cloudflare_token_assignment: /(?:CLOUDFLARE_API_TOKEN|CF_API_TOKEN|CLOUDFLARE_ACCOUNT_API_TOKEN)\s*[=:]\s*['"]?[A-Za-z0-9_-]{30,}/i,
  named_secret_assignment: /(?:secret|passphrase|password|api[_-]?key|access[_-]?key|auth[_-]?token|bearer)[A-Za-z0-9_]*\s*[:=]\s*['"][^'"\s$`{}<>()]{20,}['"]/i,
  url_with_credentials: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]{2,}:[^/\s:@]{4,}@[^/\s]+/i,
  long_hex_assignment: /(?:key|secret|token|salt)[A-Za-z0-9_]*\s*[:=]\s*['"][0-9a-f]{40,}['"]/i,
};
// A cheap filter so most lines skip the full list.
const PRE = /(?:_live_|_test_|whsec_|AKIA|PRIVATE KEY|gh[pousr]_|github_pat_|xox[baprs]-|AIza|eyJ|SG\.|\bre_|tsk_|sk-|TOKEN|secret|passphrase|password|api[_-]?key|access[_-]?key|bearer|:\/\/|salt)/i;

// The names of the patterns a line matches, with each match's length; never the text matched.
export function scanLine(text) {
  if (text.length > 4000 || !PRE.test(text)) return [];
  const hits = [];
  for (const [name, pattern] of Object.entries(PATTERNS)) {
    const match = pattern.exec(text);
    if (!match) continue;
    // A value that is one bare ALL_CAPS word is the NAME of an environment variable (secret: 'STRIPE_WEBHOOK_SECRET'), not a secret.
    if (name === 'named_secret_assignment' && /['"][A-Z][A-Z0-9_]*['"]$/.test(match[0])) continue;
    hits.push({ name, length: match[0].length });
  }
  return hits;
}
