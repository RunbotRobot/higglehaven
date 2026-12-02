// #4983 (slice 1): the Terms and Privacy pages. The text is a legal document and is the owner's to approve, so the pages are served
// only to a signed-in admin until LEGAL_PAGES_PUBLIC is 'true' (the owner's own yes, never a session's; "Switching on ... is the
// owner's tap"). Everyone else gets the same plain 404 any unknown path gets, so nothing hints the draft exists.
import { json, HttpError } from './http.js';
import { requireAdmin } from './auth.js';

export function legalPagesPublic(env) {
  return env?.LEGAL_PAGES_PUBLIC === 'true';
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
  return env.ASSETS.fetch(request);
}
