-- #5140 (part of #5126): sellers.bank_payments_status (migration 0275) was built for a rule that a seller's own Stripe account
-- must have the ACH capability before their product could be paid for by bank. Every payment is charged on the platform's own
-- account, so that rule was removed (#5388) and nothing has read or written the column since. No row ever held a value in it:
-- nothing wrote it but tests, and the payment switch has never been on.
ALTER TABLE sellers DROP COLUMN bank_payments_status;
