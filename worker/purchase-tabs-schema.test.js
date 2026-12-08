// #5135: the tab tables hold the same cap and one-live-tab rule as worker/lib/tab-state.js, so a bug in code cannot put 50 cents on a tab.
import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });

const addTab = (id, user, state, cents) => env.DB.prepare('INSERT INTO purchase_tabs (tab_id, user_id, state, amount_cents) VALUES (?, ?, ?, ?)').bind(id, user, state, cents).run();

describe('purchase_tabs', () => {
  it('holds an open tab of 1 to 49 cents and refuses 0 and 50', async () => {
    await addTab('t-ok', 'u-cap', 'open', 49);
    await expect(addTab('t-50', 'u-cap2', 'open', 50)).rejects.toThrow();
    await expect(addTab('t-0', 'u-cap3', 'open', 0)).rejects.toThrow();
  });
  it('allows only one open, charging or failed tab per account, but any number of finished ones', async () => {
    await addTab('t-a', 'u-one', 'open', 10);
    await expect(addTab('t-b', 'u-one', 'failed', 10)).rejects.toThrow();
    await env.DB.prepare("UPDATE purchase_tabs SET state='settled' WHERE tab_id='t-a'").run();
    await addTab('t-c', 'u-one', 'open', 20);
    await addTab('t-d', 'u-one2', 'settled', 80);
    await addTab('t-e', 'u-one2', 'written_off', 40);
  });
  it('refuses an unknown state', async () => {
    await expect(addTab('t-x', 'u-x', 'paid', 10)).rejects.toThrow();
  });
});

describe('purchase_tab_lines', () => {
  it('puts a purchase on one tab only, within the cap, and goes with its tab', async () => {
    await addTab('t-l', 'u-lines', 'open', 30);
    const add = (purchase, cents) => env.DB.prepare('INSERT INTO purchase_tab_lines (purchase_id, tab_id, seller_id, amount_cents) VALUES (?, ?, ?, ?)').bind(purchase, 't-l', 's1', cents).run();
    await add('p1', 30);
    await expect(add('p1', 10)).rejects.toThrow();
    await expect(add('p2', 50)).rejects.toThrow();
    await env.DB.prepare("DELETE FROM purchase_tabs WHERE tab_id='t-l'").run();
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM purchase_tab_lines WHERE tab_id='t-l'").first();
    expect(left.n).toBe(0);
  });
});
