-- #5248 (owner, 2026-12-11): a builder's share of a sale was rounded to a whole cent on every sale, so the running total
-- was not exact (a 50 cent sale gave the builder the whole one-cent commission). From here on the share is recorded exactly,
-- in whole units of a millionth of a cent (worker/lib/builder-share.js, SHARE_UNITS_PER_CENT = 1000000), never as a float.
--
-- Existing rows are NOT rewritten: past credits stand as they were made. A purchase from before this migration has
-- builder_share_units NULL, which reads as builder_share_cents * 1000000 (it gave whole cents and has no fraction).
--
-- builders.higgles_fraction_units: the part of the builder's exact balance that is under a cent. The exact balance is
--   higgles_balance_cents * 1000000 + higgles_fraction_units, so higgles_balance_cents stays what it always was to every
--   reader (display, redemption, bids): the exact balance rounded down to the cent. Kept within one cent by every write.
-- purchases.builder_share_units: the builder's exact share of this sale. builder_share_cents is its whole cents, rounded down.
-- purchases.builder_fraction_taken_units: how much of this sale's under-a-cent part refunds have taken back so far.
-- basket_order_lines.builder_share_units: the same figure locked into a cart's line at checkout, like its other amounts.
-- higgles_earnings_events.amount_units: the under-a-cent part of the earning this row records (beside amount_cents).
ALTER TABLE builders ADD COLUMN higgles_fraction_units INTEGER NOT NULL DEFAULT 0 CHECK (higgles_fraction_units >= 0 AND higgles_fraction_units < 1000000);
ALTER TABLE purchases ADD COLUMN builder_share_units INTEGER;
ALTER TABLE purchases ADD COLUMN builder_fraction_taken_units INTEGER NOT NULL DEFAULT 0 CHECK (builder_fraction_taken_units >= 0);
ALTER TABLE basket_order_lines ADD COLUMN builder_share_units INTEGER;
ALTER TABLE higgles_earnings_events ADD COLUMN amount_units INTEGER NOT NULL DEFAULT 0 CHECK (amount_units >= 0);
