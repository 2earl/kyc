-- CONTRACTS §37 (2026-12-05). Three new events: session.retry_requested, session.gate_approved,
-- session.cancelled. An endpoint that asked for every event there was gets the new ones too;
-- one that chose some events keeps its choice.
UPDATE webhook_endpoints
SET events = json_insert(events, '$[#]', 'session.retry_requested', '$[#]', 'session.gate_approved', '$[#]', 'session.cancelled')
WHERE (
  SELECT COUNT(DISTINCT value) FROM json_each(webhook_endpoints.events)
  WHERE value IN ('session.completed', 'session.review_required', 'session.expired', 'session.data_deleted')
) = 4
AND NOT EXISTS (
  SELECT 1 FROM json_each(webhook_endpoints.events)
  WHERE value IN ('session.retry_requested', 'session.gate_approved', 'session.cancelled')
);
