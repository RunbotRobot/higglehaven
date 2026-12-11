// #5238: a database error inside an assistant inbox route is a retryable 503, not the generic 409 of a UNIQUE failure, and
// the route's own refusals (HttpError) pass through untouched.
import { describe, expect, it, vi } from 'vitest';
import { handleAssistantInbox } from './lib/assistant-chat.js';
import { HttpError } from './lib/http.js';
import { SESSION_COOKIE_NAME } from './lib/auth.js';

const anonymous = new Request('https://higglehaven.test/api/assistant-inbox/next', { method: 'GET' });
// A cookie, so the route reaches the database.
const request = new Request('https://higglehaven.test/api/assistant-inbox/next', { method: 'GET', headers: { cookie: `${SESSION_COOKIE_NAME}=x` } });

describe('assistant inbox failures', () => {
  it('answers 503 with a retry hint when the database fails, and logs the error message only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = { prepare() { throw new Error('D1_ERROR: UNIQUE constraint failed: assistant_questions.shopper_user_id'); } };
    const response = await handleAssistantInbox(request, db, ['assistant-inbox', 'next']);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    const body = await response.json();
    expect(body.code).toBe('inbox_unavailable');
    expect(body.retryAfterSeconds).toBe(5);
    expect(log).toHaveBeenCalled();
    expect(String(log.mock.calls[0].join(' '))).toContain('UNIQUE constraint failed');
    log.mockRestore();
  });

  it("leaves the route's own refusals alone (a missing session is 401, not 503)", async () => {
    const db = { prepare() { return { bind() { return { first: async () => null, all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 0 } }) }; } }; } };
    await expect(handleAssistantInbox(anonymous, db, ['assistant-inbox', 'next'])).rejects.toBeInstanceOf(HttpError);
  });
});
