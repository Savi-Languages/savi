# Spotify Web learning adapter

## Implementation checklist

1. Evidence: main is Savi #57 and extension #37. Spotify is signed out in Edge at the initial inspection. Video bindings cannot be reused for Spotify's audio UI. Existing desktop capture is a browser-process tap, with one active capture, media-time segments, and a shared library/account.
2. Acceptance: current playback identity must come from the Now Playing bar, independent of browsing. Pause, buffering, seek, rate and item changes must bound listening/capture. Timed lyrics/transcripts, untimed text, and missing text must remain distinct. Reuse account-bound interest outbox, knowledge selection, daily allowances and manual AI details.
3. Approach: dedicated Spotify content adapter and text panel; observe accessible player/media state and text delivered to the page; import user-supplied SRT/VTT/LRC or plain text when unavailable. Canonical track/episode IDs group review and audio. Add optional timing provenance to review payloads (legacy defaults stay timed), canonical source links, and text-only review fallback. No separate personal database.
4. Failure boundaries: ignore advertisements and remote-device playback, fail closed on ambiguous identity/clock, never infer cue timing from highlighting, never make unauthenticated private API requests, never generate lyrics/transcripts with AI. Stop own capture on identity changes without stopping another tab. Retry uncertain writes with stable identity. Unknown text cannot generate heard evidence or automatic discoveries.
5. Verification and rollout: failing parser/state/identity tests first; existing interest, engagement, review and knowledge regressions; rendered desktop and 390px fixtures; live Edge track/podcast and normal Savi workflow after sign-in. Save any current recording before extension reload or app restart. Build normal app against the same account/backend, retain rollback artifacts, create PRs in both repos. Record unverified live cases explicitly.

## Primary sources

- https://support.spotify.com/us/article/lyrics/ — lyrics availability varies by song/device/market.
- https://support.spotify.com/us/creators/article/managing-episode-transcripts-on-spotify/ — only some shows have transcripts; creators can distribute them through RSS.
- https://developer.spotify.com/documentation/web-playback-sdk/reference — SDK represents tracks, episodes and ads; creating an SDK player would introduce a separate player/account integration, so this adapter observes the existing Web Player instead.

The DOM adapter avoids a second Spotify OAuth application and keeps playback in Spotify. Its tradeoff is sensitivity to Spotify UI changes; explicit unavailable states and regression fixtures bound that risk. Native/public transcript files can be imported without scraping private transcript endpoints.

## Design review findings

A read-only Claude CLI critique identified footer/media transition skew, multiple or muted media clocks, and ambiguity in untimed values. Changes now require a single finite native clock aligned to the footer duration/position, a stable element/identity with positive local advancement, and audible media. Direct media events cut the recording; other audible tabs block the browser-process tap. Provider responses carry their own item identity. Untimed text has an explicit discriminator and is excluded from audio resolution and heard evidence; deduplication applies to saved interests, not claims about playback. The remaining limitation is that these guards deliberately disable recording on Spotify builds that do not expose a reliable native clock.

## Verification and rollout — 2026-09-13

- Local automated checks: 636 extension tests, 700 UI tests, 175 cloud-library tests, 21 review API tests and 7 watch-selection tests passed. Extension/Savi TypeScript, PostgreSQL all-targets compilation, MV3 build, web build and macOS app build passed.
- Rendered Edge fixtures exercised timed import, pause/rate/item transitions, capture start/finish messages, failed-save retry, grouped song/podcast review, untimed source-only review, dictionary lookup and missing-audio behavior at desktop and 390px. Fixture media and review ratings were synthetic and did not write to the personal account.
- Cloud Run deployment `34805397105` succeeded. Public `/v2/info` reports version `0.60.0`, commit `fe13e49279036beb8ad59d19457f6a5ee0e5809f`. Production Hosting deployed successfully; its sign-in page rendered in Edge. Authenticated web review was not exercised.
- The normal `/Applications/Savi.app` runs version `0.60.0`, commit `6398e4bbd0e0`. Its rollout checkout combines this feature with the already-installed explanation-button fix from #58; production web uses that same combined checkout. The normal app retained its signed-in session and displayed the existing 14-show library. Daemon configuration still points to the original `savi-library/savi.db`, library directory and shared cloud backend.
- Netflix capture initially failed while writing its sidecar. Raw segments and the prior app bundle were backed up before replacement. A retry on the updated app produced the episode audio and sidecar; Netflix playback and capture were restored, with an advancing on-disk WAV confirmed. The original backup remains available for recovery.
- The extension artifact is prepared at the companion checkout's `extension/.output/chrome-mv3-dev`. It has **not** been loaded into the user's installed extension. Edge extension-management access was rejected by browser security policy; updating/reloading the existing installation requires the user's folder location and manual reload.

## September 14 implementation and verification update

The user signed in to Spotify and the extension build was installed into the
existing Edge installation, preserving its key, version and permissions. Previous
artifacts are retained as rollback backups. Live podcast audio was captured,
saved into the normal Savi library and played back; live English translations
were also verified. The earlier sign-in and installation blockers are resolved.

The companion extension now integrates dictionary lookup into native transcript
text, adds English beneath each line, follows timed text and offers a compact
caption when native text is out of view. The menu has a minimize control, larger
subtitle text and no duplicate word strip. Hover pause targets actual text only.
The shared dictionary popup leaves neighboring rows accessible on Spotify and
video sites including Netflix; its gap does not intercept mouse events.

Automatic recording follows the existing settings and a verified local playback
clock. A missing provider transcript can fall back to the matching episode's
native timestamp groups. Groups retain their displayed boundaries; individual
sentences do not acquire guessed timestamps. The final group without a known end
is excluded from timed capture text. The recorded audio uses the existing media
segments, save flow, account and library.

Latest extension validation: 687 feature-branch tests and TypeScript pass.
The combined installed rollout, which also preserves separate Netflix hover
positioning/prefetch fixes, passes 700 tests, TypeScript and the production build.
Isolated rendered checks cover bilingual text, dictionary lookup, minimize,
caption fallback and the larger pointer-transparent hover gap.

### Remaining live acceptance

- Verify automatic capture after reloading the latest extension build.
- Verify recording episode A, switching directly to B, saving A and automatically
  starting B with B's transcript and source identity.
- Verify native grouped highlight/scroll and direct neighboring-word hovering on
  the updated live Spotify and Netflix tabs.
- Authenticated production web review remains unverified; the earlier fixture
  checks used synthetic review data.

Browser security policy prevents agent access to extension management; the user
performs the extension reload. The PRs remain draft while these live checks are
outstanding. Automatic speech transcription is not implemented.

Companion PRs: [Savi app #59](https://github.com/Savi-Languages/savi/pull/59) and
[extension #38](https://github.com/Savi-Languages/asbplayer/pull/38).
