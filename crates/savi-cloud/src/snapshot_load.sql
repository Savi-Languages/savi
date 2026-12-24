-- One statement gives cursor and all components one MVCC snapshot.
-- Parallel typed arrays avoid JSON keys, composite OIDs, and repeated user IDs.
-- Each table is scanned once; matching aggregate order preserves column alignment.
-- Sort keys are unique within user/language by the table primary keys, including
-- lemma_form(lemma,position) established by migration 0017.
SELECT c.folded_through_seq, c.folded_rows, c.max_occurred_at_ms,
       s.*, n.*, f.*, e.*, r.*, l.*
FROM lemma_state_cursor c
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma) AS s_lemma,
           array_agg(surface_upper ORDER BY lemma) AS s_surface_upper,
           array_agg(surface_total ORDER BY lemma) AS s_surface_total,
           array_agg(exposures ORDER BY lemma) AS s_exposures,
           array_agg(first_seen_ms ORDER BY lemma) AS s_first_seen_ms,
           array_agg(last_seen_ms ORDER BY lemma) AS s_last_seen_ms,
           array_agg(latest_known_at ORDER BY lemma) AS s_latest_known_at,
           array_agg(latest_box_at ORDER BY lemma) AS s_latest_box_at,
           array_agg(bucket_since_ms ORDER BY lemma) AS s_bucket_since_ms,
           array_agg(mature_since_ms ORDER BY lemma) AS s_mature_since_ms,
           array_agg(de_matured_at_ms ORDER BY lemma) AS s_de_matured_at_ms
    FROM lemma_state
    WHERE user_id=c.user_id AND lang=c.lang
) s
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma,direction,sense_key) AS n_lemma,
           array_agg(direction ORDER BY lemma,direction,sense_key) AS n_direction,
           array_agg(sense_key ORDER BY lemma,direction,sense_key) AS n_sense_key,
           array_agg(stability ORDER BY lemma,direction,sense_key) AS n_stability,
           array_agg(difficulty ORDER BY lemma,direction,sense_key) AS n_difficulty,
           array_agg(anchor_ms ORDER BY lemma,direction,sense_key) AS n_anchor_ms,
           array_agg(reviews ORDER BY lemma,direction,sense_key) AS n_reviews,
           array_agg(exposure ORDER BY lemma,direction,sense_key) AS n_exposure,
           array_agg(label ORDER BY lemma,direction,sense_key) AS n_label
    FROM lemma_sense_state
    WHERE user_id=c.user_id AND lang=c.lang
) n
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma,position) AS f_lemma,
           array_agg(surface ORDER BY lemma,position) AS f_surface,
           array_agg(source ORDER BY lemma,position) AS f_source,
           array_agg(at_ms ORDER BY lemma,position) AS f_at_ms
    FROM lemma_form
    WHERE user_id=c.user_id AND lang=c.lang
) f
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma,day) AS e_lemma,
           array_agg(day ORDER BY lemma,day) AS e_day
    FROM lemma_exposure_day
    WHERE user_id=c.user_id AND lang=c.lang
) e
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma,day) AS r_lemma,
           array_agg(day ORDER BY lemma,day) AS r_day
    FROM lemma_review_day
    WHERE user_id=c.user_id AND lang=c.lang
) r
CROSS JOIN LATERAL (
    SELECT array_agg(lemma ORDER BY lemma,scene_id) AS l_lemma,
           array_agg(scene_id ORDER BY lemma,scene_id) AS l_scene_id
    FROM lemma_scene_lapse
    WHERE user_id=c.user_id AND lang=c.lang
) l
WHERE c.user_id=$1 AND c.lang=$2 AND c.projection_version=$3
