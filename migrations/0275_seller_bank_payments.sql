-- #5140 (part of #5126): whether a seller's Stripe account can take a bank payment (ACH Direct Debit). Stripe needs its
-- `us_bank_account_ach_payments` capability active on the platform and on each connected account that takes one, so a
-- product is offered "Pay by bank" only when its seller's account has it. NULL means not known yet (never asked, or asked and
-- not answered); 'active' is the only value that offers the bank line. Requesting the capability and keeping this current is
-- a later slice of #5140; until then every seller reads as NULL and nothing is offered by bank, whatever the switch says.
ALTER TABLE sellers ADD COLUMN bank_payments_status TEXT;
