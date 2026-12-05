-- WP-60 / CONTRACTS §42 (2026-12-05). A person's choice to get an email when work waits:
-- per person and queue (`tenant:<org id>` or `backoffice`), off unless a row exists.
-- `last_poll_at` is when that person's page last asked how much waits (no email while they
-- are looking); `aal2_at` the second-factor time of the sign-in that saved the choice.
CREATE TABLE notification_prefs (
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  threshold_s INTEGER NOT NULL,
  aal2_at INTEGER,
  last_poll_at INTEGER,
  last_sent_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope)
);
