-- Daily pseudonymous browser counts. Never store IP addresses, device profiles, or full URLs.
CREATE TABLE IF NOT EXISTS analytics_daily (
  day TEXT NOT NULL,
  page TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(day, page, browser_hash)
);
