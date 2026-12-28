// #5320: the owner's controls for the emails the site sends them when a real person arrives (worker/lib/operator-alerts.js).
// A full admin turns each kind off or on, and leaves one account out of them (their own test accounts); a look-only admin
// can read the switches and change nothing, and every change is written to the admin log in the same batch as the change.
import { HttpError, json } from './http.js';
import { readJson } from './validation.js';
import { requireAdmin, requireAdminOrViewer } from './auth.js';
import { adminActionLogStatement } from './admin-log.js';
import { OPERATOR_ALERT_KINDS } from './operator-alerts.js';

// GET /api/auth/admin-operator-alerts: { switches: { new_account, arrival, state_threshold } } (true = on; no row means on). A look-only admin may read
// it (the dashboard draws the two switches and locks them); the POST below needs a full admin.
export async function handleAdminOperatorAlerts(request, db) {
  await requireAdminOrViewer(request, db);
  const { results } = await db.prepare('SELECT kind, enabled FROM operator_alert_switches').all();
  const switches = Object.fromEntries(OPERATOR_ALERT_KINDS.map((kind) => [kind, true]));
  for (const row of results) if (row.kind in switches) switches[row.kind] = row.enabled === 1;
  return json({ switches });
}

// POST /api/auth/admin-set-operator-alerts, one of:
//   { kind: 'new_account' | 'arrival' | 'state_threshold' | 'dispute_opened', enabled: boolean }     the switch for a kind of email
//   { userId, excluded: boolean }                              leave one account out of them (or put it back)
export async function handleAdminSetOperatorAlerts(request, db) {
  const admin = await requireAdmin(request, db);
  const input = await readJson(request);
  if (typeof input.kind === 'string') {
    if (!OPERATOR_ALERT_KINDS.includes(input.kind)) throw new HttpError('kind must be new_account, arrival, state_threshold or dispute_opened', 400);
    if (typeof input.enabled !== 'boolean') throw new HttpError('enabled must be true or false', 400);
    await db.batch([
      db.prepare(`
        INSERT INTO operator_alert_switches (kind, enabled) VALUES (?1, ?2)
        ON CONFLICT (kind) DO UPDATE SET enabled = excluded.enabled, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      `).bind(input.kind, input.enabled ? 1 : 0),
      adminActionLogStatement(db, admin.user_id, input.enabled ? 'operator_alerts_on' : 'operator_alerts_off', 'setting', input.kind, {}),
    ]);
    return json({ kind: input.kind, enabled: input.enabled });
  }
  const userId = typeof input.userId === 'string' ? input.userId : '';
  if (!userId) throw new HttpError('kind or userId is required', 400);
  if (typeof input.excluded !== 'boolean') throw new HttpError('excluded must be true or false', 400);
  const user = await db.prepare('SELECT user_id, username, operator_alerts_excluded, deleted_at FROM users WHERE user_id = ?').bind(userId).first();
  if (!user) throw new HttpError('No account with that userId', 404);
  const target = input.excluded ? 1 : 0;
  if (user.operator_alerts_excluded === target) return json({ userId, excluded: input.excluded, changed: false });
  await db.batch([
    db.prepare("UPDATE users SET operator_alerts_excluded = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(target, userId),
    adminActionLogStatement(db, admin.user_id, input.excluded ? 'operator_alerts_excluded' : 'operator_alerts_included', 'user', userId, { username: user.username }),
  ]);
  return json({ userId, excluded: input.excluded, changed: true });
}
