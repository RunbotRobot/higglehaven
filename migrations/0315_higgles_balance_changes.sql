-- #5912 (owner, 2026-12-27: "The builder interface needs a transaction history for the higgle balance."): an append-only ledger
-- of every change to a builder's higgle balance, written by a trigger so that no path (there are fifteen places that update the
-- balance today, and a sixteenth tomorrow) can change the balance without a line. Money is only READ from this table; nothing
-- here moves any.
--
-- The balance is exact in units of a millionth of a cent (builders.higgles_balance_cents * 1000000 + higgles_fraction_units,
-- #5248), so every line records the exact signed change in those units and the balance after it. The lines of one builder add up
-- to the balance from the day the ledger starts: the first line of a builder is the first change after this migration, and what
-- a person reads says so ("do not invent past lines"). Balances from before keep no lines.
--
-- What the line IS (a sale, a redemption, a bid, a refund) is named by the code that makes the change, through one helper
-- (worker/lib/higgles-ledger.js): it puts a note in higgles_change_notes in the same batch, just before the statement, and takes
-- it out just after, and the trigger reads whatever note stands for that builder at that moment. A change with no note is still
-- recorded, with kind NULL, and reads as "balance change" until a site names it.
--
-- A later migration that rebuilds `builders` (as 0093 did) drops this trigger with the old table and must create it again;
-- worker/higgles-ledger.test.js fails if a balance update stops leaving a line.
CREATE TABLE higgles_balance_changes (
  change_id INTEGER PRIMARY KEY AUTOINCREMENT,
  builder_id TEXT NOT NULL REFERENCES builders(builder_id) ON DELETE CASCADE,
  delta_units INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  fraction_after_units INTEGER NOT NULL,
  kind TEXT,
  purchase_id TEXT,
  redemption_id TEXT,
  bid_id TEXT,
  landlet_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_higgles_balance_changes_builder ON higgles_balance_changes(builder_id, change_id DESC);

CREATE TABLE higgles_change_notes (
  builder_id TEXT PRIMARY KEY REFERENCES builders(builder_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  purchase_id TEXT,
  redemption_id TEXT,
  bid_id TEXT,
  landlet_id TEXT
);

CREATE TRIGGER higgles_balance_changes_ledger
AFTER UPDATE OF higgles_balance_cents, higgles_fraction_units ON builders
WHEN NEW.higgles_balance_cents * 1000000 + NEW.higgles_fraction_units != OLD.higgles_balance_cents * 1000000 + OLD.higgles_fraction_units
BEGIN
  INSERT INTO higgles_balance_changes
    (builder_id, delta_units, balance_after_cents, fraction_after_units, kind, purchase_id, redemption_id, bid_id, landlet_id)
  SELECT NEW.builder_id,
    (NEW.higgles_balance_cents * 1000000 + NEW.higgles_fraction_units) - (OLD.higgles_balance_cents * 1000000 + OLD.higgles_fraction_units),
    NEW.higgles_balance_cents, NEW.higgles_fraction_units,
    n.kind, n.purchase_id, n.redemption_id, n.bid_id, n.landlet_id
  FROM (SELECT 1) LEFT JOIN higgles_change_notes n ON n.builder_id = NEW.builder_id;
END;
