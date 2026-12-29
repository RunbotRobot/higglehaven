-- #5910 (second read of #6000): the payment provider bills the platform for every payout it sends, also a redemption that is free to the builder
-- (at or above the break-even floor, the first of the month). `charge_cents` is only what is taken off the builder, so a free redemption left
-- nothing reserved in the safe-payout figure. `provider_cost_cents` is what this redemption costs the platform in the provider's charge, whoever
-- bears it (0 for every redemption before this and while SELLER_PAYOUT_SCHEDULE_ENABLED is off); the figure reserves it until the provider has billed it.
ALTER TABLE higgles_redemptions ADD COLUMN provider_cost_cents INTEGER NOT NULL DEFAULT 0;
