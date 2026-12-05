-- CONTRACTS §36 (2026-12-05). A reviewer's approval of a session the rules could not approve was
-- stored and left the session in review: no event went out and the reviewer could not decide
-- again (409 already_reviewed). Remove that approval and its human_review check, and reopen a
-- managed identity task closed over it, so the session can be decided. The audit entry stays.
-- Normal approvals never leave a passed human_review on a session still in review.

UPDATE backoffice_tasks SET status = 'open', done_at = NULL, proposal = NULL, proposed_by = NULL
WHERE kind = 'identity_review' AND status = 'done' AND session_id IN (
  SELECT s.id FROM sessions s
  WHERE s.state = 'review' AND s.review_gate IS NULL AND EXISTS (
    SELECT 1 FROM checks c WHERE c.session_id = s.id AND c.kind = 'human_review' AND c.status = 'pass'
  )
);

DELETE FROM reviews WHERE outcome = 'approved' AND session_id IN (
  SELECT s.id FROM sessions s
  WHERE s.state = 'review' AND s.review_gate IS NULL AND EXISTS (
    SELECT 1 FROM checks c WHERE c.session_id = s.id AND c.kind = 'human_review' AND c.status = 'pass'
  )
);

DELETE FROM checks WHERE kind = 'human_review' AND status = 'pass' AND session_id IN (
  SELECT id FROM sessions WHERE state = 'review' AND review_gate IS NULL
);
