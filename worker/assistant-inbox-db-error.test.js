// #5238: a database error inside the assistant inbox answers 503 with a retry hint (never the generic 409 of a UNIQUE failure),
// and is logged with the route and the database's message; a refusal of the route's own (401 here) is left as it was.
import { describe, expect, it, vi } from 'vitest';
import { handleAssistantInbox } from './lib/assistant-chat.js';
import { HttpError } from './lib/http.js';
import { SESSION_COOKIE_NAME } from './lib/auth.js';

const failingDb = (message) => ({ prepare: () => { throw new Error(message); }, batch: async () => { throw new Error(message); } });
// a cookie, so the poll gets as far as the database (without one it is refused 401 before any statement runs)
const poll = () => new Request('https://example.test/api/assistant-inbox/next', { method: 'GET', headers: { Cookie: `${SESSION_COOKIE_NAME}=test-token` } });

describe('assistant inbox database errors (#5238)', () => {
  it('answers 503 with a retry hint for a UNIQUE constraint failure, and logs which route and why', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = await handleAssistantInbox(poll(), failingDb('D1_ERROR: UNIQUE constraint failed: assistant_shifts.id: SQLITE_CONSTRAINT'), ['assistant-inbox', 'next']).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(503);
    expect(error.extra.retryAfterSeconds).toBe(5);
    expect(log).toHaveBeenCalledWith('assistant inbox failed', 'next', expect.stringContaining('UNIQUE constraint failed'));
    log.mockRestore();
  });

  it('leaves the route\'s own refusal alone: no cookie at all is still a 401, not a 503', async () => {
    const error = await handleAssistantInbox(new Request('https://example.test/api/assistant-inbox/next'), failingDb('never reached'), ['assistant-inbox', 'next']).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(401);
  });
});
