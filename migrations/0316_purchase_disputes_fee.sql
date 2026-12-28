-- #5921 leaf 1: a dispute keeps what the card network charged for it. fee_cents is the provider's own fee on the dispute (the
-- largest fee on its balance transactions), NULL until an event that carries it arrives. Record only: nothing reads it to move money.
-- outcome gains the value 'lost' (a closed dispute the seller did not win); the column has no CHECK, so nothing else changes.
ALTER TABLE purchase_disputes ADD COLUMN fee_cents INTEGER;
