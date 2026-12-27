# Media simulation: movies alongside shows

> **Design decision at the time.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../../README.md#which-docs-to-use)

**Status:** approved 2026-08-29 · **Issue:** SV-48 · **Branch:** `sv-48`

## Why

The simulator answers one question — *is this worth my watching time?* — and
today it can only be asked about a season of television. Films are a large
part of what an adult learner actually watches, and "13 episodes at 31 minutes"
versus "one film at 118 minutes" is exactly the comparison the watchlist's
gain-per-hour column exists to make. Restricting it to series makes the
watchlist answer half the question.

This rides on the `sv-48` branch alongside the SV-48 performance fix. That is
a deliberate exception to one-feature-one-branch, made by the founder; the two
commits stay separable.

## Scope

In: TMDB movie search and detail, movie subtitle fetch, movie simulation
persisted into the same watchlist, a `Media` nav section with `Shows` and
`Movies` sub-tabs, and a `/v2/media/*` API namespace with the `/v2/shows/*`
routes kept alive as delegating aliases.

Out: multi-film franchises as a unit, movie-specific learning heuristics,
and removal of the legacy `/v2/shows/*` routes (a later change, once shipped
desktop builds are all ≥ 0.53).

## 1. Data model

`show_simulations` gains a media type and lets the season go absent.

```sql
ALTER TABLE show_simulations
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'tv';
ALTER TABLE show_simulations
  ALTER COLUMN season_number DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS show_simulations_identity_idx
  ON show_simulations
     (user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed);
```

`DEFAULT 'tv'` backfills every existing row, which is the intended reading:
everything simulated before this change was a series.

**The identity becomes a unique INDEX, not a constraint.** A movie has no
season, and `NULL` never compares equal to `NULL` in a `UNIQUE` constraint —
so two runs of the same film would both insert instead of the second replacing
the first, silently breaking the re-run semantics 0010 established.
`COALESCE(season_number, -1)` restores them. The old
`show_simulations_identity_key` is dropped in the same idempotent `DO $$`
block 0010 uses, for the same reason 0010 needed it: `migrate` tracks applied
migrations in a `schema_migrations` ledger and runs each file exactly once
(behind a `pg_advisory_lock` so concurrent Cloud Run instances don't race the
same DDL), but a database that predates the ledger has an empty table and so
replays every migration once — idempotent `DO $$` guards are what makes that
replay, and any future re-application by hand, safe rather than a hard
failure on the second `ADD COLUMN`/`DROP CONSTRAINT`.

`episode_count` stays `NOT NULL` and is `1` for a film.

**The table keeps its name.** Renaming a live table is real risk for a
cosmetic gain; `media_type` carries the meaning. Revisit only if the name
starts actively misleading someone reading the schema.

Migration file: `crates/savi-cloud/migrations/0020_media_simulations.sql`.

## 2. API

A media-type-neutral namespace, with every existing route preserved.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v2/media/search?q=&type=tv\|movie` | `type` required |
| GET | `/v2/media/tv/{tmdb_id}/season/{n}` | unchanged shape |
| GET | `/v2/media/movie/{tmdb_id}` | title, runtime, genres, rating, poster |
| POST | `/v2/media/subtitles` | tv: `tmdbId`+`season`+`episode`; movie: `tmdbId` |
| POST | `/v2/media/parse-subtitles` | unchanged |
| POST | `/v2/media/simulate` | body gains `mediaType`; `seasonNumber` optional |
| GET | `/v2/media/simulations` | rows gain `mediaType` |
| GET/DELETE | `/v2/media/simulations/{id}` | unchanged |

Every `/v2/shows/*` route stays, as a thin handler that delegates to its
`/v2/media/*` equivalent with `mediaType: "tv"`:

| legacy | delegates to |
| --- | --- |
| `GET /v2/shows/search` | `GET /v2/media/search?type=tv` |
| `GET /v2/shows/{id}/season/{n}` | `GET /v2/media/tv/{id}/season/{n}` |
| `POST /v2/shows/episode-subtitles` | `POST /v2/media/subtitles` (Episode arm) |
| `POST /v2/shows/parse-subtitles` | `POST /v2/media/parse-subtitles` |
| `POST /v2/shows/simulate` | `POST /v2/media/simulate` (`mediaType: "tv"`) |
| `GET /v2/shows/simulations[/{id}]` | `GET /v2/media/simulations[/{id}]` |

Note the rename in the subtitle route: `episode-subtitles` becomes
`subtitles`, because it now serves films too. Shipped desktop builds keep
working untouched; the aliases are removed in a later change once 0.53 is the
floor. `/v2` itself does not move — this is additive, not a breaking contract
change.

Doc pages under `docs/cloud-api/` are added or updated **in the same commit**
as the route change, per CLAUDE.md.

## 3. Backend

`ShowMeta` becomes `MediaMeta`, gaining `movie_detail` and taking a media type
on `search`; TMDB supplies both through `/search/movie` and `/movie/{id}`
(which carries `runtime`, absent from the search payload). The existing
`PosterState` split is untouched.

`EpisodeQuery` becomes an enum:

```rust
pub enum SubtitleQuery {
    Episode { lang: String, tmdb_id: i64, season_number: i32, episode_number: i32 },
    Movie   { lang: String, tmdb_id: i64 },
}
```

OpenSubtitles accepts a bare `tmdb_id` for films, so the movie arm drops the
season/episode parameters rather than faking them.

`post_simulate` builds a single `EpisodeCorpus` for a film — `episode_number: 1`,
`runtime_minutes` from TMDB — and stores `media_type: "movie"`,
`season_number: NULL`, `episode_count: 1`.

## 4. savi-core

**No change.** A film is a one-element `episodes` slice. `watch_days` already
splits by `view_minutes_per_day`, so a 118-minute film at 60 min/day is two
simulated days, and every downstream quantity (`known_ratio`, `gain_per_hour`,
`words_per_minute`) is already computed per-minute rather than per-episode.
Nothing in `simulate_show` is TV-shaped. Confirming this is a task in the plan,
not an assumption.

## 5. UI

`navigation.ts`: `PageId` `"shows"` becomes `"media"`, `PAGE_LABELS.media` is
`"Media"`, and the route gains a sub-tab:

```ts
export type MediaTab = "shows" | "movies";
| { page: "media"; tab?: MediaTab }
```

This mirrors the `{ page: "stats"; tab?: StatsTab }` precedent already in that
file. Routes live in an in-memory `useSyncExternalStore` with **no persistence
and no URL sync**, so the rename migrates nothing — verified, not assumed.

`ShowsPage` becomes `MediaPage`, hosting the two sub-tabs and filtering the
watchlist by `mediaType`. `AddSimulationFlow` takes a `mediaType` prop; the
movie path runs `search → setup` with no season picker and never renders
`EpisodeList`. The setup step's shared controls (reviews/day, view minutes/day,
glossing) are unchanged for both.

## 6. Testing

Blackbox, per CLAUDE.md.

- **Cloud:** a movie simulation persists and is served; re-running one replaces
  the previous row rather than duplicating it (the `COALESCE` index doing its
  job); a film and a series sharing a `tmdb_id` do not collide; a legacy
  `/v2/shows/*` call still behaves exactly as before.
- **Migration:** rows written before 0020 read back as `media_type = 'tv'`.
- **UI:** sub-tab routing; the movie flow reaching setup without a season step;
  the watchlist filtering correctly per tab.

## 7. Versioning

The performance fix and media simulation ship together as **`0.53.0`** — one
release, one merge. An earlier draft of this plan gave them separate versions
(0.53.0 for the fix, 0.54.0 for the feature), but they land on one branch and
0.53.0 was never tagged or released, so the split described a release that
never existed; `0.54.0` is reserved for the PR merging on top of this one.

This is why the alias-removal floor above is **≥ 0.53**: 0.53.0 is the first
shipped build whose clients call `/v2/media/*`, so it is the first that no
longer needs the `/v2/shows/*` aliases.

The asbplayer fork's `extension/wxt.config.ts` needs the same number by hand;
`set-version.mjs` cannot reach it.

## Risks

**Two API surfaces.** `/v2/shows/*` and `/v2/media/*` both live until desktop
clients catch up. The aliases are one-line delegations, so drift is bounded,
but they are real code that needs deleting later — tracked as its own issue
rather than left to memory.

**The identity index is the sharp edge.** If the `COALESCE` is wrong or the old
constraint is not dropped, the failure is silent: duplicate watchlist rows for
the same film, or a re-run that fails to replace. This is the one place worth a
Postgres-backed test rather than only the in-memory store.
