# Gloss Cold-Fold Cancellation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop `POST /v2/gloss` from failing forever after a cloud restart, by making the Level-2 fold survive a client that gives up, and by warming it before the first subtitle line needs it.

**Architecture:** `routes::projections()` keeps its cheap cache-hit fast path but moves the expensive build into a `tokio::spawn`, so dropping the request future no longer discards ~20 s of shared work. A new `POST /v2/words/{lang}/warm` triggers that build, and the extension fires it once per video bind.

**Tech Stack:** Rust / axum / tokio (`crates/savi-cloud`), TypeScript / WXT / `webextension-polyfill` (the `asbplayer` fork).

## Global Constraints

- **Two repos, one branch name.** `savi` work lands in the `savi-gloss-cold-fold` worktree; extension work lands in the `asbplayer-gloss-cold-fold` worktree. Both are on `fix/gloss-cold-fold-cancellation`.
- **Both branches currently track `origin/main`.** Before the first push in each repo, run `git push -u origin fix/gloss-cold-fold-cancellation` — a bare `git push` would otherwise target `main`.
- **Never merge.** Commit only. The user handles all merging.
- **API docs in the same commit as the route.** A new endpoint requires `docs/cloud-api/post-words-lang-warm.md`, per `docs/README.md`'s one-file-per-endpoint convention.
- **Version:** patch bump `0.44.10 → 0.44.11` via `pnpm version:set 0.44.11`. Never hand-edit an individual component's version. The fork's `extension/wxt.config.ts` (`const version = '…'`) is the one manual step the fan-out script cannot reach.
- **Rust test loop:** `cargo test -p savi-cloud` (NOT `--workspace`, which needs `apps/desktop/dist`).
- **Serde wire format:** camelCase via `#[serde(rename_all = "camelCase")]`, matching every other cloud response.

---

## File Structure

**`savi-gloss-cold-fold` (Rust):**

| File | Responsibility |
| --- | --- |
| `crates/savi-cloud/src/routes.rs` | Split `projections()` into a fast path + a detached `build_projections()`; add the `post_words_warm` handler. |
| `crates/savi-cloud/src/lib.rs` | Register the `/v2/words/{lang}/warm` route. |
| `crates/savi-cloud/src/store.rs` | Test-only `stream_delay` knob on `InMemoryStore`, alongside the existing `streams_since_calls()` instrumentation. |
| `crates/savi-cloud/tests/api.rs` | Cancellation test, panic-safety test, warm-endpoint tests. |
| `docs/cloud-api/post-words-lang-warm.md` | New endpoint reference. |
| `docs/cloud-api/post-gloss.md` | Cold-start note. |

**`asbplayer-gloss-cold-fold` (TypeScript):**

| File | Responsibility |
| --- | --- |
| `extension/src/savi/cloud-client.ts` | `warmProjections()` — the cloud call. |
| `extension/src/savi/messages.ts` | `SaviWarmProjectionsMessage` / `Response` types. |
| `extension/src/savi/background-handler.ts` | Message case + `_warmProjections()`. |
| `extension/src/savi/gloss.ts` | Fire the warm call from `start()`; correct the stale SV-40 comment. |
| `extension/src/savi/gloss.test.ts` | Bind-time warm tests + the `_known` regression guard. |

---

### Task 1: Cancellation-safe fold

**Files:**
- Modify: `crates/savi-cloud/src/routes.rs:899-1147` (`projections`)
- Modify: `crates/savi-cloud/src/store.rs` (`InMemoryStore` — add the delay knob)
- Test: `crates/savi-cloud/tests/api.rs` (append)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `projections(&Arc<AppState>, &str, &str) -> Result<Arc<Projections>, ApiError>` — signature unchanged, so all seven existing call sites keep compiling. New private `build_projections(&Arc<AppState>, &str, &str) -> Result<Arc<Projections>, ApiError>`. New `InMemoryStore::set_stream_delay(&self, Duration)`.

**Note on the spec:** the design doc says the builder lock needs `lock_owned()`. It does not. Because the *whole* build function moves into the spawned task, `build_lock` and its guard live in the same future frame, so the existing borrowed `.lock().await` still compiles. Leave it as-is and correct the spec (Task 4, Step 3).

- [ ] **Step 1: Add the test-only delay knob to `InMemoryStore`**

In `crates/savi-cloud/src/store.rs`, add a field to `InMemoryStore` and a setter next to the existing `streams_since_calls()`:

```rust
    /// Test-only: make [`Store::streams_since`] take this long, so a test can
    /// drop a request while its fold is genuinely still running. Zero (the
    /// default) keeps every other test instant.
    stream_delay_ms: std::sync::atomic::AtomicU64,
```

```rust
    /// See [`Self::stream_delay_ms`]. Test-only knob, like
    /// [`Self::streams_since_calls`].
    pub fn set_stream_delay(&self, delay: std::time::Duration) {
        self.stream_delay_ms
            .store(delay.as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
    }
```

Add a second knob for the panic test in Step 7:

```rust
    /// Test-only: make [`Store::streams_since`] panic, so a test can prove a
    /// panicking fold reaches the caller as an error rather than hanging it.
    panic_on_streams: std::sync::atomic::AtomicBool,
```

```rust
    /// See [`Self::panic_on_streams`]. Test-only knob.
    pub fn set_panic_on_streams(&self, panic: bool) {
        self.panic_on_streams.store(panic, std::sync::atomic::Ordering::Relaxed);
    }
```

At the top of the `streams_since` impl body, before any work:

```rust
        if self.panic_on_streams.load(std::sync::atomic::Ordering::Relaxed) {
            panic!("streams_since: test-induced panic");
        }
        let delay = self.stream_delay_ms.load(std::sync::atomic::Ordering::Relaxed);
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
```

`AtomicU64` and `AtomicBool` both implement `Default`, so a `#[derive(Default)]` on
`InMemoryStore` still works.

- [ ] **Step 2: Write the failing test**

Append to `crates/savi-cloud/tests/api.rs`:

```rust
/// A client that gives up mid-fold must not take the fold down with it.
///
/// The extension aborts a gloss fetch at 8s (`FETCH_TIMEOUT_MS`). The fold used
/// to run inline in the request future, so that abort dropped the handler before
/// `deck_cache.put` ever ran — and the next subtitle line restarted the same
/// ~20s fold and died the same way, so a cold cache could never be warmed.
/// Measured on the founder's machine: 21.88s cold, 1.86s warm, and 110s of
/// unbroken failures with no recovery.
#[tokio::test]
async fn an_abandoned_request_still_publishes_its_fold() {
    let store = Arc::new(InMemoryStore::default());
    let (app, state) = app_sharing(store.clone());
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-1","lang":"es","surface":"perro","reading":null,"pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");
    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "precondition: nothing folded yet, or this test proves nothing"
    );

    // Make the fold slow enough that we can cut the client off DURING it.
    store.set_stream_delay(std::time::Duration::from_millis(300));

    let racing = app.clone();
    let handle = tokio::spawn(async move { racing.oneshot(get("/v2/words/es/report")).await });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    handle.abort(); // the client hung up

    assert!(
        state.deck_cache.get_stale("leon", "es").is_none(),
        "the abort must land mid-fold — if the fold already finished this proves nothing"
    );

    let mut warmed = false;
    for _ in 0..200 {
        if state.deck_cache.get_stale("leon", "es").is_some() {
            warmed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(warmed, "an abandoned request must still leave a published fold behind");
}
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cargo test -p savi-cloud an_abandoned_request_still_publishes_its_fold`
Expected: FAIL on `an abandoned request must still leave a published fold behind` — the inline fold is cancelled with the request.

If it fails on the *precondition* assert instead, the delay is too short relative to the machine; raise `set_stream_delay` to 600 ms and the sleep to 100 ms.

- [ ] **Step 4: Split `projections()`**

In `crates/savi-cloud/src/routes.rs`, replace the head of `projections` (lines 899-918, from the `pub(crate) async fn` through `let _building = build_lock.lock().await;`) with the following. Everything from the double-check comment onward moves unchanged into `build_projections`:

```rust
pub(crate) async fn projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    let now = now_ms();
    if let Some(cached) = state.deck_cache.get(user, lang, now) {
        // Memory hits are SILENT, and deliberately so: `POST /v2/gloss` calls
        // this once per subtitle line, so logging them would bury everything
        // else. Silence here means the cache is doing its job — any line below
        // means a read paid for something.
        return Ok(cached);
    }
    // DETACHED, and that is the whole point. Everything below used to run inline
    // in the request future, so a client that gave up — the extension aborts a
    // gloss fetch at 8s — dropped the handler mid-fold and `deck_cache.put`
    // never ran. The next line restarted the same ~20s fold and died the same
    // way, so a cold cache could never be warmed and glossing stayed broken
    // until the process was restarted. `tokio::spawn` decouples the WORK from
    // the WAITER: dropping a JoinHandle detaches its task rather than aborting
    // it, so an abandoned request still leaves a published fold for the next
    // one. Same reasoning as the `persist` spawn at the bottom of the fold.
    let (bg_state, bg_user, bg_lang) = (state.clone(), user.to_string(), lang.to_string());
    tokio::spawn(async move { build_projections(&bg_state, &bg_user, &bg_lang).await })
        .await
        .map_err(|e| ApiError::internal(format!("projection fold panicked: {e}")))?
}

/// The expensive half of [`projections`], run on its own task so no caller's
/// lifetime can cancel it. Single-flighted: whoever arrives second waits on the
/// build lock and then finds the winner's fold already published.
async fn build_projections(
    state: &Arc<AppState>,
    user: &str,
    lang: &str,
) -> Result<Arc<crate::deck_cache::Projections>, ApiError> {
    // SINGLE-FLIGHT. The Words tab fires several requests at once and each one
    // missed the cache independently — two concurrent 209-second folds of the
    // same 41,608 events, then two persists corrupting each other. Whoever
    // arrives second waits here and, below, finds the winner's fold already
    // published.
    let build_lock = state.deck_cache.builder_lock(user, lang);
    let _building = build_lock.lock().await;
```

Leave lines 920 to 1147 (the double-check, the timing comment, the restore, the delta path, the full fold, and the trailing `persist` spawn) exactly as they are — they are now the body of `build_projections`.

- [ ] **Step 5: Run the test to verify it passes**

Run: `cargo test -p savi-cloud an_abandoned_request_still_publishes_its_fold`
Expected: PASS

- [ ] **Step 6: Run the whole cloud suite for regressions**

Run: `cargo test -p savi-cloud`
Expected: PASS. Pay attention to the existing `full_folds` / `builds` assertions around `tests/api.rs:2077-2348` — they assert exact fold counts and would catch a double-fold introduced by the split.

- [ ] **Step 7: Write the panic-safety test**

A panic inside the fold must surface as an error, not a wedged slot. Append to `crates/savi-cloud/tests/api.rs`:

```rust
/// A panic inside the detached fold must reach the caller as a 500 rather than
/// hanging the request forever. `JoinError` is the only new failure mode the
/// spawn introduces — inline, a panic unwound through the handler; detached, it
/// lands in the JoinHandle and has to be translated back.
#[tokio::test]
async fn a_panicking_fold_surfaces_as_an_error_instead_of_hanging() {
    let store = Arc::new(InMemoryStore::default());
    let (app, _state) = app_sharing(store.clone());
    store.set_panic_on_streams(true);

    let (status, _body) = send(&app, get("/v2/words/es/report")).await;

    assert_eq!(
        status,
        StatusCode::INTERNAL_SERVER_ERROR,
        "a panicking fold must answer 500, not hang or resolve to a bogus projection"
    );
}
```

- [ ] **Step 8: Run it**

Run: `cargo test -p savi-cloud a_panicking_fold_surfaces_as_an_error_instead_of_hanging`
Expected: PASS.

Note the panic is expected to print a backtrace to stderr during this test — that
is the panicking task being caught, not a test failure. If the harness aborts the
process instead of returning a `JoinError`, check that the workspace has not set
`panic = "abort"` for the test profile.

- [ ] **Step 9: Commit**

```bash
git add crates/savi-cloud/src/routes.rs crates/savi-cloud/src/store.rs crates/savi-cloud/tests/api.rs
git commit -m "fix(cloud): detach the Level-2 fold from the request future

The fold ran inline, so the extension's 8s gloss abort dropped the
handler before deck_cache.put and the next line restarted the same ~20s
fold -- a cold cache could never warm and glossing stayed broken until
restart. Measured 21.88s cold vs 1.86s warm.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: `POST /v2/words/{lang}/warm`

**Files:**
- Modify: `crates/savi-cloud/src/routes.rs` (append handler near `get_words_buckets`, ~line 358)
- Modify: `crates/savi-cloud/src/lib.rs:107` (route table)
- Test: `crates/savi-cloud/tests/api.rs` (append)
- Create: `docs/cloud-api/post-words-lang-warm.md`

**Interfaces:**
- Consumes: `projections()` from Task 1 — signature unchanged.
- Produces: `POST /v2/words/{lang}/warm` → `{ "ok": true, "cached": false, "lemmas": 4213, "foldedAtMs": 1785903700039 }`. Consumed by Task 3's `warmProjections()`.

- [ ] **Step 1: Write the failing test**

Append to `crates/savi-cloud/tests/api.rs`:

```rust
/// The warm endpoint exists so the FIRST subtitle line doesn't pay for the
/// fold. `cached` is what makes "did the cold start actually get fixed?"
/// answerable by looking rather than guessing.
#[tokio::test]
async fn warm_folds_once_and_reports_whether_it_was_already_warm() {
    let (app, _state) = app_with_state();
    let now = savi_core::event::now_ms();

    let (status, body) = send(
        &app,
        post(
            "/v2/events",
            serde_json::json!({
                "encounters": [{
                    "id":"warm-2","lang":"es","surface":"perro","reading":null,"pos":null,
                    "source":null,"occurredAtMs": now, "createdAtMs": now
                }]
            }),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "seed failed: {body}");

    let (status, cold) = send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {cold}");
    assert_eq!(cold["ok"], true);
    assert_eq!(cold["cached"], false, "a cold slot must report cached=false: {cold}");
    assert!(cold["lemmas"].as_i64().unwrap() >= 1, "it folded something: {cold}");
    assert!(cold["foldedAtMs"].as_i64().unwrap() > 0, "stamped: {cold}");

    let (status, warm) = send(&app, post("/v2/words/es/warm", serde_json::json!({}))).await;
    assert_eq!(status, StatusCode::OK, "body: {warm}");
    assert_eq!(warm["cached"], true, "the second call must find it warm: {warm}");
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `cargo test -p savi-cloud warm_folds_once_and_reports_whether_it_was_already_warm`
Expected: FAIL with a 404 — the route does not exist.

- [ ] **Step 3: Add the handler**

In `crates/savi-cloud/src/routes.rs`, immediately after `get_words_buckets` (which ends at line 358), add:

```rust
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmResponse {
    pub ok: bool,
    /// Whether the projection was ALREADY warm when this call arrived. The
    /// diagnostic that matters: it answers "is the cold start fixed?" by
    /// looking rather than guessing.
    pub cached: bool,
    /// Lemmas in the folded projection — a cheap sanity check that the fold
    /// found real data rather than an empty log.
    pub lemmas: usize,
    pub folded_at_ms: i64,
}

/// `POST /v2/words/{lang}/warm` — fold this user+language's Level-2 projection
/// now, so the next reader doesn't pay for it.
///
/// Exists because `POST /v2/gloss` is called once per subtitle line and the
/// FIRST one used to eat the whole cold fold (~20s against a remote Postgres),
/// which is longer than the extension's 8s budget. The extension fires this
/// once per video bind instead. Deliberately returns no projection data: the
/// caller wants the side effect, not the payload.
///
/// In the `words` namespace rather than under `gloss` because the projection it
/// warms is shared by review, stats and words. POST rather than GET because it
/// performs work and must not be cached in between.
pub async fn post_words_warm(
    State(state): State<Arc<AppState>>,
    AuthUser(user): AuthUser,
    Path(lang): Path<String>,
) -> ApiResult<Json<WarmResponse>> {
    let lang = base_lang(&lang);
    // Probed BEFORE the fold, or it would always report `true`.
    let cached = state.deck_cache.get(&user, lang, now_ms()).is_some();
    let projections = projections(&state, &user, lang).await?;
    Ok(Json(WarmResponse {
        ok: true,
        cached,
        lemmas: projections.aggs.len(),
        folded_at_ms: projections.folded_at_ms,
    }))
}
```

If `base_lang` is not already in scope in this module, call it as `crate::routes::base_lang(&lang)` exactly as `post_gloss` does at `gloss.rs:150`.

- [ ] **Step 4: Register the route**

In `crates/savi-cloud/src/lib.rs`, directly after line 107 (`/v2/words/{lang}/buckets`):

```rust
        // Fold this user+language's projection now, so the first gloss of a
        // video doesn't pay ~20s for it. See docs/cloud-api/post-words-lang-warm.md.
        .route("/v2/words/{lang}/warm", post(routes::post_words_warm))
```

- [ ] **Step 5: Run to verify it passes**

Run: `cargo test -p savi-cloud warm_folds_once_and_reports_whether_it_was_already_warm`
Expected: PASS

- [ ] **Step 6: Write the endpoint doc**

Create `docs/cloud-api/post-words-lang-warm.md`. Open an existing page such as `docs/cloud-api/get-words-lang-buckets.md` first and match its structure exactly (heading, auth line, path params, response table, notes). Content to convey:

- Path `POST /v2/words/{lang}/warm`, auth: Supabase JWT like every other `/v2` route.
- `{lang}` is a BCP-47 primary subtag; sub-tags are reduced via `base_lang`.
- Response fields: `ok` (always true on 2xx), `cached` (was it already warm on arrival), `lemmas` (count in the folded projection), `foldedAtMs` (epoch ms the fold was stamped).
- Why it exists: `POST /v2/gloss` runs per subtitle line and the first one used to absorb the entire cold fold, which exceeds the extension's 8 s budget. The extension calls this once per video bind.
- Idempotent and safe to call repeatedly; a warm slot makes it a no-op that returns `cached: true`.

- [ ] **Step 7: Run the full suite**

Run: `cargo test -p savi-cloud`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add crates/savi-cloud/src/routes.rs crates/savi-cloud/src/lib.rs crates/savi-cloud/tests/api.rs docs/cloud-api/post-words-lang-warm.md
git commit -m "feat(cloud): add POST /v2/words/{lang}/warm

Folds a user+language projection on demand so the first gloss of a video
doesn't absorb the ~20s cold fold. Reuses routes::projections, the same
call get_words_buckets makes; returns a diagnostic response rather than a
lemma map.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: Extension warms at bind

**Repo:** `asbplayer-gloss-cold-fold` (the fork). Nothing in this task touches the `savi` repo.

**Files:**
- Modify: `extension/src/savi/cloud-client.ts` (append after `wordsProficiency`, ~line 177)
- Modify: `extension/src/savi/messages.ts` (append after `SaviWordBucketsResponse`, ~line 403)
- Modify: `extension/src/savi/background-handler.ts:230` (new case) and the handler methods (~line 339)
- Modify: `extension/src/savi/gloss.ts:518-523` (`start()`)
- Test: `extension/src/savi/gloss.test.ts`

**Interfaces:**
- Consumes: `POST /v2/words/{lang}/warm` from Task 2.
- Produces: `warmProjections(cloudUrl: string, lang: string): Promise<void>`; message command `'savi-warm-projections'`.

- [ ] **Step 1: Write the failing tests**

Append to `extension/src/savi/gloss.test.ts`. Match the file's existing controller-construction helper rather than inventing one — open it first and reuse how other tests build a `SaviGlossController` with faked settings and a faked `browser.runtime.sendMessage`.

```ts
describe('bind-time projection warm', () => {
    it('fires exactly one warm message per bind', async () => {
        const { controller, sent } = makeGlossController({ saviGlossing: true, targetLanguage: 'es' });
        await controller.start();
        const warms = sent.filter((m) => m.message?.command === 'savi-warm-projections');
        expect(warms).toHaveLength(1);
        expect(warms[0].message.lang).toBe('es');
    });

    it('keeps glossing enabled when the warm call fails', async () => {
        const { controller, sent } = makeGlossController(
            { saviGlossing: true, targetLanguage: 'es' },
            { failCommands: ['savi-warm-projections'] }
        );
        await controller.start();
        // The warm call is fire-and-forget: its only job is the server-side
        // side effect, so a failure must never take glossing down with it.
        expect(controller.glossHtmlFor('hola mundo')).toBeUndefined();
        expect(sent.some((m) => m.message?.command === 'savi-warm-projections')).toBe(true);
    });

    it('never populates the client-side known set', async () => {
        // SV-40 moved the decision server-side because the client keys by
        // SURFACE while the data keys by LEMMA. Reviving a client-side known
        // set would reintroduce exactly that bug, so the warm response must
        // never be read back into a decision path.
        const { controller } = makeGlossController({ saviGlossing: true, targetLanguage: 'es' });
        await controller.start();
        expect((controller as unknown as { _known: Set<string> })._known.size).toBe(0);
    });
});
```

If `makeGlossController` does not exist in the file, write it once at the top of the new `describe` block, modelled on whatever setup the neighbouring tests already use, returning `{ controller, sent }` where `sent` records every message passed to the faked `sendMessage`, and `failCommands` makes those commands reject.

- [ ] **Step 2: Run to verify they fail**

Run: `yarn test gloss` (from `extension/`; use the repo's actual jest invocation if it differs)
Expected: FAIL — no warm message is ever sent.

- [ ] **Step 3: Add the cloud call**

In `extension/src/savi/cloud-client.ts`, after `wordsProficiency` (ends line 177):

```ts
/** Ask the cloud to fold this language's Level-2 projection NOW
 *  (`POST /v2/words/{lang}/warm`), so the first gloss of a video doesn't absorb
 *  the cold fold — which takes ~20s against a remote Postgres, far past this
 *  client's 8s budget.
 *
 *  Fire-and-forget by design: the caller wants the SERVER-SIDE side effect, not
 *  the payload. Resolves silently when signed out, and an aborted call still
 *  leaves the fold running on the cloud, so a timeout here is not a failure. */
export const warmProjections = async (cloudUrl: string, lang: string): Promise<void> => {
    const token = await currentAccessToken();
    if (!token) {
        return;
    }
    await fetchWithTimeout(`${resolveCloudBase(cloudUrl)}/v2/words/${encodeURIComponent(lang)}/warm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
    });
};
```

- [ ] **Step 4: Add the message types**

In `extension/src/savi/messages.ts`, after `SaviWordBucketsResponse` (ends line 403):

```ts
// Trigger the cloud's Level-2 fold at video bind (SV-40 follow-up), so the
// first subtitle line doesn't pay for it. Fire-and-forget — the response
// carries nothing the content script uses, and MUST NOT feed any decision path.
export interface SaviWarmProjectionsMessage {
    readonly command: 'savi-warm-projections';
    readonly lang: string;
}

export interface SaviWarmProjectionsResponse {
    readonly ok?: boolean;
}
```

Add `SaviWarmProjectionsMessage` to whatever union of savi messages the file exports (search for `SaviWordBucketsMessage` and add the new type everywhere it appears).

- [ ] **Step 5: Wire the background handler**

In `extension/src/savi/background-handler.ts`, add to the imports from `./cloud-client`:

```ts
    warmProjections as cloudWarmProjections,
```

Add the case immediately after `savi-word-buckets` (line 226-230):

```ts
            case 'savi-warm-projections':
                this._warmProjections(command.message as SaviWarmProjectionsMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviWarmProjectionsResponse));
                return true;
```

And the method, next to `_wordBuckets` (~line 332):

```ts
    // Fold the cloud's Level-2 projection for this language at bind time, so
    // the first gloss of a video doesn't absorb the ~20s cold fold. Failure is
    // silent: the call exists for its server-side side effect, and glossing
    // must work whether or not it landed.
    private async _warmProjections(message: SaviWarmProjectionsMessage): Promise<SaviWarmProjectionsResponse> {
        try {
            const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
            await cloudWarmProjections(saviCloudUrl, message.lang);
            return { ok: true };
        } catch (e) {
            return {};
        }
    }
```

- [ ] **Step 6: Fire it from `start()`**

In `extension/src/savi/gloss.ts`, replace the `if (this._glossable) { … }` block at lines 518-523 with:

```ts
        if (this._glossable) {
            // Warm the cloud's Level-2 projection now. SV-40 removed the old
            // bind-time known-set fetch and claimed "the first labels no longer
            // wait on a whole-history projection" — which turned out to be
            // false in the way that matters: the wait didn't disappear, it moved
            // to EVERY line. A cold fold takes ~20s against a remote Postgres,
            // past this client's 8s budget, so the first lines of a video were
            // unglossable until something warmed the cache.
            //
            // Fire-and-forget, and deliberately not awaited: prefetch must start
            // immediately, and the response carries nothing we read. It must
            // NEVER feed a decision path — the surface-vs-lemma gap is exactly
            // why SV-40 moved the decision server-side.
            void sendToBackground<SaviWarmProjectionsResponse>({
                command: 'savi-warm-projections',
                lang: this._targetLang,
            }).catch(() => {});
            this._prefetchTimer = setInterval(() => this._prefetchTick(), PREFETCH_TICK_MS);
        }
```

Widen `sendToBackground`'s parameter type at line 356-358 to include the new message, and import `SaviWarmProjectionsMessage` / `SaviWarmProjectionsResponse` from `./messages`:

```ts
const sendToBackground = <R>(
    message: SaviGlossLineMessage | SaviGlossTranslateMessage | SaviWarmProjectionsMessage
): Promise<R> => {
```

- [ ] **Step 7: Run the tests**

Run: `yarn test gloss`
Expected: PASS

- [ ] **Step 8: Typecheck and lint**

Run the fork's typecheck (check `extension/package.json` for the exact script — typically `yarn compile` or `tsc --noEmit`).
Expected: clean.

- [ ] **Step 9: Commit (in `asbplayer-gloss-cold-fold`)**

```bash
git add extension/src/savi/cloud-client.ts extension/src/savi/messages.ts extension/src/savi/background-handler.ts extension/src/savi/gloss.ts extension/src/savi/gloss.test.ts
git commit -m "feat(gloss): warm the cloud projection at video bind

SV-40 dropped the bind-time preload on the belief that decisions no
longer waited on a whole-history projection. The wait moved to every
line instead; a cold fold is ~20s, past the 8s budget. Fire a
fire-and-forget POST /v2/words/{lang}/warm at bind. The response feeds
no decision path -- reviving a client-side known set would reintroduce
the surface-vs-lemma bug SV-40 fixed.

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: Version, docs, and end-to-end verification

**Files:**
- Modify: `docs/cloud-api/post-gloss.md` (savi repo)
- Modify: `docs/superpowers/specs/2026-08-05-gloss-cold-fold-cancellation-design.md` (savi repo)
- Modify: version files via `pnpm version:set` (savi repo) and `extension/wxt.config.ts` (fork)

- [ ] **Step 1: Add the cold-start note to the gloss doc**

In `docs/cloud-api/post-gloss.md`, add a short section matching the page's existing prose style:

> **Cold start.** This endpoint folds the caller's Level-2 projection, which on a
> cold instance costs ~20 s against a remote Postgres — longer than the
> extension's 8 s fetch budget. The fold runs on a detached task, so a client
> that gives up still leaves a published fold for the next caller, and clients
> should call `POST /v2/words/{lang}/warm` once at bind rather than letting the
> first subtitle line absorb it.

- [ ] **Step 2: Bump the version**

Run from the `savi-gloss-cold-fold` root:

```bash
pnpm version:set 0.44.11
pnpm version:check
```

Expected: `version:check` passes, including `Cargo.lock`.

- [ ] **Step 3: Bump the fork and correct the spec**

In `asbplayer-gloss-cold-fold/extension/wxt.config.ts`, change `const version = '0.44.10';` to `'0.44.11'`.

In the savi repo's `docs/superpowers/specs/2026-08-05-gloss-cold-fold-cancellation-design.md`, correct the builder-lock claim. Replace:

> - The builder lock must move **into** the task so it is held by the work, not the
>   request. That means `Arc<Mutex<()>>::lock_owned()` for a `'static` guard rather than
>   the current borrowed `.lock()`.

with:

> - The builder lock moves **into** the task along with the rest of the build, so it
>   is held by the work rather than the request. Because the whole function moves,
>   the lock and its guard stay in one future frame and the existing borrowed
>   `.lock().await` still compiles — no `lock_owned()` needed.

- [ ] **Step 4: Full test sweep**

```bash
cargo test -p savi-cloud
```

Expected: PASS. Then in the fork, run its full jest suite (not just `gloss`).

- [ ] **Step 5: Manual end-to-end verification**

This is the check that actually proves the bug is fixed; the unit tests cover the mechanism, not the symptom.

1. Restart the local cloud so its deck cache is cold: kill the process on port 8080 (`lsof -ti tcp:8080`), then `pnpm dev:local:desktop --db`.
2. Confirm the build is current: `curl -fsS http://localhost:8080/v2/info` should report `0.44.11`.
3. With a fresh JWT, time a cold warm call:
   `curl -s -o /dev/null -w '%{time_total}\n' -X POST http://localhost:8080/v2/words/es/warm -H "Authorization: Bearer $JWT"` — expect ~20 s and `cached: false`.
4. Immediately repeat it — expect well under 1 s and `cached: true`.
5. Restart the cloud again, then start a video in the browser with the extension loaded. Expect: the first line or two may render plain, and **glossing recovers on its own** rather than failing indefinitely. Before this fix it never recovered.
6. Check the DevTools network panel: `/v2/gloss` requests should return 200 rather than showing `(canceled)` at 8.00 s.

- [ ] **Step 6: Commit both repos and push**

In `savi-gloss-cold-fold`:

```bash
git add -A
git commit -m "chore: bump to 0.44.11 and document the gloss cold-start path

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
git push -u origin fix/gloss-cold-fold-cancellation
```

In `asbplayer-gloss-cold-fold`:

```bash
git add -A
git commit -m "chore: bump extension to 0.44.11

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>"
git push -u origin fix/gloss-cold-fold-cancellation
```

`-u` is required on the first push in each repo: `git worktree add … origin/main` left both branches tracking `main`.

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task |
| --- | --- |
| B — detached fold via `tokio::spawn` | Task 1, Step 4 |
| B — `JoinError` maps to `ApiError` | Task 1, Step 4 + Step 7 |
| B — builder lock moves into the task | Task 1, Step 4 (corrected: no `lock_owned` needed — Task 4, Step 3) |
| C1 — `POST /v2/words/{lang}/warm` with `ok`/`cached`/`lemmas`/`foldedAtMs` | Task 2, Step 3 |
| C1 — `cached` probed before the fold | Task 2, Step 3 |
| C1 — reuses `projections()` | Task 2, Step 3 |
| C2 — extension calls it at bind, fire-and-forget | Task 3, Step 6 |
| C2 — stale SV-40 comment rewritten | Task 3, Step 6 |
| Non-goal — response never feeds `_known` | Task 3, Step 1 (third test) |
| Test: abandoned request still publishes | Task 1, Step 2 |
| Test: warm reports `cached` correctly | Task 2, Step 1 |
| Test: warm fires once per bind | Task 3, Step 1 |
| Test: failing warm doesn't disable glossing | Task 3, Step 1 |
| Version bump + fork bump | Task 4, Steps 2-3 |
| New endpoint doc | Task 2, Step 6 |
| Cold-start note on the gloss doc | Task 4, Step 1 |

No gaps.

**Type consistency:** `warmProjections(cloudUrl, lang)` is defined in Task 3 Step 3 and used in Step 5. `SaviWarmProjectionsMessage` / `SaviWarmProjectionsResponse` are defined in Step 4 and used in Steps 5-6. `post_words_warm` is defined in Task 2 Step 3 and registered in Step 4. `WarmResponse` field names match the JSON asserted in Task 2 Step 1 (`camelCase` rename turns `folded_at_ms` into `foldedAtMs`). `build_projections` is introduced in Task 1 Step 4 and called only there.

**Known soft spots the implementer must resolve by reading the code:** the exact jest invocation and the `makeGlossController` helper in `gloss.test.ts` (Task 3, Steps 1-2), and the savi-message union name in `messages.ts` (Task 3, Step 4). Both are noted inline.
