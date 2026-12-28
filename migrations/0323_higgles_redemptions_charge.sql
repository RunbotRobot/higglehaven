-- #5910 (leaf 6): a redemption of higgles for cash is a payout to the builder's connected account, and the payment provider charges the platform for
-- each one. While SELLER_PAYOUT_SCHEDULE_ENABLED is on, a redemption below the break-even floor (or a second one in a month) carries that charge,
-- named as the provider's and shown before the builder confirms: the Transfer and the payout are for the amount less the charge, and the higgles
-- are debited in full. `charge_cents` is the charge taken off this redemption (0 for every redemption before this and while the switch is off), kept
-- on the row so a resumed redemption sends the same amount it first meant to.
ALTER TABLE higgles_redemptions ADD COLUMN charge_cents INTEGER NOT NULL DEFAULT 0;
