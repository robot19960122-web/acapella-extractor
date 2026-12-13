CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  props TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  sid TEXT
);
CREATE INDEX IF NOT EXISTS shipsite_events_time ON shipsite_events(occurred_at);
CREATE INDEX IF NOT EXISTS shipsite_events_name_time ON shipsite_events(name, occurred_at);

CREATE TABLE IF NOT EXISTS site_event_rate (
  visitor TEXT PRIMARY KEY,
  bucket INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS site_event_rate_bucket ON site_event_rate(bucket);
