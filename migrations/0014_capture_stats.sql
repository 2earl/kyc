-- Capture quality counts (CCR-21, CONTRACTS §29): anonymous, aggregated per UTC day. No session,
-- tenant or person: a row says how many challenge answers of one kind, from one coarse device
-- class, with readings this far apart and head angles jumping this much between readings,
-- ended with this outcome.
CREATE TABLE capture_stats (
  day TEXT NOT NULL,
  challenge TEXT NOT NULL,
  outcome TEXT NOT NULL,
  device TEXT NOT NULL,
  median_band TEXT NOT NULL,
  gap_band TEXT NOT NULL,
  step_band TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, challenge, outcome, device, median_band, gap_band, step_band)
);
