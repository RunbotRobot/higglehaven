-- #5135 (tab leaf 4, saved card, first half): the card a shopper has agreed may be charged for a tab, and the Stripe Customer it hangs on. One
-- row per account. The card number never touches the Worker or this database: Stripe holds it, we keep only Stripe's ids and the brand and last four
-- for showing "Visa ending 4242" back to its owner. A row exists once a Customer has been made for a SetupIntent; payment_method_id stays NULL
-- until the browser has confirmed the SetupIntent and a later step has checked it (the second half). Nothing reads it yet and no switch is on:
-- the route that writes it answers only while the Worker variable TAB_PURCHASES_ENABLED is "true". Keyed on the account (user_id). Account deletion
-- is a soft delete (the users row is kept), so ON DELETE CASCADE does not fire for it: on deletion the Stripe Customer and this row must be
-- removed explicitly, and an open tab must be dealt with, before TAB_PURCHASES_ENABLED is ever turned on (tracked on #5135).
CREATE TABLE IF NOT EXISTS tab_cards (
  user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  stripe_customer_id TEXT NOT NULL UNIQUE,
  payment_method_id TEXT,
  card_brand TEXT,
  card_last4 TEXT CHECK (card_last4 IS NULL OR length(card_last4) = 4),
  agreed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  confirmed_at TEXT
);
