-- #5141 (part of #5126): a bank payment that arrived and was then returned by the buyer's bank (up to 60 days later for a
-- consumer). Stripe's test mode showed what that is (#5393): a dispute that is lost at once, the platform debited the payment
-- and a fee, and nothing taken back from the seller. So the seller's share is taken back by us, and this table is the record
-- of each returned order: what the bank took, what the seller had been sent, how much of that came back, and what did not
-- (the platform's exposure, which is shown to the owner and never acted on by a rule).
--
-- One row per order (a cart's return has one per line). `user_id` is the buyer's account, so a later change can switch bank
-- payment off for an account with a return that has not been settled (`settled_at`). `dispute_fee_cents` is Stripe's fee for
-- the return, written on the first row of a payment only, so it is counted once however many lines the payment had.
CREATE TABLE bank_returns (
  purchase_id TEXT PRIMARY KEY,
  payment_intent_id TEXT NOT NULL,
  user_id TEXT,
  seller_id TEXT,
  returned_cents INTEGER NOT NULL,
  seller_share_cents INTEGER NOT NULL,
  recovered_cents INTEGER NOT NULL DEFAULT 0,
  recovery_state TEXT NOT NULL CHECK (recovery_state IN ('recovered', 'partly', 'not_recovered', 'nothing_to_recover')),
  dispute_fee_cents INTEGER NOT NULL DEFAULT 0,
  dispute_reason TEXT,
  settled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_bank_returns_user ON bank_returns(user_id, settled_at);
CREATE INDEX idx_bank_returns_payment ON bank_returns(payment_intent_id);
