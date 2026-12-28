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

## September 2026 rollout history

Gentle-mann recorded these observations in the original draft commits
`3d8ed4e0` (September 13) and `3e161812` (September 14). The runs below used
September builds. Live acceptance for the current draft remains open.

### September 13 verification

- Local checks passed for 636 extension tests, 700 UI tests, 175 cloud-library
  tests, 21 Review API tests and 7 watch-selection tests. TypeScript,
  PostgreSQL all-targets compilation, and the extension, web and macOS builds
  also passed.
- Synthetic Edge fixtures at desktop and 390px covered timed imports,
  playback transitions, capture start and finish, failed-save retry, grouped
  song and podcast review, source-only review, dictionary lookup and
  missing audio. Fixtures used synthetic media and ratings.
- The cloud deployment reported version `0.60.0`. The web sign-in screen
  rendered in Edge. The web and desktop rollout also included the explanation
  button fix from #58. A Netflix capture sidecar failure was followed by a
  successful retry that produced playable audio and a sidecar.
- The companion extension build was prepared. Edge's extension-management
  restrictions required a manual reload to install it.

### September 14 implementation and verification

The extension was reloaded in Edge. A live Spotify podcast was captured,
saved and played back. Live English translations were also verified.

The companion extension added dictionary lookup and English translations to
native transcript text, followed timed text and showed a compact caption when
native text scrolled out of view. Its menu gained a minimize control and larger
subtitles. Hover pause targeted the text itself, and the dictionary popup left
neighboring words accessible on Spotify and video sites including Netflix.

Automatic recording used the existing settings and required a verified local
playback clock. When a provider transcript was missing, the companion extension
could use the matching episode's native timestamp groups. It kept the displayed
group boundaries and excluded the final group if its end time was unknown.
Timestamps applied to the group as a whole.

The companion feature branch passed 687 tests and TypeScript checks. The
combined installed build, which also included the Netflix hover-positioning
and prefetch fixes, passed 700 tests, TypeScript and the production build.
Isolated fixtures checked bilingual text, dictionary lookup, minimize,
caption fallback and the pointer-transparent hover gap.

### Remaining live acceptance

- Verify automatic capture after reloading the latest extension build.
- Verify that switching directly from episode A to B saves A and starts B
  automatically with B's transcript and source identity.
- Verify that native transcript groups highlight and scroll, and that users
  can hover neighboring words on the updated Spotify and Netflix tabs.
- Verify authenticated production web Review. Prior desktop and mobile-sized
  web fixtures used synthetic review data.

Edge requires a manual extension reload. The September record left both PRs
in draft with these checks open. Automatic speech transcription is outside
the draft scope.

Companion PRs are [Savi #59](https://github.com/Savi-Languages/savi/pull/59)
and [asbplayer #38](https://github.com/Savi-Languages/asbplayer/pull/38).
