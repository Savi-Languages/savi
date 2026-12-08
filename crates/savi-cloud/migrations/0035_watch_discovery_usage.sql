-- The discovery allowance reads today's potential admissions. It does not
-- need subtitle payloads or review histories for unrelated episodes.
CREATE INDEX IF NOT EXISTS watch_discovery_initial_admission
  ON watch_review (user_id, ((payload::jsonb->>'admittedAtMs')::bigint))
  WHERE payload::jsonb->>'kind' = 'discovery';
CREATE INDEX IF NOT EXISTS watch_discovery_admission_actions
  ON watch_review_actions (user_id, ((payload::jsonb->>'atMs')::bigint), item_id)
  WHERE payload::jsonb->>'action' IN ('admit', 'episode_good', 'episode_again');
CREATE INDEX IF NOT EXISTS watch_discovery_untimed_decisions
  ON watch_review_context (user_id) WHERE CASE WHEN key LIKE 'decision:%'
    THEN payload::jsonb->>'textTiming' = 'untimed' ELSE FALSE END;
CREATE INDEX IF NOT EXISTS watch_discovery_recent_hovers
  ON watch_review (user_id, (payload::jsonb->>'lang'),
    ((payload::jsonb->>'createdAtMs')::bigint) DESC, id)
  WHERE payload::jsonb->>'kind' = 'hover';
CREATE INDEX IF NOT EXISTS watch_review_source_cue
  ON watch_review (user_id, (payload::jsonb->>'lang'),
    (payload::jsonb->>'episodeId'), ((payload::jsonb->>'lineStartMs')::bigint),
    due_at_ms, id);
CREATE INDEX IF NOT EXISTS watch_discovery_saved_focus
  ON watch_review (user_id, (payload::jsonb->>'lang'), (shelf->>'focusKey'))
  WHERE payload::jsonb->>'focus' <> '';
