-- #5674 (leaf of #5654): D1 counts an index entry as a row written whenever an indexed column is in a statement's SET list,
-- changed or not, and the free plan allows 100,000 rows written a day. Two indexes were rewritten on every polled call.

-- A poll's rate-limit count (worker/lib/rate-limit.js, pollRateLimitStatement) sets window_start on every call, so this index
-- cost a second row each time. Its only reader is the cron's prune (DELETE ... WHERE window_start < ?), which now scans a
-- table that holds one row per bucket used in the last window.
DROP INDEX IF EXISTS idx_rate_limit_counters_window;

-- A presence report changes updated_at every time, so an index that includes it is rewritten by every report. The nearby
-- read asks by landlet_id and filters on updated_at; rows are pruned at five minutes (pruneStaleAvatarPresence), so without
-- updated_at in the index it passes over a handful of stale rows on the same lándlet at most.
DROP INDEX IF EXISTS idx_avatar_presence_landlet_id;
CREATE INDEX IF NOT EXISTS idx_avatar_presence_landlet ON avatar_presence(landlet_id);
