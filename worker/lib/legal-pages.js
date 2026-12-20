// #4983 (slice 1): the Terms and Privacy pages. The text is a legal document and is the owner's to approve, so the pages are served
// only to a signed-in admin until LEGAL_PAGES_PUBLIC is 'true' (the owner's own yes, never a session's; "Switching on ... is the
// owner's tap"). Everyone else gets the same plain 404 any unknown path gets, so nothing hints the draft exists.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';
import { followsPaymentChoice, pageForPaymentChoice } from './payment-choice-pages.js';

export function legalPagesPublic(env) {
  return env?.LEGAL_PAGES_PUBLIC === 'true';
}

// #4983: a one-line Terms and Privacy footer for every email we send, added only while the pages are public (the owner's switch), so
// an email never links to a page that answers 404. `base` is the app's own origin, never user text. Plain strings in, plain strings out.
export function withLegalFooter(env, base, { html, text }) {
  if (!legalPagesPublic(env)) return { html, text };
  const terms = `${base}/terms`;
  const privacy = `${base}/privacy`;
  const footerHtml = `<p style="font-size:12px;color:#6b6b6b;margin:16px 0 0"><a href="${terms}">Terms</a> · <a href="${privacy}">Privacy</a></p>`;
  const footerText = `\n\nTerms: ${terms}\nPrivacy: ${privacy}`;
  return {
    html: typeof html === 'string' ? html + footerHtml : html,
    text: typeof text === 'string' ? text + footerText : text,
  };
}

// GET /api/legal-config: public, no session. Whether the pages may be linked to (sign-up, Settings, Help draw their links only when yes).
export function handleLegalConfig(env) {
  return json({ public: legalPagesPublic(env) });
}

// The pages, with and without their file extension (the assets binding redirects one to the other).
const LEGAL_PAGE = /^\/(terms|privacy)(?:\.html)?$/;

// Returns null for any other path, the static file's response when the person may read the page, or the plain 404.
export async function handleLegalPage(request, env, url) {
  const match = LEGAL_PAGE.exec(url.pathname);
  if (!match) return null;
  if (!legalPagesPublic(env)) {
    try {
      await requireAdmin(request, env.DB);
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error(error);
        return json({ error: 'Internal server error' }, 500);
      }
      return json({ error: 'Not found' }, 404);
    }
  }
  // #5143: the Terms say what a refund returns, which changes with the payment switch; the Privacy page says nothing that does.
  return followsPaymentChoice(url.pathname) ? pageForPaymentChoice(request, env) : env.ASSETS.fetch(request);
}
