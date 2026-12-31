WITH shelf_rows AS NOT MATERIALIZED (
    SELECT id, shelf FROM watch_review
    WHERE user_id=$1 AND (shelf->'lineStartMs') IS NOT NULL
      AND shelf->>'uncommitted' IS DISTINCT FROM 'true'
    UNION ALL
    SELECT id, shelf FROM jsonb_to_recordset($2::text::jsonb) AS pending(id text, shelf jsonb)
    WHERE shelf->>'uncommitted' IS DISTINCT FROM 'true'
)
