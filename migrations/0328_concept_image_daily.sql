-- #6043 (leaf of #6031): a daily budget for prompt images. Building from a prompt calls a metered image provider, and the only limit was
-- 10 a builder every 15 minutes (960 a day for one builder, no ceiling for the platform). One row per day and scope: '*' is the platform's
-- count for that day, any other scope is one builder's id. Built for today's size (a few dozen builders, one row each per day they use it):
-- old days are never read again and may be deleted by hand, nothing prunes them yet.
CREATE TABLE IF NOT EXISTS concept_image_daily (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, scope)
) WITHOUT ROWID;
