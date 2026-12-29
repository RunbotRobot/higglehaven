-- #5924 (leaf 2, #5991): a seller spending their earnings on higglehaven, behind SELLER_SPEND_EARNINGS_ENABLED (off).
-- Nothing here changes an existing row's meaning: every new column is NULL or 0 for every order there is.

-- The consent the payment provider's account debit needs ("legally binding consent from your connected accounts"), kept with its
-- date and the number of the wording agreed to. One row per account; the words are the page's. It goes with the account when the account is
-- deleted, as the agreement to a tab does (tab_cards); the orders paid under it are their own records and stay.
CREATE TABLE IF NOT EXISTS seller_spend_consents (
  user_id TEXT PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  seller_id TEXT NOT NULL,
  stripe_account_id TEXT NOT NULL,
  wording_version INTEGER NOT NULL,
  consented_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A cart paid from earnings is priced and recorded as a bank payment (payment_method 'bank': the bank price, no card charge), and this
-- column says the money came from the buyer's own seller balance: the connected account that was debited. NULL on every other order.
-- The debit's id is kept in payment_intent_id once the provider has answered (it is the order's one payment, as a PaymentIntent's id is).
ALTER TABLE basket_orders ADD COLUMN earnings_account_id TEXT;

-- One open order paid from earnings per account at a time, so a double tap cannot start a second debit beside the first.
CREATE UNIQUE INDEX IF NOT EXISTS idx_basket_orders_one_open_earnings ON basket_orders (user_id) WHERE status = 'pending' AND earnings_account_id IS NOT NULL;

-- No column on purchases: each order line of such a cart carries the order's id, and the order is the one place that says how it was paid.
