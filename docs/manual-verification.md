# Manual verification runbook

The automated suites cover everything that can run headless (280 tests across
savi-core, savi-daemon, the player, and the extension fork). Three things can
only be proven on real hardware with real accounts. This is the step-by-step
for each. See [immersion-loop-design.md](immersion-loop-design.md) for the why.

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
./scripts/setup-tls.sh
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

1. `pnpm dev:remote:web` (or the phone against the deployed site). Sign in with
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

**Why this exists.** SV-20's own checklist was written against its
pre-renovation UI — it says "→ 🃏 → run a session", but the topbar button it
means no longer exists (Review is a sidebar destination now), and it verified
results by curling `/v2/review/es/overview`. Everything it wanted to check is
now visible in the app, so this is the same check with no terminal.

**Setup.** `pnpm dev:local:desktop`, signed in, learning language **es**, with
some real Spanish capture history. A `--db` run against the real Supabase
gives more realistic numbers; the in-memory cloud works but starts empty.

### 1. Baseline — write down four numbers

| Where | What to note |
|---|---|
| **Review** | The backlog count next to "Waiting for review", and the shape of the curve (where the mass sits). |
| **Review** | "~N days to clear at your current pace" — this is `throughputPerDay` made legible. |
| **Stats → Learning time** | Total for today, and whether any **Review** (purple) appears in the depth mix. |
| **Stats → Words** | The proficiency % on two or three specific word-box words. Note the words. |

### 2. Run a comprehension session

Sidebar → **Review** → leave mode on *Comprehension* → **Start**.

- Cards flip on Space/Enter; rate with 1–4. Multi-sense words show one focus
  ring per sense and want a rating each.
- A word whose label was AI-generated (no gloss was ever shown for it on
  screen) carries an **AI** badge. Seeing a few is expected on a corpus
  captured before gloss labels were persisted; seeing *only* AI badges means
  labels aren't reaching the daemon — check `saviGlossing` in the extension.
- Finish the session; the summary shows the rating spread.

### 3. Verify, all in the UI

| Check | Where | Expected |
|---|---|---|
| **Ratings left the device** | Settings | "0 events queued offline". A non-zero count that never drains means the cloud push is failing. |
| **Ratings reached the cloud** | Review (back to setup) | Backlog is **lower**, and the curve's mass has shifted **left** — the words you just rated are no longer urgent. |
| **The schedule actually moved** | Review → Start again | The words you just rated should **not** reappear. If they do, ratings aren't being replayed. |
| **Proficiency updated** | Stats → Words | The words you noted in step 1 now show a **higher** %. Rating one *Again* should push its % down instead — worth doing once deliberately. |
| **Review time was counted** | Stats → Learning time | Today's total has grown by roughly the session's length, and **Review** now appears in the depth mix. This is the SV-21 clock; it's the one signal SV-20 had no way to show. |
| **Glossing follows proficiency** | Settings → gloss slider, then watch something | Raise the threshold → more words get labels; lower it → fewer. A word at 95% proficiency should stop being glossed. |

### 4. Production mode

Repeat step 2 with *Production* (meaning on the front, word on the back). It
is scheduled separately from comprehension, so a word you know receptively can
still be due productively — the backlog will differ between the two modes, and
that is correct rather than a bug.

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
  so a word you know only via Anki can still appear as a review candidate.
- Deploying to the real cloud requires the new migrations to be applied first,
  or the extension's proficiency call falls back to buckets.
