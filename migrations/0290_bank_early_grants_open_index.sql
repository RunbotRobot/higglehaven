-- #5141 (part of #5126): the sweep that closes an early grant whose bank payment has ended (worker/lib/bank-payment-sweeps.js)
-- reads the grants still open on every cron run. bank_early_grants keeps a row for good once it has ended, so without this
-- that read would walk every grant ever made. Only open rows are in the index, and there are only ever as many of those as
-- there are bank payments on their way.
CREATE INDEX idx_bank_early_grants_open ON bank_early_grants(payment_intent_id) WHERE ended_at IS NULL;
