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
