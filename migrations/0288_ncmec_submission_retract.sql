-- #5426 (leaf C of #3042): whether the half-opened report at NCMEC was cancelled when an attempt failed ('retracted' or 'failed';
-- NULL when nothing had been opened or the attempt finished). Rows stay insert-only: this is a column written at insert time.
ALTER TABLE ncmec_submissions ADD COLUMN retract_result TEXT;
