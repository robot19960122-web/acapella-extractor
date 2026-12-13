CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  props TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  sid TEXT
);
CREATE INDEX IF NOT EXISTS shipsite_events_occurred_at ON shipsite_events (occurred_at);

CREATE TABLE IF NOT EXISTS site_event_rate (
  bucket INTEGER NOT NULL,
  visitor TEXT NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (bucket, visitor)
) WITHOUT ROWID;
