-- #5135 (tab leaf 3): the tables the tab of a purchase too small for a card will use. Nothing reads or writes them yet and no route
-- is wired; the rules are in worker/lib/tab-state.js. Keyed on the account (user_id) as plain TEXT without a foreign key, like
-- basket_orders (0250): these rows are the financial record of a debt and must outlive a builder profile reset.
--
-- purchase_tabs: one row per tab. A tab holds 1 to 49 cents while it is open (the cap is CARD_MINIMUM_CENTS - 1, enforced in code
-- and again here), so a card charge on it can only happen with a purchase that brings the total to 50 or more. At most one tab per
-- account is open, charging or failed at a time (the partial unique index below).
CREATE TABLE IF NOT EXISTS purchase_tabs (
  tab_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'charging', 'settled', 'failed', 'written_off')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  payment_intent_id TEXT UNIQUE,
  first_line_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  settled_at TEXT,
  written_off_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (state <> 'open' OR amount_cents BETWEEN 1 AND 49)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_tabs_one_live_per_user ON purchase_tabs(user_id) WHERE state IN ('open', 'charging', 'failed');
CREATE INDEX IF NOT EXISTS idx_purchase_tabs_state ON purchase_tabs(state, first_line_at);

-- purchase_tab_lines: the purchases on a tab. A purchase is on at most one tab (purchase_id is the key). A line is not a sale until its
-- tab settles: nothing may read a line as paid, as a seller's balance or as a payout figure before then.
CREATE TABLE IF NOT EXISTS purchase_tab_lines (
  purchase_id TEXT PRIMARY KEY,
  tab_id TEXT NOT NULL REFERENCES purchase_tabs(tab_id) ON DELETE CASCADE,
  seller_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 49),
  transfer_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_purchase_tab_lines_tab ON purchase_tab_lines(tab_id);
