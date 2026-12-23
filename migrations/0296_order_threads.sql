-- #5600 (leaf 1 of #5596, owner's request of 2026-12-23: "As a seller, I should have an avenue to communicate with the shopper for
-- purchases being fulfilled"): a thread per order between that order's buyer and that order's seller, and its messages. The two
-- people are keyed on the account (users.user_id), plain TEXT with no foreign key, so a thread outlives either person's
-- builder-profile reset ("Anything about a person as a person keys on the account"); the order is referenced by its own ids.
-- A cart order is one basket_order_id with a line per seller, so it has one thread per seller (unique on basket_order_id +
-- seller_id); a single purchase has one thread (unique on purchase_id). A thread is created lazily by the first open or message,
-- never by a purchase, so nothing on the buying path changes. closes_at is for the closing leaf (#5604) to write; until then the
-- route works the date out from the order (refunded or delivered, plus 60 days).
CREATE TABLE IF NOT EXISTS order_threads (
  thread_id TEXT PRIMARY KEY,
  basket_order_id TEXT,
  purchase_id TEXT,
  seller_id TEXT,
  buyer_user_id TEXT NOT NULL,
  seller_user_id TEXT NOT NULL,
  opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  closes_at TEXT,
  last_message_at TEXT,
  CHECK ((basket_order_id IS NOT NULL AND purchase_id IS NULL) OR (basket_order_id IS NULL AND purchase_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_threads_basket ON order_threads(basket_order_id, seller_id) WHERE basket_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_threads_purchase ON order_threads(purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_threads_buyer ON order_threads(buyer_user_id);
CREATE INDEX IF NOT EXISTS idx_order_threads_seller ON order_threads(seller_user_id);

CREATE TABLE IF NOT EXISTS order_messages (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  sender_user_id TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_messages_thread ON order_messages(thread_id, created_at, message_id);
