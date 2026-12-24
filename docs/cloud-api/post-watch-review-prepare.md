# POST /v2/watch-review/prepare

Account JWT and background-review consent required. Accepts `{lines: SaveItem[], staged?: boolean}` with1–100 validated Japanese cues. Staged cues do not run until a complete content manifest commits. Returns `{analysisIds,status,contentVersioning:1}`. Deterministic IDs deduplicate replay; preparation alone never implies interest. See [pipeline contract](review-preparation.md).
