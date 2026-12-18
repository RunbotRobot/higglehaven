-- #5141 (part of #5126): an avatar or animation a shopper may use while their bank payment is on its way.
--
-- A bank payment takes up to four business days, and until it arrives there is no order. So that a shopper is not kept from
-- wearing what they have just paid for, each avatar or animation a bank payment pays for is added to what they own when the
-- payment is first on its way, inside a cap, and the grant is recorded here against the payment. Only ownership is granted:
-- no order exists, nobody is paid and nothing counts toward anyone's earnings until the payment arrives, exactly as before.
-- When the payment arrives, the order backs the ownership like any purchase. When it fails, the product leaves what they own.
--
-- amount_cents: this product's part of the payment, what the cap adds up over a shopper's grants still open.
-- applied:      0 for the instant between writing the row and granting the ownership (one batch), 1 after.
-- ended_at:     when the payment arrived or failed. The row is kept, so the same payment tried again after a failure is not
--               granted a second time; only rows with ended_at NULL count toward the cap or mean "usable now".
-- No foreign keys: the record of what was handed over must outlive a product, a builder profile or a payment row being removed.
CREATE TABLE bank_early_grants (
  payment_intent_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  builder_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('avatar', 'animation')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
  ended_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (payment_intent_id, template_id)
);
CREATE INDEX idx_bank_early_grants_user ON bank_early_grants(user_id, ended_at);
