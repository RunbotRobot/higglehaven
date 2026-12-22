// #5501: a person whose existing username contains "@" is told once, privately, at sign-in.
import { describe, expect, it } from 'vitest';
import { noticeUsernameIsEmail, USERNAME_EMAIL_NOTICE } from './lib/auth-routes.js';

function fakeDb({ builder = { builder_id: 'b1' }, seen = null } = {}) {
  const inserts = [];
  return {
    inserts,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => (sql.includes('FROM builders') ? builder : seen),
            run: async () => { inserts.push({ sql, args }); return {}; },
          };
        },
      };
    },
  };
}

describe('noticeUsernameIsEmail', () => {
  it('writes one notice for a name with an @', async () => {
    const db = fakeDb();
    await noticeUsernameIsEmail(db, { user_id: 'u1', username: 'a@b' });
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0].args).toContain(USERNAME_EMAIL_NOTICE);
  });
  it('writes nothing for an ordinary name, a repeat, or a missing builder', async () => {
    for (const [db, row] of [
      [fakeDb(), { user_id: 'u1', username: 'plain' }],
      [fakeDb({ seen: { x: 1 } }), { user_id: 'u1', username: 'a@b' }],
      [fakeDb({ builder: null }), { user_id: 'u1', username: 'a@b' }],
    ]) {
      await noticeUsernameIsEmail(db, row);
      expect(db.inserts).toHaveLength(0);
    }
  });
});
