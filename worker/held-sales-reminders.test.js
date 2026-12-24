// #5272: the reminders to a seller with sales held for them: one at the first held sale and one each as the oldest reaches 7, 30 and 60 days,
// once each, only while payouts are incomplete, and nothing at all with the switch off. Own file (own D1).
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { signupSeller } from './test-helpers.js';
import { sweepHeldReminders, heldReminderMessage } from './lib/held-sales-reminders.js';

const DAY = 86400000;
let seller;
let builderId;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  seller = await signupSeller('hsr-seller');
  const row = await env.DB.prepare('SELECT b.builder_id FROM sellers s JOIN builders b ON b.user_id = s.user_id WHERE s.seller_id = ?').bind(seller.sellerId).first();
  builderId = row.builder_id;
});

async function addHeld(purchaseId, cents, createdAt) {
  await env.DB.prepare("INSERT INTO held_seller_shares (purchase_id, seller_id, amount_cents, state, created_at) VALUES (?, ?, ?, 'held', ?)")
    .bind(purchaseId, seller.sellerId, cents, createdAt).run();
}
async function notices() {
  const { results } = await env.DB.prepare('SELECT message FROM notifications WHERE builder_id = ? ORDER BY rowid').bind(builderId).all();
  return results.map((r) => r.message);
}

describe('held sale reminders (#5272)', () => {
  it('says what is waiting, and "still" after the first', () => {
    expect(heldReminderMessage(1250, 1, 0)).toBe('$12.50 from 1 sale is waiting for you. Set up payouts to receive it.');
    expect(heldReminderMessage(3000, 2, 7)).toBe('$30.00 from 2 sales is still waiting for you. Set up payouts to receive it.');
  });

  it('sends nothing while the switch is off', async () => {
    const now = Date.now();
    await addHeld('hsr-p1', 1250, new Date(now).toISOString());
    expect(await sweepHeldReminders(env, now)).toEqual({ sent: 0, stoppedTold: 0 });
    expect(await notices()).toEqual([]);
  });

  it('sends the first at once, then each threshold once', async () => {
    env.HELD_SALES_ENABLED = 'true';
    try {
      const now = Date.now();
      expect((await sweepHeldReminders(env, now)).sent).toBe(1);
      expect((await sweepHeldReminders(env, now)).sent).toBe(0); // not twice
      expect((await sweepHeldReminders(env, now + 3 * DAY)).sent).toBe(0); // not due yet
      expect((await sweepHeldReminders(env, now + 8 * DAY)).sent).toBe(1); // 7 days
      expect((await sweepHeldReminders(env, now + 31 * DAY)).sent).toBe(1); // 30 days
      expect((await sweepHeldReminders(env, now + 61 * DAY)).sent).toBe(1); // 60 days
      expect((await sweepHeldReminders(env, now + 90 * DAY)).sent).toBe(0); // nothing after the last
      const seen = await notices();
      expect(seen).toHaveLength(4);
      expect(seen[0]).toBe('$12.50 from 1 sale is waiting for you. Set up payouts to receive it.');
      expect(seen[3]).toContain('still waiting');
    } finally {
      delete env.HELD_SALES_ENABLED;
    }
  });

  it('is silent once payouts are complete, and starts again for a later held sale', async () => {
    env.HELD_SALES_ENABLED = 'true';
    try {
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'complete' WHERE seller_id = ?").bind(seller.sellerId).run();
      const before = (await notices()).length;
      expect((await sweepHeldReminders(env, Date.now() + 100 * DAY)).sent).toBe(0);
      expect((await notices()).length).toBe(before);
      // The sale is paid out, then the seller's account is incomplete again with a new held sale: reminders start from the first.
      await env.DB.prepare("UPDATE held_seller_shares SET state = 'transferred' WHERE seller_id = ?").bind(seller.sellerId).run();
      await env.DB.prepare("UPDATE sellers SET stripe_onboarding_status = 'pending' WHERE seller_id = ?").bind(seller.sellerId).run();
      await sweepHeldReminders(env);
      expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM held_share_reminders WHERE seller_id = ?').bind(seller.sellerId).first()).n).toBe(0);
      const now = Date.now();
      await addHeld('hsr-p2', 500, new Date(now).toISOString());
      expect((await sweepHeldReminders(env, now)).sent).toBe(1);
    } finally {
      delete env.HELD_SALES_ENABLED;
    }
  });
});
