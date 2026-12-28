# Manual verification runbook

These checks exercise hardware and account behavior beyond the automated
suites. See [capture decisions](../learning/immersion-loop-design.md) and
[the browser QA guide](mobile-review-qa.md) for complementary coverage.

Prerequisites once: `cargo` (rustup stable), `pnpm`, `ffmpeg` on PATH.

---

## 1. Real Netflix episode through the extension

Proves the M2 capture path: subtitles + tab audio from a real stream become a
condensed, aligned episode in the library. Runs entirely on the Mac, so the
plain-HTTP dev daemon is fine (localhost is a secure context).

**A. Start the daemon**

```sh
cd ~/Projects/savi-listen-loop
cargo run -p savi-daemon --bin savi-dev
```

It prints the library path, the URL (`http://localhost:4030`), and a **token**
(persisted at `~/savi-library/.token`). Leave it running; copy the token.

**B. Build + load the extension**

```sh
cd ~/Projects/asbplayer-savi
node .yarn/releases/yarn-3.2.0.cjs install
node .yarn/releases/yarn-3.2.0.cjs workspace @project/extension run build
```

Chrome → `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
select `~/Projects/asbplayer-savi/extension/.output/chrome-mv3`.

**C. Point the extension at the daemon**

Extension popup (or its options page) → **Misc** → **Savi capture**:
- Daemon URL: `http://127.0.0.1:4030`
- Token: paste from step A
- Enable auto-capture: on

**D. Watch**

1. Open a Netflix episode, load its subtitles through asbplayer as you normally
   would (the extension detects the track).
2. Expect a **"Savi: capturing episode"** toast. The daemon log should show
   `capture/start` then `capture/subtitles`.
3. Watch at least a minute. **Deliberately pause once, seek back to replay a
   line, and switch to 1.25× speed.** Each of those should produce a
   `capture/chunk` request with a new `segmentId` and the right `mediaTimeMs` /
   `rate` (watch the daemon log).
4. (Optional) mine a card mid-capture with asbplayer's shortcut — the card clip
   audio must still record (≤0.5s monitor mute is expected).
5. Let the episode end, or hit **Stop** in the popup. Expect a
   **"episode saved — N lines, M min"** toast.

**Pass criteria**

- `~/savi-library/<episode-id>.m4a` and `<episode-id>.sidecar.json` exist.
- The condensed audio lines up with the subtitle text **at the pause/seek/rate
  boundaries** — this is the whole point of media-time-keyed capture; wall-clock
  concatenation would drift there. Spot-check by opening the episode in the
  player (section 3) and confirming the transcript tracks the audio after the
  seek.
- DRM sanity: the captured audio is real speech, not silence (Netflix tab audio
  via `tabCapture` is asbplayer's battle-tested path, but confirm on your Chrome
  version).

---

## 2. Live Anki seed import

Seeds the three buckets from your real deck so synthesis stops flagging words
you already know. Daemon routes exist; there's no player button yet, so trigger
it with `curl`.

**A. Anki running with AnkiConnect**

Open Anki desktop. Confirm the **AnkiConnect** add-on is installed (Tools →
Add-ons; if missing, add code `2055492159`, restart). AnkiConnect listens on
`http://127.0.0.1:8765` — the daemon's default.

**B. Daemon running** (section 1A). `TOKEN=$(cat ~/savi-library/.token)`.

**C. List decks, then import**

```sh
# See your decks
curl -s -H "Authorization: Bearer $TOKEN" \
  http://localhost:4030/v2/anki/decks | python3 -m json.tool

# Import one deck. word_field = the note field holding the target word
# (e.g. "Word", "Expression", "Front"). Mature cards (interval >= 21d) seed
# Known; younger/suspended seed the word box. Re-running is safe + idempotent.
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"lang":"ja","deck":"YOUR DECK NAME","wordField":"Word"}' \
  http://localhost:4030/v2/anki/import | python3 -m json.tool
```

**Pass criteria**

- The response `report` shows `imported` > 0 and the skip counts
  (`skipped_empty`, `skipped_sentence`) look sane for your deck.
- `GET /v2/words/ja/report` (or the player's 箱 view, section 3) now shows your
  known words excluded and seen-not-known words in the word box.
- Field cleaning worked: furigana like `漢字[かんじ]` imported as `漢字`, not the
  bracket form. Sentence-shaped notes were skipped, not imported as one "word".

---

## 3. iPhone TLS + offline playback

The one path that needs HTTPS: iOS service workers + PWA install require a
secure context, so this uses the **Tauri app** (the dev daemon is HTTP-only).
The cert is for a stable `.local` hostname — never a DHCP IP, which would break
on the next lease.

**A. Build the player**

```sh
cd ~/Projects/savi-listen-loop/packages/player
pnpm install && pnpm build      # -> packages/player/dist
```

**B. Generate the TLS cert**

```sh
cd ~/Projects/savi-listen-loop
brew install mkcert   # once, if needed
./scripts/operations/setup-tls.sh
```

It installs a local CA, issues a cert for `<your-mac>.local`, and prints the
**cert path, key path, the player origin** (`https://<mac>.local:4030`), and the
**root CA path** (`rootCA.pem`) to put on the phone.

**C. First Tauri run creates the config, then point it at TLS + the player**

```sh
cd ~/Projects/savi-listen-loop/apps/desktop
pnpm tauri dev        # creates the config on first launch, then quit it
```

Edit `~/Library/Application Support/dev.leoncao.savi/daemon.json` — add the three
paths from step B (absolute paths):

```json
{
  "tlsCert": "/Users/<you>/.savi/tls/<mac>.local.pem",
  "tlsKey":  "/Users/<you>/.savi/tls/<mac>.local-key.pem",
  "staticDir": "/Users/<you>/Projects/savi-listen-loop/packages/player/dist"
}
```

Note the **token** already in that file. Re-run `pnpm tauri dev`. The app now
serves the player over HTTPS on the LAN. (Ingest a couple of episodes first via
section 1, or `POST /v2/ingest` with a subtitle + audio file, so there's
something to download.)

**D. Trust the CA on the iPhone**

1. AirDrop / email `rootCA.pem` (path from step B) to the phone, open it.
2. Settings → General → VPN & Device Management → install the profile.
3. **The step everyone misses:** Settings → General → About → Certificate Trust
   Settings → toggle **full trust** on for the mkcert root. Without this, HTTPS
   fails and the service worker won't register.

**E. Install + test the PWA** (Mac and phone on the same Wi-Fi)

1. iPhone Safari → `https://<mac>.local:4030` → should load with a valid lock.
2. Gear → set the **token** (from daemon.json). Allow Local Network if prompted.
3. Share → **Add to Home Screen**. Open the installed app.
4. Tap **↓** on an episode → wait for ✓ (downloaded).
5. **The critical test:** turn on **airplane mode**, relaunch the PWA from the
   home screen.

**Pass criteria**

- Offline, the app shell loads and shows "Offline — showing downloaded
  episodes".
- The downloaded episode **plays offline in standalone mode** — start playback,
  **scrub aggressively**, change speed, background the app and use the
  lock-screen controls. This exercises the 206-from-cache range path that can't
  be proven off-device.
- Flag a few lines / finish some lines while offline; back online, the queued
  events drain (Settings shows the count returning to 0) and the daemon records
  them.
- A non-downloaded episode still streams + scrubs normally when online.

**Known follow-up (not blocking):** the earbud-tap flag (MediaSession
`nexttrack`) and lock-screen flag ride the same iOS API; if standalone-PWA
MediaSession is flaky on your iOS version, the in-app tap + watch-later flag is
the guaranteed baseline. Verify on-device which works.

---

## 4. Google Drive audio sync (end-to-end)

Proves the audio-sync loop that can't run headless: real Google OAuth, real
Drive upload + local delete, and cross-device streaming playback. See the
`docs/{cloud-api,daemon-api}/` `drive/*` + sync pages for the contracts.

**Prerequisites once (setup)**

*In the Google Cloud console:*

1. **OAuth consent screen** (APIs & Services → OAuth consent screen): user type
   **External**, then **Publish → "In production"** (unverified is fine —
   `drive.file` is non-sensitive, so Google shows an "unverified app" warning
   but no verification is required). Add the scope
   `https://www.googleapis.com/auth/drive.file`.
2. **OAuth client** (APIs & Services → Credentials → Create credentials → OAuth
   client ID): type **Web application**. Under *Authorized redirect URIs* add
   **both**:
   - `https://savi.tianxiaocao.com/v2/drive/oauth/callback` (deployed)
   - `http://localhost:8080/v2/drive/oauth/callback` (local `--db` runs)

   Copy the generated **Client ID** and **Client secret**.

*Then give the cloud its four env vars.* When they're unset the `/v2/drive/*`
routes answer `501` and nothing else changes; a **half-set** config is a hard
boot error (so a typo can't silently disable sync). Generate the sealing key
once: `openssl rand -base64 32`.

- **Local (`--db`)** — copy `crates/savi-cloud/.env.example` to
  `crates/savi-cloud/.env` (gitignored) and uncomment/fill the four Drive lines
  at the bottom (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`,
  `GOOGLE_OAUTH_REDIRECT_URL`, `DRIVE_TOKEN_KEY`). `pnpm dev:local:desktop --db`
  sources this file automatically.
- **Deployed** — set the same four as Cloud Run env vars; see
  `crates/savi-cloud/README.md` → Deploy step 2b (`gcloud run services update
  … --update-env-vars/--update-secrets`; the secret + key belong in Secret
  Manager).

**A. Connect + confirm (desktop)**

1. `pnpm dev:local:desktop --db` (cloud against real Postgres so settings +
   tokens persist). Sign in.
2. Settings → **Sync audio to Google Drive** → toggle on. Confirm the consent
   opens in the **system browser** (NOT the embedded webview — Google rejects
   webviews). Approve.
3. Back in Settings, the drawer shows **"Connect this Google account?
   `<email>`"** — verify it's *your* account, then **Yes, connect**. (This is
   the account-linking-CSRF guard: an unconfirmed link mints nothing.)
4. Set a nested **vault folder** (e.g. `Learning/Japanese/Savi`), Save.

**B. Capture → sync → local delete**

1. Capture (or ingest) an episode. It uploads on the next sync cycle (≤ ~1 min
   after the capture finishes — there is no quiescence window anymore).
2. Watch the vault appear in drive.google.com at the nested
   path, containing `<Ep>.m4a`, `<Ep>.sidecar.json`, `<Ep>.<srt|vtt|ass>`
   (and `.recap.m4a` if built). Visually confirm the folder/name scheme.
3. Confirm the local files vanish: `ls "~/Library/Application Support/…/library"`
   no longer lists the episode; the episode still shows in the list with a
   **☁︎ cloud badge**.

**C. Cross-device streaming (web / phone)**

1. `pnpm dev:prod:web` (or the phone against the deployed site). Sign in with
   the same account; turn on audio sync (already connected → no re-consent).
2. The synced episode lists (cloud badge) and **plays with scrubbing**. In
   devtools confirm the media requests hit **`/drive-audio/<fileId>`** and that
   **no token appears in any URL**, and responses are **206**.
3. Play a few lines; back on desktop, `GET /v2/words/ja/report` reflects the
   listening (the cloud `POST /v2/events/heard` tokenized the lines).
4. Desktop playback of the synced (local-deleted) episode also works (blob
   path, no service worker in the Tauri webview).

**D. Recapture + revoke + crash-safety**

1. Re-watch the synced episode → the sync loop first **merges the cloud copy
   back in** (an imported take appears in the takes dashboard), then the Drive
   file is **updated in place** (same fileId, new md5), not duplicated.
   Split-session check: watch the FIRST half only, let it sync + local-delete,
   then watch the SECOND half → after the next cycle the episode lists every
   line and the Drive audio plays through both halves.
2. Revoke access at myaccount.google.com → the UI flips to **"Reconnect Google
   Drive"** (mint returns 410). Reconnect works.
3. Kill the app between a verified upload and the local delete → relaunch
   converges (md5s match → uploads skipped → delete re-issued) with **no
   duplicate** Drive files.

**Pass criteria**

- Consent is in the system browser; a foreign/unconfirmed link never uploads.
- After sync, Drive holds the only copy (local files gone), and the library
  streams from Drive on a second device with 206 range responses and no token
  in any URL.
- Listening on web/phone still moves words in the report.

**Known follow-up (not blocking):** line-flagging is disabled for
Drive-sourced episodes (a daemon-bound flag would block the ordered offline
queue on a daemon-less host) — revisit with a cloud flag route.

---

## Reviewer end-to-end (SV-20 + SV-21 + SV-22)

**Why this differs from SV-20's own checklist.** That checklist was written
against the pre-renovation UI and its own branch. Three of its instructions no
longer apply: the worktree is **`savi-sv22`**, not `savi-sv20`; the review
migration is **`0007_review.sql`**, renumbered on merge because SV-21 had
already taken `0005`; and there is no **🃏** topbar button — Review is a
sidebar destination. Its *criteria* are all preserved below.

### Setup — pick one

- `cd savi-sv22 && pnpm dev:local:desktop --db` — a local cloud against the
  **real** Supabase Postgres. ⚠️ On boot this applies the migrations to the
  live database. They are additive and `IF NOT EXISTS`, but it is still a
  live schema change: `0005_engagement_sessions`, `0006_show_posters`,
  `0007_review`.
- Or deploy the cloud first and use `pnpm dev:prod:desktop`.

Either way the cloud must be running `0007_review.sql` or the review endpoints
don't exist. Check `GET /v2/info` against the expected git SHA if unsure.

### 1. Baseline — note four numbers

| Where | What |
|---|---|
| **Review** | Backlog: "N words could use review right now", and the curve's shape. |
| **Review** | The pace line. On a first run it reads **"pace unknown until you've reviewed"** — correct, not a bug (see below). |
| **Stats → Learning time** | Today's total, and whether **Review** appears in the depth mix. |
| **Review → Flashcards → Start** | Flip two or three cards and note the small **expected-recall %** on each revealed sense (the scheduler's estimate *before* that review). The word list that used to show per-word proficiency was retired; this is where the number lives now. |

**Is the backlog sane?** It counts tracked candidate words below 90% estimated
recall, so with months of sparse encounters it should be a **large fraction of
your tracked words** and **never larger than all of them**. Compare against
Stats → Words: sum the *learning* + *seen once* counts across the bands and
the off-list line — the backlog should be the same order of magnitude and no
bigger. Insane: `0`, or more words than you have ever tracked.

### 2. Run a session

Sidebar → **Review** → **Flashcards** → *Comprehension* → **Start** (default 20).

**Check the cards themselves:**

- Real content words only — no `Elena`/`Madrid` (the proper-noun heuristic) and
  no stopwords.
- Glosses are plausible for the word.
- Cards flip on Space/Enter, rate with 1–4. Multi-sense words show one focus
  ring per sense and want a rating each.

Then repeat with **Production** (meaning on the front). It is scheduled
separately, so its backlog will differ from comprehension — that is correct.

### 3. Verify, entirely in the UI

| Check | Where | Expected |
|---|---|---|
| Ratings left the device | Settings | "0 events queued offline". A count that never drains means the cloud push is failing. |
| Ratings reached the cloud | Review | Backlog **lower**, curve mass shifted **left**. |
| **The schedule actually moved** | Rate a session all *Good*, then Start again | Those words **do not reappear** — retrievability jumped to ~1 and urgency collapsed. Words rated *Again* should come back soon. |
| Proficiency updated | Next session's card backs | A word rated *Good/Easy* shows a **higher** expected-recall % when it next appears; one rated *Again* comes back soon with a **lower** %. |
| Review time was counted | Stats → Learning time | Total grew by roughly the session length and **Review** appears in the depth mix. (The SV-21 clock — a signal SV-20 had no way to show.) |
| Ambient time (Rosetta Stone etc.) | Stats → Learning time | With ambient capture running, use Rosetta Stone (or any target-language audio app) for a few minutes → **Ambient** appears in the depth mix, credited for the prompts *and* the thinking pauses between them (silence over a minute ends the run). Requires the OS tap (macOS: the Screen/Audio Recording permission; Windows: build 20348+, no permission prompt) and an analyzable detected language. |
| Rosetta reads as practice | Settings → deliberate apps, then Stats | Put `com.rosettastone` (confirm the real bundle id) in "Apps that count as deliberate practice" → that time moves from **Ambient** to **Review** in the depth mix, including sessions already recorded. |
| Glossing follows proficiency | Settings slider, then watch something | Raise the threshold → more labels; lower → fewer. A word at 95% should stop being glossed. |

### First-run caveats — expected, not bugs

- **Almost every card carries an "AI" badge.** All history predates gloss
  persistence, so labels are generated on demand. Each rating persists its
  label, so the deck self-heals as you review.
- **The first session build is slow** — up to one translate call per selected
  word (~20).
- **The pace line reads "pace unknown until you've reviewed."** The server's
  urgency maths needs *a* throughput and falls back to a constant 20/day, but
  the response now flags that as a default (`throughputIsDefault`) so the UI
  won't present a constant as your measured pace. It switches to "~N days to
  clear at your current pace" once you have review history.

### If sessions come back EMPTY on real data

Check the **cloud's AI configuration** (`crates/savi-cloud/.env`) before
suspecting the scheduler. Words with no stored gloss label need a generated
one, and when no AI provider is configured they are silently dropped — so a
label-less deck plus an unconfigured cloud yields an empty session with
nothing obviously wrong.

**Pass criteria**

- Backlog falls and the curve shifts left after a session; rated words don't
  immediately reappear.
- Proficiency moves in the direction of the ratings given.
- Review time shows up in Stats.
- Nothing stays stuck in the offline queue.

**Known gaps (not blocking, from SV-20's report)**

- Production mode groups per *target* lemma, so one English prompt doesn't yet
  gather `llevar` + `cargar` on a single card.
- Fallback gloss generation is context-free — the cloud stores no line text for
  watch encounters (transcript-sensitivity tier).
- Anki-seeded Known words still don't reach the cloud (pre-existing SV-18 gap),
  so a word known only via Anki can still appear as a review candidate.

## 5. Local video files in Chrome (SV-44)

Everything here is browser-side, so none of it is covered by the automated
suites — the parser is unit-tested, but "does Chrome actually inject into a
`file://` page" is not something a test can answer.

### Setup — the one step that cannot be automated

Chrome blocks extensions from `file://` pages until you allow it **per
extension**. While it is off, no content script is injected, so savi does not
merely fail — it never runs, and there is nothing in the page console to say so.

1. Open `chrome://extensions`, find asbplayer, enable **Allow access to file URLs**.
2. Savi Settings shows an explanatory block while this is off; confirm it
   disappears once enabled (the check is `isAllowedFileSchemeAccess`).

### 1. Auto-detection

1. Name a video file like a release: `Some.Show.S01E02.1080p.WEB-DL.x264-GRP.mkv`.
2. Set a target language, and an OpenSubtitles API key in SAVI Settings.
3. Drag the file into Chrome.

Expect: subtitles load by themselves. The console shows the parsed query, not
the raw filename — the title should be `Some Show`, with season/episode passed
as their own parameters.

Worth trying deliberately: a film named `Some.Film.2019.1080p.mkv` (year split
off the title), and one whose title collides with release junk — `Dual.2022…`
or `1917.2019…` — which is what the truncate-not-scrub rule protects.

### 2. Manual search when detection fails

1. Open a file with a name OpenSubtitles cannot match (rename one to gibberish).
2. The picker should open by itself, rather than the video just playing bare.
3. Open the online-subtitles dialog, keep the **OpenSubtitles** source, type a
   real title, search, and pick a result.

Expect: results are filtered to your target language, and the picked file loads
and starts glossing. Note the relevance guard is intentionally OFF here — a
manual search must not be second-guessed — so a deliberately wrong term WILL
load unrelated subtitles. That is correct behaviour, not a bug.

### 3. Per-site off switch

1. On a site where the gate is guessing, press **Don't use Savi on this site**.
2. Reload, and open a different video on the SAME site.

Expect: savi stays off for both, and Settings → Savi lists the site with a
delete button that brings it back. Muting a local file lists it as
"Local files (file://)" — one entry covering every file, since a file has no host.

### 4. It reaches the savi app

Capture a local episode, then check the savi app's stats: the source should read
`Some Show S01E02 (local file)`, never a raw slug. Identity is the NAME, not the
path — moving or re-downloading the file to another folder should resume the
same episode rather than forking a second library entry.


## 6. Windows desktop (SV-35)

The port was verified by cross-target type-checking the whole workspace and by
running the shared logic's tests on macOS; the six things below are the ones
that can only be true or false on a real Windows machine. Build with
`pnpm build:windows` (or run `pnpm dev:local:desktop`).

1. **It starts, and the tray works.** The app appears in the notification area
   (the tray's overflow — Windows hides new icons by default; drag it out).
   Left-click opens the menu; **Show Savi** restores the window, closing the
   window hides to tray rather than quitting.
2. **Ambient capture hears another app.** Play a few minutes of target-language
   audio (Spotify, YouTube in a browser) and check Stats → Learning time for an
   **Ambient** entry. The source should read `ambient:spotify.exe` /
   `ambient:chrome.exe` — an executable name, not a bundle id. On Windows older
   than build 20348 expect no ambient at all, and a log line saying why.
3. **Ambient does NOT hear Savi.** Review a few cards with the reviewer
   speaking aloud, then play the re-listen player. Neither should produce an
   `ambient:msedgewebview2.exe` session overlapping the flashcard one — this is
   the parent-process ownership rule doing its job, and it is the single most
   important Windows-specific behaviour to confirm.
4. **No console windows flash.** Condense an episode and import a YouTube
   video. ffmpeg and yt-dlp run several times each; not one black window should
   appear. If they do, a spawn is bypassing `crate::proc::tool`.
5. **`/v2/info` reports a real build time.** `curl http://localhost:4030/v2/info`
   — `builtAt` must be a timestamp, not `"unknown"` (the old `date` shell-out
   silently produced the latter on Windows).
6. **A capture fault is impossible to miss.** Point the library at a full or
   read-only volume and record: an error dialog must appear even with the
   window closed to the tray.

Expect also: SmartScreen warns on first run of an unsigned build ("More info"
→ "Run anyway"), the counterpart of Gatekeeper's right-click→Open.

## Watch review and import checks

Use a dedicated test account. For a persistent local backend, build
[the test server](../../crates/savi-cloud/src/bin/savi-local-test.rs) with
the `postgres` feature. Its `SAVI_TEST_DATABASE_URL` must point to
`127.0.0.1` with an explicit port and database `savi_feature_test`.
Keep authentication settings and source data outside Git.

- With the same test account on both clients, load a Japanese episode and
  subtitle track. Play a target line normally, then seek across a different
  target. Only the sufficiently heard, acknowledged line should qualify.
  Check that export to Anki remains opt-in.
- Preview a test viewing-history CSV, resolve ambiguous matches, import a
  selection and reimport it. Confirm duplicates do not inflate watch time.
  This checks import independently of the capture path.
- For selection quality, [the fixture runner](../../crates/savi-cloud/examples/watch_selection_check.rs)
  uses a live provider. Configure provider access and a private
  `SAVI_SELECTION_REPORT` destination before running
  `cargo run -p savi-cloud --features postgres --example watch_selection_check`.
