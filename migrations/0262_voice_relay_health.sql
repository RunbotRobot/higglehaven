-- #4955: the voice relay (coturn on one small Google Cloud server, TURN_SERVER_URL) has no health check, so if it stops,
-- calls that need it fail silently. One row, written by the scheduled handler: when the relay was last asked, whether it
-- answered, why not if it did not, the last time it did answer, and since when it has not. Nothing else is kept (no history,
-- no addresses): the admin dashboard shows one line from this row and the admin log records each change of state.
CREATE TABLE IF NOT EXISTS voice_relay_health (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at TEXT NOT NULL,
  -- 'answering' | 'refused' | 'timeout' | 'error' | 'not_configured'
  state TEXT NOT NULL,
  last_ok_at TEXT,
  failing_since TEXT
);
