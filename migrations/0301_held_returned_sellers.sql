-- #5272: a seller whose held sales the owner returned to the buyers (the owner's own tap, worker/lib/held-sales-return.js), written at the
-- first press. While the row stands the rest of what is held for them stays returnable, and nothing more is sold as held for them: their
-- priced products are "not on sale yet" until payout set-up is complete (worker/lib/held-sales.js). Nothing writes here until a longest
-- hold is set (HELD_MAX_DAYS, empty as it ships) and the owner presses. No foreign keys: it is a record of what was done.
CREATE TABLE held_returned_sellers (
  seller_id TEXT NOT NULL PRIMARY KEY,
  admin_user_id TEXT,
  returned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
