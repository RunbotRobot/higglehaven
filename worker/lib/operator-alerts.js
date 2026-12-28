// #5320 (owner, 2026-12-12): the site emails the operator when a real person arrives, so they can go and meet them. Three moments:
//   'new_account'  a person finishes sign-up, and (a second short email) when that account later passes the age step;
//   'arrival'      a person signs in, at most once per person per ARRIVAL_QUIET_MS.
// Left out: every fleet account (assistants are fleet accounts), every admin, and any account the owner ticked "exclude from
// these emails". Goes to the email address on each full-admin account, so no address is written in code or a variable.
// What it says is the username and the time and a link: never an email address, an IP address or anything from a card or an ID.
// Sent off the request path by the caller (ctx.waitUntil), and a failure here never reaches the sign-up or the sign-in.
//
// Built for today's size ("An admin tool is built for today's size, and says when that stops being true"): one email per event.
// Above the cap (OPERATOR_ALERTS_PER_DAY) one notice a day points at the Users table; Resend's free plan allows 100 emails a day and 3,000 a month, which is
// the limit that matters first (see the cap below). Change the sending here, in operatorAlert, when that day comes.
import { sendEmail, appBaseUrl } from '../index.js';
import { renderEmail } from './email-layout.js';

// 'state_threshold' (#5745): the daily check of worker/lib/state-threshold-alerts.js, its own switch, counted in the same daily cap.
// 'dispute_opened' (#5921): a card dispute opens (worker/lib/dispute-alerts.js), its own switch, one email per dispute, counted in the same cap.
export const OPERATOR_ALERT_KINDS = ['new_account', 'arrival', 'state_threshold', 'dispute_opened'];
export const ARRIVAL_QUIET_MS = 30 * 60 * 1000;
// Mail providers' free plans allow about 100 emails a day, shared with the verification emails real people wait for. Past this many in any
// rolling 24 hours (counted per alert, so with two admin recipients that is up to twice as many emails: halve it then) the alerts stop and one notice a day (below) says so; a person's own mail is never counted here.
// #5401 (item 5): 30, not 60. The lock came off the live site, so a script can now create accounts (20 per connection per 15 minutes) and each one is an alert:
// at 60 a spray could take most of the day's 100 and leave real people's verification and reset emails to fill what was left. At 30, and with the alerts
// stopping (and one notice saying so) the moment it is reached, the operator learns of a spray early and 70 a day stay for people.
export const OPERATOR_ALERTS_PER_DAY = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_SENDS_MS = 7 * DAY_MS;

export async function operatorAlertSwitchedOn(db, kind) {
  const row = await db.prepare('SELECT enabled FROM operator_alert_switches WHERE kind = ?').bind(kind).first();
  return !row || row.enabled === 1;
}

export async function operatorAlertRecipients(db) {
  const { results } = await db.prepare("SELECT email FROM users WHERE is_admin = 1 AND is_fleet = 0 AND email IS NOT NULL AND email != ''").all();
  return results.map((row) => row.email);
}

// A slot under the daily cap, claimed in one statement (shared by every kind of operator email). `dedupeKey` null takes a plain slot.
export async function claimOperatorAlertSlot(db, dedupeKey = null) {
  const nowMs = Date.now();
  const slot = await db.prepare(`
    INSERT INTO operator_alert_sends (sent_at, dedupe_key)
    SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM operator_alert_sends WHERE sent_at >= ?3) < ?4
    ON CONFLICT (dedupe_key) DO NOTHING
  `).bind(nowMs, dedupeKey, nowMs - DAY_MS, OPERATOR_ALERTS_PER_DAY).run();
  return slot.meta.changes === 1;
}

const ageLine = (user) => {
  if (user.trust_tier === 'id_verified') return 'Age step: passed with a government ID.';
  if (user.trust_tier === 'credit_card') return 'Age step: passed with a card.';
  return 'Age step: not passed yet.';
};

function messageFor(event, user, siteUrl) {
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const name = user.username;
  if (event === 'signup') {
    return {
      subject: `higglehaven: ${name} just signed up`,
      ...renderEmail({
        heading: `${name} just signed up`,
        paragraphs: [`Time: ${when}.`, user.email_verified_at ? 'Email: confirmed.' : 'Email: not confirmed yet.', ageLine(user)],
        action: { label: 'Open higglehaven', url: siteUrl },
      }),
    };
  }
  if (event === 'age_step') {
    return {
      subject: `higglehaven: ${name} passed the age step`,
      ...renderEmail({
        heading: `${name} passed the age step and can come in now`,
        paragraphs: [`Time: ${when}.`, ageLine(user)],
        action: { label: 'Open higglehaven', url: siteUrl },
      }),
    };
  }
  return {
    subject: `higglehaven: ${name} is here`,
    ...renderEmail({
      heading: `${name} is here`,
      paragraphs: [`Signed in at ${when}.`],
      action: { label: 'Open higglehaven', url: siteUrl },
    }),
  };
}

// event: 'signup' | 'age_step' (kind new_account) or 'arrival' (kind arrival). Resolves to true when an email was handed to the sender.
// Never throws: a caller can pass it straight to ctx.waitUntil.
export async function operatorAlert(env, db, event, userId) {
  try {
    if (!env.RESEND_API_KEY) return false;
    const kind = event === 'arrival' ? 'arrival' : 'new_account';
    const user = await db.prepare('SELECT * FROM users WHERE user_id = ?').bind(userId).first();
    if (!user || user.is_fleet === 1 || user.is_admin === 1 || user.operator_alerts_excluded === 1) return false;
    if (!(await operatorAlertSwitchedOn(db, kind))) return false;
    if (event === 'signup') {
      // The person just arrived: the sign-in that follows within the quiet period is not a second arrival.
      await db.prepare('UPDATE users SET operator_arrival_alert_at = ? WHERE user_id = ?').bind(new Date().toISOString(), userId).run();
    }
    if (event === 'arrival') {
      const now = new Date();
      const claimed = await db.prepare(`
        UPDATE users SET operator_arrival_alert_at = ?1
        WHERE user_id = ?2 AND (operator_arrival_alert_at IS NULL OR operator_arrival_alert_at < ?3)
      `).bind(now.toISOString(), userId, new Date(now.getTime() - ARRIVAL_QUIET_MS).toISOString()).run();
      if (claimed.meta.changes !== 1) return false;
    }
    const to = await operatorAlertRecipients(db);
    if (to.length === 0) return false;
    // A slot under the daily cap, claimed in one statement; a once-only key (the age step) that was already claimed gets none.
    const nowMs = Date.now();
    const slot = await db.prepare(`
      INSERT INTO operator_alert_sends (sent_at, dedupe_key)
      SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM operator_alert_sends WHERE sent_at >= ?3) < ?4
      ON CONFLICT (dedupe_key) DO NOTHING
    `).bind(nowMs, event === 'age_step' ? `age_step:${userId}` : null, nowMs - DAY_MS, OPERATOR_ALERTS_PER_DAY).run();
    if (slot.meta.changes !== 1) {
      // Over the cap (not merely an age-step alert already sent): one notice per UTC day says the emails stopped, so silence is never read as
      // "nobody came". It is the digest of #5320 at today's size: it points at the admin Users table, which has everyone.
      const used = await db.prepare('SELECT COUNT(*) AS n FROM operator_alert_sends WHERE sent_at >= ?').bind(nowMs - DAY_MS).first();
      if ((used?.n ?? 0) < OPERATOR_ALERTS_PER_DAY) return false;
      const notice = await db.prepare('INSERT INTO operator_alert_sends (sent_at, dedupe_key) VALUES (?1, ?2) ON CONFLICT (dedupe_key) DO NOTHING')
        .bind(nowMs, `capped:${new Date(nowMs).toISOString().slice(0, 10)}`).run();
      if (notice.meta.changes !== 1) return false;
      const capped = {
        subject: 'higglehaven: more people than I can email about today',
        ...renderEmail({
          heading: 'More people are arriving than I can email about',
          paragraphs: [`I have sent ${OPERATOR_ALERTS_PER_DAY} arrival emails in the last 24 hours, the most I send, so the rest are not emailed. Everyone who has come is in the Users table of the admin dashboard.`],
          action: { label: 'Open higglehaven', url: appBaseUrl(env) },
        }),
      };
      const sent = await Promise.all(to.map((address) => sendEmail(env, { to: address, ...capped })));
      return sent.some(Boolean);
    }
    await db.prepare('DELETE FROM operator_alert_sends WHERE sent_at < ?').bind(nowMs - KEEP_SENDS_MS).run();
    const message = messageFor(event, user, appBaseUrl(env));
    const results = await Promise.all(to.map((address) => sendEmail(env, { to: address, ...message })));
    return results.some(Boolean);
  } catch (error) {
    console.error('operatorAlert failed', event, error);
    return false;
  }
}
