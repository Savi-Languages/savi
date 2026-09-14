# Media Simulation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the simulator from seasons of television to films, so the watchlist can compare "13 episodes at 31 minutes" against "one film at 118 minutes".

**Architecture:** One table with a `media_type` discriminator and a nullable season; a media-type-neutral `/v2/media/*` API namespace with every `/v2/shows/*` route kept as a delegating alias; a `Media` nav section with `Shows` and `Movies` sub-tabs. savi-core is untouched — a film is a one-element `episodes` slice.

**Tech Stack:** Rust (axum, sqlx/Postgres), React + TypeScript, Tailwind v4, TMDB + OpenSubtitles.

**Spec:** `docs/superpowers/specs/2026-08-29-media-simulation-design.md`

## Global Constraints

- **Branch:** `sv-48`. Do not merge; the founder merges.
- **Version:** ships as `0.53.0` via `pnpm version:set 0.53.0`. Never hand-edit a component version. The asbplayer fork's `extension/wxt.config.ts` needs the same number by hand.
- **API + schema docs are not optional:** every route change updates its page under `docs/cloud-api/`, every table change updates `docs/database/`, **in the same commit** (CLAUDE.md).
- **Migrations re-run on every boot** — every statement must be idempotent (`IF NOT EXISTS`, or a `DO $$` guard). Never edit an existing migration file; add a new one.
- **`/v2` does not move.** This change is additive; `/v2/shows/*` keeps working.
- **Backward compatibility is a hard requirement:** shipped desktop builds call `/v2/shows/*` and must keep working untouched.
- **Fast test loop:** `cargo test -p savi-core`; `cargo test --workspace` needs `apps/desktop/dist` to exist.
- **Blackbox testing preferred** (CLAUDE.md).

---

### Task 1: Migration 0020 — media_type, nullable season, identity index

**Files:**
- Create: `crates/savi-cloud/migrations/0020_media_simulations.sql`
- Test: `crates/savi-cloud/tests/postgres.rs`

**Interfaces:**
- Consumes: nothing.
- Produces: `show_simulations.media_type TEXT NOT NULL DEFAULT 'tv'`; `show_simulations.season_number INT NULL`; unique index `show_simulations_identity_idx` over `(user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed)`.

- [ ] **Step 1: Read the constraint this replaces**

Read `crates/savi-cloud/migrations/0010_simulation_glossing_identity.sql` in full. It drops a server-named constraint by matching its column set, then adds `show_simulations_identity_key`. Task 1 replaces that constraint with an *index*, and must drop it the same defensive way.

- [ ] **Step 2: Write the migration**

Create `crates/savi-cloud/migrations/0020_media_simulations.sql`:

```sql
-- SV-48: films join the watchlist.
--
-- A movie has no season, so `season_number` becomes nullable and a
-- `media_type` discriminator joins the identity. Everything simulated before
-- this migration was a series, which is exactly what DEFAULT 'tv' backfills.
--
-- The identity becomes a unique INDEX rather than a constraint, and this is
-- the whole point of the migration: NULL never compares equal to NULL in a
-- UNIQUE constraint, so two runs of the same film would BOTH insert instead
-- of the second replacing the first — silently breaking the replace-on-rerun
-- semantics 0010 established. COALESCE(season_number, -1) restores them.

ALTER TABLE show_simulations
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'tv';

ALTER TABLE show_simulations
  ALTER COLUMN season_number DROP NOT NULL;

DO $$
BEGIN
  -- 0010's constraint covered (lang, season_number, tmdb_id, user_id,
  -- watch_glossed). It cannot express the COALESCE, so it goes.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'show_simulations'::regclass
      AND conname = 'show_simulations_identity_key'
  ) THEN
    ALTER TABLE show_simulations DROP CONSTRAINT show_simulations_identity_key;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS show_simulations_identity_idx
  ON show_simulations
     (user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed);
```

- [ ] **Step 3: Write the failing test**

Read `crates/savi-cloud/tests/postgres.rs` first for its `DATABASE_URL`-gated skip pattern — these tests must skip, not fail, when the env var is unset. Add, following that pattern:

```rust
#[tokio::test]
async fn migration_0020_backfills_tv_and_keys_movies_without_a_season() {
    let Some(store) = pg_store().await else { return };  // skips when DATABASE_URL unset

    // A row written as a series reads back as 'tv'.
    let tv = sim_row("tv-id", Some(1), "tv");
    store.simulation_put(USER, tv.clone(), &[], &[]).await.unwrap();
    let got = store.simulation_get(USER, "tv-id").await.unwrap().unwrap();
    assert_eq!(got.0.media_type, "tv");
    assert_eq!(got.0.season_number, Some(1));

    // Two runs of the same FILM collapse to one row — the COALESCE index.
    let m1 = sim_row("movie-1", None, "movie");
    let m2 = sim_row("movie-2", None, "movie");   // same user/lang/tmdb/glossed
    store.simulation_put(USER, m1, &[], &[]).await.unwrap();
    store.simulation_put(USER, m2, &[], &[]).await.unwrap();
    let all = store.simulation_list(USER, LANG).await.unwrap();
    let films: Vec<_> = all.iter().filter(|r| r.media_type == "movie").collect();
    assert_eq!(films.len(), 1, "re-running a film must REPLACE, not duplicate");
    assert_eq!(films[0].id, "movie-2");

    // A film and a series sharing a tmdb_id do NOT collide.
    let same_id_tv = sim_row("tv-same", Some(1), "tv");
    store.simulation_put(USER, same_id_tv, &[], &[]).await.unwrap();
    let all = store.simulation_list(USER, LANG).await.unwrap();
    assert_eq!(all.len(), 2, "media_type is part of the identity");
}
```

`sim_row(id, season, media_type)` is a local helper returning a `ShowSimulationRow` with a fixed `tmdb_id`, `lang`, and `watch_glossed`. Write it beside the test.

- [ ] **Step 4: Run the test to verify it fails**

Run: `DATABASE_URL=<dev-db> cargo test -p savi-cloud --features postgres migration_0020 -- --nocapture`
Expected: FAIL to compile — `ShowSimulationRow` has no `media_type` field and `season_number` is `i32`, not `Option<i32>`. That is Task 2's job; this failure is the handoff.

- [ ] **Step 5: Commit the migration**

```bash
git add crates/savi-cloud/migrations/0020_media_simulations.sql crates/savi-cloud/tests/postgres.rs
git commit -m "SV-48: migration 0020 — media_type, nullable season, identity index"
```

---

### Task 2: Store layer — media_type on the row, Option<i32> season

**Files:**
- Modify: `crates/savi-cloud/src/store.rs:309-335` (`ShowSimulationRow`), the `Store` trait's `simulation_put`/`simulation_get`/`simulation_list`, the Postgres impl (~`1131-1200`), the in-memory impl (~`2993-3180`)
- Test: `crates/savi-cloud/src/store.rs` tests module (~`3381`)
- Docs: `docs/database/show-simulations.md`

**Interfaces:**
- Consumes: Task 1's columns.
- Produces: `ShowSimulationRow { media_type: String, season_number: Option<i32>, .. }` — every other field unchanged.

- [ ] **Step 1: Read the three implementations**

Read `store.rs:309-335`, `store.rs:1131-1200`, and `store.rs:2993-3180`. Note the exact `INSERT ... ON CONFLICT` target in the Postgres `simulation_put` and the key the in-memory impl uses for replacement — both encode the identity and both must change to match the new index.

- [ ] **Step 2: Write the failing test**

Add to the store tests module, beside `simulation_put_replaces_the_same_show_season`:

```rust
#[tokio::test]
async fn simulation_put_replaces_the_same_movie() {
    let store = MemoryStore::default();
    let first = movie_row("a");
    let second = movie_row("b");   // same user/lang/tmdb/media_type, no season
    store.simulation_put("u", first, &[], &[]).await.unwrap();
    store.simulation_put("u", second, &[], &[]).await.unwrap();
    let rows = store.simulation_list("u", "es").await.unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "b");
    assert_eq!(rows[0].season_number, None);
}

#[tokio::test]
async fn a_film_and_a_series_with_one_tmdb_id_are_two_rows() {
    let store = MemoryStore::default();
    store.simulation_put("u", movie_row("m"), &[], &[]).await.unwrap();
    store.simulation_put("u", tv_row("t", 1), &[], &[]).await.unwrap();
    assert_eq!(store.simulation_list("u", "es").await.unwrap().len(), 2);
}
```

- [ ] **Step 3: Run to verify it fails**

Run: `cargo test -p savi-cloud simulation_put_replaces_the_same_movie`
Expected: FAIL to compile — no `media_type` field.

- [ ] **Step 4: Change the row struct**

In `store.rs:309-335`:

```rust
    pub tmdb_id: i64,
    /// `"tv"` or `"movie"` (SV-48). Part of the identity: a film and a series
    /// can share a TMDB id.
    pub media_type: String,
    /// `None` for a film, which has no season.
    pub season_number: Option<i32>,
```

- [ ] **Step 5: Update the Postgres impl**

Add `media_type` to the `INSERT` column list, bind `row.season_number` as `Option<i32>`, and change the `ON CONFLICT` target to name the new index:

```sql
ON CONFLICT (user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed)
DO UPDATE SET ...
```

Add `media_type` and the nullable season to every `SELECT` and to the row mapping in `simulation_get` / `simulation_list`.

- [ ] **Step 6: Update the in-memory impl**

Change its replacement key to the same tuple, with `season_number.unwrap_or(-1)` standing in for the `COALESCE`, so the two stores agree.

- [ ] **Step 7: Run the tests**

Run: `cargo test -p savi-cloud store::`
Expected: PASS, including the pre-existing `simulation_put_replaces_the_same_show_season`.

- [ ] **Step 8: Update the schema doc and commit**

Update `docs/database/show-simulations.md` with the new column, the nullable season, and the identity index (explaining the `COALESCE`). Then:

```bash
git add crates/savi-cloud/src/store.rs docs/database/show-simulations.md
git commit -m "SV-48: store carries media_type and an optional season"
```

---

### Task 3: TMDB provider — movie search and detail

**Files:**
- Modify: `crates/savi-cloud/src/shows.rs:76-140` (trait + `UreqShowMeta` + `ShowMetaState`), `169-215` (parsers)
- Test: `crates/savi-cloud/tests/simulate.rs` (its fake provider)

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```rust
  pub struct MovieDetail {
      pub tmdb_id: i64,
      pub title: String,
      pub year: Option<i32>,
      pub poster_path: Option<String>,
      pub rating: Option<f64>,
      pub genres: Vec<String>,
      pub runtime_minutes: Option<f64>,
  }
  pub trait MediaMetaProvider: Send + Sync {
      fn search_tv(&self, token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError>;
      fn search_movie(&self, token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError>;
      fn show_detail(&self, token: &str, tmdb_id: i64) -> Result<ShowDetail, MetaError>;
      fn movie_detail(&self, token: &str, tmdb_id: i64) -> Result<MovieDetail, MetaError>;
      fn season(&self, token: &str, tmdb_id: i64, season_number: i32) -> Result<Vec<EpisodeMeta>, MetaError>;
  }
  ```
  plus `MediaMetaState::search_movie` / `MediaMetaState::movie_detail` forwarding methods.

  **Renames** (the spec calls for these; they are mechanical): `ShowMetaProvider` →
  `MediaMetaProvider`, `ShowMetaState` → `MediaMetaState`, `UreqShowMeta` →
  `UreqMediaMeta`, and the `AppState` field `shows` → `media`.

- [ ] **Step 1: Write the failing test**

In `crates/savi-cloud/tests/simulate.rs`, extend the fake provider with movie arms and add:

```rust
#[tokio::test]
async fn movie_search_and_detail_are_served() {
    let app = app_with_meta();
    let (status, body) = send(&app, req("GET", "/v2/media/search?q=pan&type=movie", "leon", None)).await;
    assert_eq!(status, 200);
    assert_eq!(body["results"][0]["title"], "Pan's Labyrinth");

    let (status, body) = send(&app, req("GET", "/v2/media/movie/1417", "leon", None)).await;
    assert_eq!(status, 200);
    assert_eq!(body["runtimeMinutes"], 118.0);
    assert_eq!(body["title"], "Pan's Labyrinth");
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p savi-cloud movie_search_and_detail`
Expected: FAIL — the route does not exist (404) and the trait has no movie methods.

- [ ] **Step 3: Rename the trait, then add `MovieDetail` and widen it**

Do the four renames listed under **Interfaces** first, as one mechanical pass
(`rg 'ShowMetaProvider|ShowMetaState|UreqShowMeta' crates/savi-cloud/src`, plus
the `AppState.shows` field), and compile before touching behaviour — a rename
that fails to build is much easier to read on its own than tangled with new
code.

Then add the struct beside `ShowDetail` (`shows.rs:50-59`) and the two methods to `MediaMetaProvider`. TMDB's `/movie/{id}` carries `runtime` (minutes, integer, sometimes null) and `release_date`; `/search/movie` carries neither runtime nor genre names, which is why detail is a separate call — mirror how `show_detail` already exists for exactly that reason.

- [ ] **Step 4: Implement on `UreqShowMeta`**

```rust
    fn search_movie(&self, token: &str, query: &str) -> Result<Vec<ShowHit>, MetaError> {
        let url = format!(
            "{TMDB_BASE}/search/movie?query={}&include_adult=false&page=1",
            urlencode(query)
        );
        Ok(parse_movie_search(&tmdb_get(token, &url)?))
    }

    fn movie_detail(&self, token: &str, tmdb_id: i64) -> Result<MovieDetail, MetaError> {
        let body = tmdb_get(token, &format!("{TMDB_BASE}/movie/{tmdb_id}"))?;
        parse_movie_detail(&body).ok_or(MetaError::NotFound)
    }
```

Write `parse_movie_search` and `parse_movie_detail` beside the existing `parse_search` / `parse_detail`, mirroring their shape. The field differences from TV: `title` not `name`, `release_date` not `first_air_date`, and `runtime` (an integer count of minutes) instead of a season list.

- [ ] **Step 5: Run the test**

Run: `cargo test -p savi-cloud movie_search_and_detail`
Expected: still FAIL on the missing route — that is Task 5. Confirm the failure has moved from "no such method" to "404", proving the provider layer is done.

- [ ] **Step 6: Commit**

```bash
git add crates/savi-cloud/src/shows.rs crates/savi-cloud/tests/simulate.rs
git commit -m "SV-48: TMDB provider gains movie search and detail"
```

---

### Task 4: Subtitles — a query that can be a film

**Files:**
- Modify: `crates/savi-cloud/src/opensubs.rs:27-34` (`EpisodeQuery`) and its `fetch` call sites
- Modify: `crates/savi-cloud/src/shows.rs` subtitle handler
- Test: `crates/savi-cloud/tests/simulate.rs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  ```rust
  pub enum SubtitleQuery {
      Episode { lang: String, tmdb_id: i64, season_number: i32, episode_number: i32 },
      Movie   { lang: String, tmdb_id: i64 },
  }
  impl SubtitleQuery { pub fn lang(&self) -> &str; }
  ```

- [ ] **Step 1: Write the failing test**

```rust
#[tokio::test]
async fn a_film_fetches_subtitles_without_a_season() {
    let app = app_with_meta();
    let body = serde_json::json!({
        "lang": "es", "mediaType": "movie", "tmdbId": 1417
    });
    let (status, res) = send(&app, req("POST", "/v2/media/subtitles", "leon", Some(body))).await;
    assert_eq!(status, 200);
    assert!(res["tokenCount"].as_u64().unwrap() > 0);
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p savi-cloud a_film_fetches_subtitles`
Expected: FAIL — route absent.

- [ ] **Step 3: Replace `EpisodeQuery` with `SubtitleQuery`**

Rename the struct to the enum above. In the OpenSubtitles request builder, the `Movie` arm sends `tmdb_id` and `languages` **only** — no `season_number` or `episode_number` parameters at all, rather than zeros, which OpenSubtitles would treat as a real filter and match nothing.

- [ ] **Step 4: Update every call site**

`rg 'EpisodeQuery' crates/savi-cloud/src` and convert each to the `Episode` arm.

- [ ] **Step 5: Run the crate's tests**

Run: `cargo test -p savi-cloud`
Expected: everything compiles; the new test still fails on the missing route (Task 5).

- [ ] **Step 6: Commit**

```bash
git add crates/savi-cloud/src/opensubs.rs crates/savi-cloud/src/shows.rs crates/savi-cloud/tests/simulate.rs
git commit -m "SV-48: subtitle lookup can name a film instead of an episode"
```

---

### Task 5: `/v2/media/*` routes and `/v2/shows/*` aliases

**Files:**
- Modify: `crates/savi-cloud/src/lib.rs:146-165` (routes)
- Modify: `crates/savi-cloud/src/shows.rs` — `SimulateShowBody` (`760-780`), `SimulationSummary` (`799-825`), `post_simulate` (`955+`), search/season/subtitle handlers
- Test: `crates/savi-cloud/tests/simulate.rs`
- Docs: `docs/cloud-api/`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: the eight `/v2/media/*` routes and six `/v2/shows/*` aliases from the spec's table; `SimulateShowBody { media_type: String (default "tv"), season_number: Option<i32>, .. }`; `SimulationSummary { media_type: String, season_number: Option<i32>, .. }`.

- [ ] **Step 1: Write the failing tests**

```rust
#[tokio::test]
async fn a_movie_simulation_persists_and_is_served() {
    let app = app_with_meta();
    let mut body = simulate_body(0.0);
    body["mediaType"] = "movie".into();
    body["episodes"] = serde_json::json!([{
        "episodeNumber": 1, "runtimeMinutes": 118.0,
        "tokenCount": 9000, "speakingMs": 4_000_000, "lemmaCounts": lemma_counts()
    }]);
    body.as_object_mut().unwrap().remove("seasonNumber");

    let (status, detail) = send(&app, req("POST", "/v2/media/simulate", "leon", Some(body))).await;
    assert_eq!(status, 200);
    assert_eq!(detail["mediaType"], "movie");
    assert!(detail["seasonNumber"].is_null());
    assert_eq!(detail["episodeCount"], 1);

    let (status, list) = send(&app, req("GET", "/v2/media/simulations?lang=es", "leon", None)).await;
    assert_eq!(status, 200);
    assert_eq!(list["simulations"][0]["mediaType"], "movie");
}

#[tokio::test]
async fn the_legacy_shows_routes_still_behave_exactly_as_before() {
    let app = app_with_meta();
    let (status, detail) =
        send(&app, req("POST", "/v2/shows/simulate", "leon", Some(simulate_body(0.0)))).await;
    assert_eq!(status, 200);
    assert_eq!(detail["mediaType"], "tv", "the alias must default the media type");
    assert_eq!(detail["seasonNumber"], 1);
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p savi-cloud a_movie_simulation_persists the_legacy_shows_routes`
Expected: FAIL — `/v2/media/*` 404s.

- [ ] **Step 3: Widen the DTOs**

```rust
    #[serde(default = "default_media_type")]
    media_type: String,
    #[serde(default)]
    season_number: Option<i32>,
```

with `fn default_media_type() -> String { "tv".to_string() }`, mirroring the existing `default_true`. Add `media_type` and the optional `season_number` to `SimulationSummary` too.

- [ ] **Step 4: Validate the pairing in `post_simulate`**

Immediately after the existing `title.is_empty()` check, add:

```rust
    match body.media_type.as_str() {
        "tv" => {
            if body.season_number.is_none() {
                return Err(ApiError::bad_request("seasonNumber is required for a series"));
            }
        }
        "movie" => {
            if body.episodes.len() != 1 {
                return Err(ApiError::bad_request("a movie simulates exactly one episode"));
            }
        }
        other => {
            return Err(ApiError::bad_request(format!("unknown mediaType {other:?}")));
        }
    }
```

Then pass `media_type` and `season_number` straight into `ShowSimulationRow`.

- [ ] **Step 5: Register the routes**

In `lib.rs`, add the `/v2/media/*` routes and rewrite the `/v2/shows/*` ones as delegating handlers. Keep `DefaultBodyLimit::max(shows::SIMULATE_BODY_LIMIT)` on **both** simulate routes and `PARSE_BODY_LIMIT` on both parse routes — a missing limit layer on the alias is a silent 413 for old clients.

- [ ] **Step 6: Run the tests**

Run: `cargo test -p savi-cloud`
Expected: PASS, all of it — including Tasks 3 and 4's tests, which now find their routes.

- [ ] **Step 7: Update the API docs and commit**

Add/refresh the pages under `docs/cloud-api/` for every route in the spec's table, including the legacy alias mapping. Then:

```bash
git add crates/savi-cloud docs/cloud-api
git commit -m "SV-48: /v2/media/* namespace, with /v2/shows/* kept as aliases"
```

---

### Task 6: Confirm savi-core needs no change

**Files:**
- Test: `crates/savi-core/tests/movie_shape.rs` (create)

**Interfaces:**
- Consumes: `savi_core::simulate::{simulate_show, EpisodeCorpus, SimParams}`.
- Produces: nothing — this task exists to turn a spec assumption into a verified fact.

- [ ] **Step 1: Write the test**

```rust
//! SV-48: a film is a one-element `episodes` slice. The spec claims nothing in
//! `simulate_show` is TV-shaped; this is that claim, executed.

#[test]
fn a_single_long_episode_spreads_over_days_and_reports_per_minute_metrics() {
    let deck = small_deck();
    let film = vec![EpisodeCorpus {
        episode_number: 1,
        runtime_minutes: 118.0,
        token_count: 9_000,
        speaking_ms: 4_000_000,
        lemma_counts: spanish_counts(),
    }];
    let params = SimParams {
        reviews_per_day: 20.0,
        view_minutes_per_day: 60.0,   // 118 min at 60/day = 2 days of watching
        watch_glossed: true,
        gloss_threshold: 0.8,
        now_ms: EPOCH,
        seed: 7,
    };
    let out = simulate_show(&deck, "es", &film, &params, |_| false);

    assert_eq!(out.sim_days, 2, "a 118-minute film at 60 min/day spans two days");
    assert!(out.total_runtime_minutes == 118.0);
    assert!(out.words_per_minute > 0.0);
    assert!(out.known_ratio > 0.0 && out.known_ratio <= 1.0);
}
```

- [ ] **Step 2: Run it**

Run: `cargo test -p savi-core --test movie_shape -- --nocapture`
Expected: PASS with no library change. **If it fails, stop** — the spec's "savi-core is untouched" claim is wrong and the plan needs revising before going further.

- [ ] **Step 3: Commit**

```bash
git add crates/savi-core/tests/movie_shape.rs
git commit -m "SV-48: verify a film needs no savi-core change"
```

---

### Task 7: UI navigation — a Media section with two sub-tabs

**Files:**
- Modify: `packages/ui/src/lib/navigation.ts:18-45`
- Modify: `packages/ui/src/views/AppShell.tsx:49` (nav icon case)
- Modify: `packages/ui/src/App.tsx:11,94`
- Rename: `packages/ui/src/views/ShowsPage.tsx` → `MediaPage.tsx`
- Test: `packages/ui/src/lib/navigation.test.ts` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `PageId` includes `"media"` (not `"shows"`); `export type MediaTab = "shows" | "movies"`; `{ page: "media"; tab?: MediaTab }`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { PAGES, PAGE_LABELS, type Route } from "./navigation";

describe("media navigation", () => {
  it("replaces the shows destination with media", () => {
    expect(PAGES).toContain("media");
    expect(PAGES).not.toContain("shows");
    expect(PAGE_LABELS.media).toBe("Media");
  });

  it("carries a sub-tab, defaulting to shows when absent", () => {
    const route: Route = { page: "media", tab: "movies" };
    expect(route.tab).toBe("movies");
    const bare: Route = { page: "media" };
    expect(bare.tab ?? "shows").toBe("shows");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @savi/ui exec vitest run src/lib/navigation.test.ts`
Expected: FAIL — `"media"` is not in `PAGES`.

- [ ] **Step 3: Make the change**

In `navigation.ts`: `PageId` becomes `"relisten" | "review" | "media" | "stats" | "settings"`; add `export type MediaTab = "shows" | "movies";`; replace `| { page: "shows" }` with `| { page: "media"; tab?: MediaTab }`; update `PAGES` and `PAGE_LABELS` (`media: "Media"`). Mirror the `StatsTab` lines directly above — they are the precedent.

- [ ] **Step 4: Follow the rename through**

`rg '"shows"' packages/ui/src` and update `AppShell.tsx`'s icon `case`, `App.tsx`'s import and `route.page === "media"` branch, and any `navigate({ page: "shows" })` call sites. Rename the file `ShowsPage.tsx` → `MediaPage.tsx` with `git mv` and rename the component.

There is **no route persistence and no URL sync** (`navigation.ts` is an in-memory `useSyncExternalStore`), so nothing needs migrating — but confirm with `rg 'localStorage' packages/ui/src/lib/navigation.ts` returning nothing before relying on it.

- [ ] **Step 5: Add the sub-tabs to `MediaPage`**

Render a two-tab control above the existing watchlist, driven by `route.tab ?? "shows"`, and filter the simulations by `mediaType` for the active tab. The sort/filter controls and `SimulationRow` are shared by both tabs unchanged.

- [ ] **Step 6: Run the UI tests and typecheck**

Run: `pnpm --filter @savi/ui exec vitest run` and `pnpm --filter @savi/ui exec tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add packages/ui apps
git commit -m "SV-48: Media section with Shows and Movies sub-tabs"
```

---

### Task 8: UI — the movie path through AddSimulationFlow

**Files:**
- Modify: `packages/ui/src/lib/api.ts:456-510`
- Modify: `packages/ui/src/lib/types.ts` (`ShowSimulationSummary`)
- Modify: `packages/ui/src/views/AddSimulationFlow.tsx`
- Test: `packages/ui/src/views/AddSimulationFlow.test.ts` (create)

**Interfaces:**
- Consumes: Task 5's routes, Task 7's `MediaTab`.
- Produces: `api.mediaSearch(query, type)`, `api.movieDetail(tmdbId)`, `api.simulateMedia(body)`; `AddSimulationFlow` takes `mediaType: "tv" | "movie"`.

- [ ] **Step 1: Write the failing test**

```ts
it("a film goes straight from search to setup, with no season step", async () => {
  const flow = renderFlow({ mediaType: "movie" });
  await flow.search("pan's labyrinth");
  await flow.pick({ tmdbId: 1417, title: "Pan's Labyrinth" });
  expect(flow.phase()).toBe("setup");
  expect(flow.queryByTestId("season-picker")).toBeNull();
  expect(flow.queryByTestId("episode-list")).toBeNull();
});

it("a series still stops at the season picker", async () => {
  const flow = renderFlow({ mediaType: "tv" });
  await flow.search("go! live your way");
  await flow.pick({ tmdbId: 90953, title: "Go! Live Your Way" });
  expect(flow.getByTestId("season-picker")).toBeTruthy();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @savi/ui exec vitest run src/views/AddSimulationFlow.test.ts`
Expected: FAIL — the component takes no `mediaType`.

- [ ] **Step 3: Point the client at `/v2/media/*`**

Update the methods at `api.ts:456-510` to the new paths and add `mediaSearch` / `movieDetail`. Add `mediaType: "tv" | "movie"` and `seasonNumber: number | null` to `ShowSimulationSummary` in `types.ts`, keeping `packages/shared` in sync with the serde output (camelCase) as CLAUDE.md requires.

- [ ] **Step 4: Branch the flow**

Give `AddSimulationFlow` a `mediaType` prop. When it is `"movie"`: picking a hit calls `api.movieDetail`, sets a single synthetic episode (`episodeNumber: 1`, runtime from TMDB with the same editable fallback the season path uses for missing runtimes), and moves straight to `"setup"`. The `useEffect` that fires the simulation calls `api.simulateMedia` (the
renamed `simulateShow`), posting `mediaType` and omitting `seasonNumber`. Render neither the season picker nor `EpisodeList` on that path.

- [ ] **Step 5: Run the tests**

Run: `pnpm --filter @savi/ui exec vitest run && pnpm --filter @savi/ui exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Verify it visually**

Run the app against a local cloud (`pnpm dev:local:web`), simulate one film and one season, and confirm both land on the right sub-tab with a sane runtime and gain-per-hour. CLAUDE.md asks for visual verification on integration work; take a screenshot of each tab.

- [ ] **Step 7: Commit**

```bash
git add packages/ui packages/shared
git commit -m "SV-48: simulate a film from the Movies tab"
```

---

### Task 9: Version bump and final verification

**Files:**
- Modify: every version file, via `pnpm version:set 0.53.0`

- [ ] **Step 1: Bump**

Run: `pnpm version:set 0.53.0 && pnpm version:check`
Expected: `all components at 0.53.0`.

- [ ] **Step 2: Full test sweep**

```bash
pnpm test:scripts
cargo test -p savi-core
cargo test -p savi-daemon
cargo test -p savi-cloud
pnpm --filter @savi/ui exec vitest run
```
Expected: all green. Leave `DATABASE_URL` unset so the live-DB tests skip as they do on CI.

- [ ] **Step 3: Confirm the perf guard still holds**

Run: `cargo test --release -p savi-core --test simulate_scale -- --ignored --nocapture`
Expected: well under 60s (~19s), proving the media work did not reintroduce SV-48's regression.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "SV-48: bump to 0.53.0"
git push
```

- [ ] **Step 5: Hand back**

Tell the founder: the asbplayer fork's `extension/wxt.config.ts` needs `0.53.0` by hand, and merging with no `v0.53.0` tag is what ships the desktop bundles.
