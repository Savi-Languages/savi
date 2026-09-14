# Table: `subtitle_uploads`

> New here? See the [concepts primer](../README.md).

> User-uploaded subtitle files cached under their episode identity (SV-30 follow-up), so a simulation re-run never re-prompts for a file the user already provided — and never spends OpenSubtitles quota on it. Holds ONLY files the user handed us via [`POST /v2/media/parse-subtitles`](../cloud-api/post-media-parse-subtitles.md); OpenSubtitles downloads are deliberately never cached (SV-30 decision — key rotation is the quota mitigation).

- **Lives in:** cloud Postgres only (savi-cloud)
- **Defined in:** `crates/savi-cloud/migrations/0012_subtitle_uploads.sql`
- **Status:** active
- **Append-only / mutable:** **mutable** — a cache, replaced on re-upload of the same episode. Not an event stream; hard constraint #3 doesn't apply.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | TEXT | no | Owner. Part of the PK; every read/write is user-scoped. |
| `lang` | TEXT | no | Subtitle language, part of the identity — an `es` and a `ja` upload of the same episode coexist. |
| `tmdb_id` | BIGINT | no | The show, TMDB numbering (same axis as `show_simulations`). |
| `season_number` | INT | no | |
| `episode_number` | INT | no | |
| `file_name` | TEXT | yes | Echoed back as `subtitleFileName` on cache hits. |
| `content` | TEXT | no | The RAW file text (≤ 2 MB, validated to parse before insert). Raw by design: cache hits re-parse with the *current* analyzer, so lemmatization improvements propagate to old uploads. |
| `created_at_ms` | BIGINT | no | Server-stamped at (re-)upload. |

## Indexes

- `subtitle_uploads_pkey (user_id, lang, tmdb_id, season_number, episode_number)` — the composite identity IS the key; `ON CONFLICT … DO UPDATE` gives replace-on-re-upload.

## Semantics

- **Write path:** [`POST /v2/media/parse-subtitles`](../cloud-api/post-media-parse-subtitles.md) with `tmdbId` + `seasonNumber` present, AFTER the file validates — an unparseable file is never cached. Without the identity fields the parse is one-shot and nothing lands here (always true for a film — see the route doc).
- **Read path:** [`POST /v2/media/subtitles`](../cloud-api/post-media-subtitles.md) (TV arm) checks this table FIRST (after the analyzer check): a hit answers with `source: "upload"`, requires no OpenSubtitles key, and consumes no quota. A film query skips this table entirely (see the route doc).
- **Correcting a bad upload — replace, don't delete.** There is no delete endpoint; the fix is to upload the right file over it (the composite PK makes that a replace). The run list is where that happens: any episode whose payload came back with `source: "upload"` is labelled *your file (name)* and carries a **replace** control, and a run in which any episode came from a cached upload **pauses before simulating** so the files can be checked. That pause is load-bearing — the ordinary upload control is gated on a 404, and a cached file answers 200, so without it a wrong upload would feed every future simulation of the season with no way back (shipped broken in 0.37.0, fixed in 0.37.1).
- Deleting a simulation leaves the cache alone (re-runs are the point of it). Out-of-band removal is a `DELETE` in the SQL console.

## Related

- [`POST /v2/media/parse-subtitles`](../cloud-api/post-media-parse-subtitles.md) — writes
- [`POST /v2/media/subtitles`](../cloud-api/post-media-subtitles.md) — reads
- [`api_keys`](./api_keys.md) — the provider path a cache hit short-circuits
