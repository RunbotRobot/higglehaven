-- #5272: how many times Stripe has refused the late Transfer for a held sale. Stripe saves the first answer under an idempotency key
-- for about a day, a refusal included, so a Transfer refused once (most often: the platform's available balance is short, because a card
-- payment's money is pending for about two days) would be answered with that saved refusal at every later try. The key for the next
-- try carries this count, and the count moves only after Stripe has definitely refused the try made under the present key.
ALTER TABLE held_seller_shares ADD COLUMN transfer_attempts INTEGER NOT NULL DEFAULT 0;
