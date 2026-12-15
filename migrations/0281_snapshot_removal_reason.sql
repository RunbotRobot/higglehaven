-- #5265 follow-up: a Removed products row said "Its seller's account has been permanently closed" for a product its seller simply
-- removed (a seller's own delete, or the admin's Remove), because both are kept as permanent snapshots like a closed account's.
-- removal_reason says why a snapshot was taken when it was not a suspension or a closure: 'product_removed' for a removal of the
-- product itself. NULL for every earlier row and for suspensions and closures (those are told apart by the seller's own state).
ALTER TABLE suspended_seller_instance_snapshots ADD COLUMN removal_reason TEXT;
