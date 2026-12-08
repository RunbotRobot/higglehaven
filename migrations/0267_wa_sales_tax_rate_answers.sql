-- #5109 (Washington sales tax 1/9, part of #1402): the state's answer for an address, kept by normalised address and
-- calendar quarter (rates change on quarter boundaries). Used when the state's lookup service does not answer: the same
-- address this quarter, else the same ZIP this quarter where every stored answer for it agrees. Nothing reads it yet
-- (SALES_TAX_ENABLED stays off). rate_bps is the rate in basis points (10.55% = 1055).
CREATE TABLE IF NOT EXISTS wa_sales_tax_rate_answers (
  address_key TEXT NOT NULL,
  quarter TEXT NOT NULL,
  zip5 TEXT NOT NULL,
  location_code INTEGER NOT NULL,
  rate_bps INTEGER NOT NULL,
  result_code INTEGER NOT NULL,
  asked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (address_key, quarter)
);
CREATE INDEX IF NOT EXISTS idx_wa_sales_tax_rate_answers_zip ON wa_sales_tax_rate_answers (quarter, zip5);
